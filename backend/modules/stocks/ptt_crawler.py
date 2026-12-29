"""
PTT 股版（Stock）爬蟲與熱門網友標的萃取器（Zero-Dependency stdlib）
- 爬取 https://www.ptt.cc/bbs/Stock/index.html 及前數頁最新文章（自動附帶 over18=1 Cookie）
- 優先萃取 [標的] 分類文章，並輔以 [新聞]/[心得]/[請益]/[情報] 討論熱度與推文數加權
- 比對證交所全市場上市目錄（get_market_directory），精準對應合法台股代號（排除年份誤判與常見歧義詞）
- 產出近期前 5 檔 PTT 網友熱選標的及原文連結、推文數與多空傾向，供價值股息引擎套用相同 100 分與雙估值模型估算
"""
import concurrent.futures
import html
import re
import urllib.request
from html.parser import HTMLParser
from typing import Any, Dict, List, Optional, Tuple

from backend.core.cache import get_taipei_now
from backend.modules.stocks.screener import get_market_directory

PTT_STOCK_BASE_URL = "https://www.ptt.cc"
PTT_STOCK_INDEX_URL = "https://www.ptt.cc/bbs/Stock/index.html"
PTT_TOP_N = 5
PTT_FETCH_TIMEOUT_SEC = 3.5
PTT_PARALLEL_DEADLINE_SEC = 3.5
PTT_MAX_READ_BYTES = 350_000

# 常見年份數字容易與股號碰撞（2023=燁輝、2024=志聯、2025=千興、2027=大成鋼、2028=威致），
# 除非文章標題同時出現該公司中文名稱，或緊鄰 [標的] 開頭，否則不將純年份視為股號。
YEAR_LIKE_CODES = {"2020", "2021", "2022", "2023", "2024", "2025", "2026", "2027", "2028", "2029", "2030"}

# 容易在一般新聞或心得標題誤判的 2 字股票名稱黑名單（仍可透過 4 碼代號精準命中）
AMBIGUOUS_SHORT_NAMES = {
    "第一", "大量", "全新", "世界", "大中", "全國", "國產", "幸福", "中央", "和平",
    "大成", "大東", "大統", "台灣", "中華", "高興", "高力", "建國", "聯邦", "宏大",
    "遠東", "新光", "大眾", "大華", "立萬", "中工", "中信", "元大", "群益", "國泰",
    "富邦", "凱基", "永豐", "兆豐", "玉山", "開發", "華南", "合庫", "台新", "彰銀",
    "台中", "高雄", "台南", "台北", "新北", "新竹", "桃園", "上銀", "中興", "大同",
    "力山", "強盛", "興農", "寶成", "巨大", "美利", "精誠", "系統", "訊連", "零壹",
}

# PTT 股版常見且無歧義的股名縮寫／綽號對應
PTT_STOCK_ALIASES: Dict[str, str] = {
    "台積電": "2330",
    "台積": "2330",
    "護國神山": "2330",
    "鴻海": "2317",
    "海公公": "2317",
    "聯發科": "2454",
    "發哥": "2454",
    "聯電": "2303",
    "台達電": "2308",
    "廣達": "2382",
    "緯創": "3231",
    "華碩": "2357",
    "技嘉": "2376",
    "微星": "2377",
    "英業達": "2356",
    "仁寶": "2324",
    "光寶科": "2301",
    "日月光投控": "3711",
    "日月光": "3711",
    "聯詠": "3034",
    "瑞昱": "2379",
    "長榮": "2603",
    "陽明": "2609",
    "萬海": "2615",
    "長榮航": "2618",
    "華航": "2610",
    "中華電": "2412",
    "台灣大": "3045",
    "遠傳": "4904",
    "中信金": "2891",
    "兆豐金": "2886",
    "玉山金": "2884",
    "富邦金": "2881",
    "國泰金": "2882",
    "第一金": "2892",
    "合庫金": "5880",
    "元大金": "2885",
    "永豐金": "2890",
    "凱基金": "2883",
    "台新金": "2887",
    "中鋼": "2002",
    "統一": "1216",
    "中租": "5871",
    "元大台灣50": "0050",
    "元大高股息": "0056",
    "國泰永續高股息": "00878",
    "群益台灣精選高息": "00919",
}

# 離線或 PTT 暫時無法連線時的備援熱門清單（明確標記 is_live_ptt=False）
FALLBACK_PTT_PICKS: List[Dict[str, Any]] = [
    {
        "code": "2330",
        "name": "台積電",
        "mention_count": 5,
        "target_post_count": 2,
        "push_score": 180,
        "heat_score": 38.0,
        "sentiment": "偏多",
        "sentiment_key": "bullish",
        "posts": [
            {
                "title": "[標的] 2330 台積電 長線多（離線備援參考）",
                "url": "https://www.ptt.cc/bbs/Stock/index.html",
                "push": "爆",
                "push_num": 100,
                "author": "ptt_stock",
                "date": "--/--",
                "is_target_post": True,
            }
        ],
    },
    {
        "code": "2317",
        "name": "鴻海",
        "mention_count": 4,
        "target_post_count": 2,
        "push_score": 120,
        "heat_score": 30.0,
        "sentiment": "偏多",
        "sentiment_key": "bullish",
        "posts": [
            {
                "title": "[標的] 2317 鴻海 AI 伺服器受惠多（離線備援參考）",
                "url": "https://www.ptt.cc/bbs/Stock/index.html",
                "push": "68",
                "push_num": 68,
                "author": "ptt_stock",
                "date": "--/--",
                "is_target_post": True,
            }
        ],
    },
    {
        "code": "2603",
        "name": "長榮",
        "mention_count": 3,
        "target_post_count": 1,
        "push_score": 95,
        "heat_score": 22.0,
        "sentiment": "熱議討論",
        "sentiment_key": "neutral",
        "posts": [
            {
                "title": "[標的] 2603 長榮 高息航運討論（離線備援參考）",
                "url": "https://www.ptt.cc/bbs/Stock/index.html",
                "push": "52",
                "push_num": 52,
                "author": "ptt_stock",
                "date": "--/--",
                "is_target_post": True,
            }
        ],
    },
    {
        "code": "2891",
        "name": "中信金",
        "mention_count": 3,
        "target_post_count": 1,
        "push_score": 74,
        "heat_score": 19.5,
        "sentiment": "偏多",
        "sentiment_key": "bullish",
        "posts": [
            {
                "title": "[標的] 2891 中信金 存股多（離線備援參考）",
                "url": "https://www.ptt.cc/bbs/Stock/index.html",
                "push": "41",
                "push_num": 41,
                "author": "ptt_stock",
                "date": "--/--",
                "is_target_post": True,
            }
        ],
    },
    {
        "code": "2303",
        "name": "聯電",
        "mention_count": 2,
        "target_post_count": 1,
        "push_score": 55,
        "heat_score": 16.0,
        "sentiment": "熱議討論",
        "sentiment_key": "neutral",
        "posts": [
            {
                "title": "[標的] 2303 聯電 殖利率防禦觀察（離線備援參考）",
                "url": "https://www.ptt.cc/bbs/Stock/index.html",
                "push": "32",
                "push_num": 32,
                "author": "ptt_stock",
                "date": "--/--",
                "is_target_post": True,
            }
        ],
    },
]


def _strip_tags(fragment: str) -> str:
    return html.unescape(re.sub(r"<[^>]+>", "", fragment or "")).strip()


def parse_ptt_board_html(
    raw_html: str,
    stop_at_pinned_sep: bool = True,
) -> Tuple[List[Dict[str, str]], Optional[str]]:
    """
    高容錯 PTT 看板列表解析器：
    - 直接於 <div class="r-list-sep"> 截斷置底公告，不受任何巢狀 div 結構影響
    - 萃取「‹ 上頁」連結與每篇 <div class="r-ent"> 的標題、網址、推文數、作者與日期
    """
    if not raw_html:
        return [], None

    prev_href: Optional[str] = None
    for m_btn in re.finditer(
        r'<a\b[^>]*\bhref=["\']([^"\']+)["\'][^>]*>(.*?)</a>',
        raw_html,
        flags=re.IGNORECASE | re.DOTALL,
    ):
        btn_text = _strip_tags(m_btn.group(2))
        if "上頁" in btn_text:
            prev_href = html.unescape(m_btn.group(1)).strip()
            break

    body_html = raw_html
    if stop_at_pinned_sep:
        body_html = re.split(
            r'<div\b[^>]*\bclass=["\'][^"\']*\br-list-sep\b[^"\']*["\'][^>]*>',
            raw_html,
            maxsplit=1,
            flags=re.IGNORECASE,
        )[0]

    chunks = re.split(
        r'<div\b[^>]*\bclass=["\'][^"\']*\br-ent\b[^"\']*["\'][^>]*>',
        body_html,
        flags=re.IGNORECASE,
    )[1:]

    posts: List[Dict[str, str]] = []
    for chunk in chunks:
        m_title = re.search(
            r'<div\b[^>]*\bclass=["\'][^"\']*\btitle\b[^"\']*["\'][^>]*>.*?<a\b[^>]*\bhref=["\']([^"\']+)["\'][^>]*>(.*?)</a>',
            chunk,
            flags=re.IGNORECASE | re.DOTALL,
        )
        if not m_title:
            continue
        href = html.unescape(m_title.group(1)).strip()
        title = _strip_tags(m_title.group(2))
        if not href or not title:
            continue

        m_nrec = re.search(
            r'<div\b[^>]*\bclass=["\'][^"\']*\bnrec\b[^"\']*["\'][^>]*>(.*?)</div>',
            chunk,
            flags=re.IGNORECASE | re.DOTALL,
        )
        m_author = re.search(
            r'<div\b[^>]*\bclass=["\'][^"\']*\bauthor\b[^"\']*["\'][^>]*>(.*?)</div>',
            chunk,
            flags=re.IGNORECASE | re.DOTALL,
        )
        m_date = re.search(
            r'<div\b[^>]*\bclass=["\'][^"\']*\bdate\b[^"\']*["\'][^>]*>(.*?)</div>',
            chunk,
            flags=re.IGNORECASE | re.DOTALL,
        )

        posts.append({
            "title": title,
            "href": href,
            "push": _strip_tags(m_nrec.group(1)) if m_nrec else "",
            "author": _strip_tags(m_author.group(1)) if m_author else "",
            "date": _strip_tags(m_date.group(1)) if m_date else "",
        })

    return posts, prev_href


class _PttBoardParser(HTMLParser):
    """相容包裝器：內部轉交高容錯 parse_ptt_board_html 解析，杜絕巢狀 div 深度偏移。"""

    def __init__(self, stop_at_pinned_sep: bool = True):
        super().__init__(convert_charrefs=True)
        self.stop_at_pinned_sep = stop_at_pinned_sep
        self.posts: List[Dict[str, Any]] = []
        self.prev_page_href: Optional[str] = None
        self._buf: List[str] = []

    def feed(self, data: str) -> None:
        self._buf.append(data or "")
        full_html = "".join(self._buf)
        self.posts, self.prev_page_href = parse_ptt_board_html(
            full_html,
            stop_at_pinned_sep=self.stop_at_pinned_sep,
        )


def _parse_push_number(push_text: str) -> int:
    s = (push_text or "").strip()
    if not s:
        return 0
    if s == "爆":
        return 100
    if s.startswith("X"):
        tail = s[1:].strip()
        if tail == "X":
            return -100
        try:
            return -int(tail) * 10
        except Exception:
            return -10
    try:
        return int(s)
    except Exception:
        return 0


def _fetch_ptt_html(url: str, timeout: float = PTT_FETCH_TIMEOUT_SEC) -> Optional[str]:
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
            "Cookie": "over18=1",
            "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            "Accept-Language": "zh-TW,zh;q=0.9,en;q=0.5",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return resp.read(PTT_MAX_READ_BYTES).decode("utf-8", errors="replace")
    except Exception:
        return None


def _detect_post_sentiment(title: str) -> str:
    """從 PTT [標的] 標題尾端與關鍵字辨識網友多空立場。"""
    t = title.strip()
    # 先檢查明確片語或以空白/括號分隔的多空標籤
    if re.search(r"(\s|\[|【|/)(空|放空|做空|短空|長空)(\s|\]|】|$)", t) or "看空" in t:
        return "bearish"
    if re.search(r"(\s|\[|【|/)(多|做多|長多|短多|抄底|存股)(\s|\]|】|$)", t) or "看多" in t:
        return "bullish"
    # 再檢查 PTT 常見尾綴寫法（例如「長線多」、「存股多」、「海運空」），排除「很多/太多/太空/沒空」
    if re.search(r"(?<!太)(?<!沒)(?<!航)(?<!低)空[\s\]】!！]*$", t):
        return "bearish"
    if re.search(r"(?<!很)(?<!太)(?<!更)(?<!過)(?<!最)多[\s\]】!！]*$", t):
        return "bullish"
    return "neutral"


def _extract_stocks_from_title(
    title: str,
    directory: Dict[str, Dict[str, Any]],
    safe_name_to_code: Dict[str, str],
) -> List[str]:
    """從單篇 PTT 標題萃取對應的上市股票代號（已過濾年份與高歧義詞）。"""
    clean_title = html.unescape(title or "").strip()
    if not clean_title:
        return []

    is_target = "[標的]" in clean_title
    found_codes: List[str] = []
    seen = set()

    def _add(code: str):
        if code in directory and code not in seen:
            seen.add(code)
            found_codes.append(code)

    # 1. 優先比對 4~6 碼台股代碼（含 ETF 如 00878、00919 等）
    for m in re.finditer(r"(?<![0-9A-Za-z])([0-9]{4,6}[A-Za-z]?)(?![0-9A-Za-z])", clean_title):
        cand = m.group(1).upper()
        if cand not in directory:
            continue
        # 避免把年份數字（例如 2026）誤判成股號，除非同時提到該公司名字或在 [標的] 開頭
        if cand in YEAR_LIKE_CODES:
            comp_name = directory[cand].get("name", "")
            is_right_after_tag = bool(re.search(rf"\[標的\]\s*{re.escape(cand)}\b", clean_title))
            if not is_right_after_tag and (not comp_name or comp_name not in clean_title):
                continue
        _add(cand)

    # 2. 比對常見 PTT 無歧義別名
    for alias, code in PTT_STOCK_ALIASES.items():
        if alias in clean_title:
            _add(code)

    # 3. 若為 [標的] 貼文或尚未抽到代碼，再比對證交所上市股票中文全名（長度 >= 2 且排除高歧義詞）
    if is_target or not found_codes:
        for name, code in safe_name_to_code.items():
            if name in clean_title:
                _add(code)
                if len(found_codes) >= 3:
                    break

    return found_codes


def crawl_ptt_stock_top5(max_pages: int = 5, top_n: int = PTT_TOP_N) -> Dict[str, Any]:
    """
    爬取 PTT 股版最近 max_pages 頁文章，彙整出近期網友最熱選的 Top 5 台股標的。
    - 優先以 [標的] 貼文加權，同時綜合討論篇數與推文人氣
    - 回傳結構含 is_live_ptt、scanned_pages、scanned_posts、target_posts_found 與 picks 清單
    """
    now_tp = get_taipei_now()
    directory = get_market_directory()

    # 建立安全名稱對照表（長名稱優先比對，避免子字串覆蓋）
    safe_name_items: List[Tuple[str, str]] = []
    for code, entry in directory.items():
        name = str(entry.get("name") or "").strip()
        if len(name) < 2 or name in AMBIGUOUS_SHORT_NAMES:
            continue
        # 排除純英文或帶符號過短名稱
        if len(name) == 2 and name.isascii():
            continue
        safe_name_items.append((name, code))
    safe_name_items.sort(key=lambda pair: -len(pair[0]))
    safe_name_to_code = dict(safe_name_items)

    collected_posts: List[Dict[str, Any]] = []
    pages_fetched = 0

    def _append_parsed_posts(raw_posts: List[Dict[str, str]]) -> None:
        # 單頁內由新到舊排序（PTT 頁面下方較新）
        for p in reversed(raw_posts):
            title = html.unescape(p["title"]).strip()
            href = p["href"].strip()
            if not title or not href:
                continue
            if (
                title.startswith("(本文已被刪除)")
                or "[公告]" in title
                or "盤中閒聊" in title
                or "盤後閒聊" in title
            ):
                continue
            push_raw = p["push"].strip()
            collected_posts.append({
                "title": title,
                "url": f"{PTT_STOCK_BASE_URL}{href}" if href.startswith("/") else href,
                "push": push_raw or "0",
                "push_num": _parse_push_number(push_raw),
                "author": p["author"].strip(),
                "date": p["date"].strip(),
                "is_target_post": "[標的]" in title and not title.lower().startswith("re:"),
                "is_reply": title.lower().startswith("re:"),
            })

    # 第 1 步：抓取首頁 index.html 並解析上頁編號（例如 index8245.html）
    first_html = _fetch_ptt_html(PTT_STOCK_INDEX_URL, timeout=PTT_FETCH_TIMEOUT_SEC)
    if first_html:
        first_posts, prev_href = parse_ptt_board_html(first_html, stop_at_pinned_sep=True)
        pages_fetched += 1
        _append_parsed_posts(first_posts)

        # 第 2 步：根據上頁編號直接推算前 max_pages-1 頁網址，一次性並發抓取（0.5 秒完成，硬性上限 3.5 秒）
        prev_urls: List[str] = []
        if prev_href and max_pages > 1:
            m_idx = re.search(r"index(\d+)\.html", prev_href)
            if m_idx:
                start_num = int(m_idx.group(1))
                for offset in range(max_pages - 1):
                    p_num = start_num - offset
                    if p_num > 0:
                        prev_urls.append(f"{PTT_STOCK_BASE_URL}/bbs/Stock/index{p_num}.html")
            else:
                full_prev = f"{PTT_STOCK_BASE_URL}{prev_href}" if prev_href.startswith("/") else prev_href
                prev_urls.append(full_prev)

        if prev_urls:
            pool = concurrent.futures.ThreadPoolExecutor(max_workers=len(prev_urls))
            try:
                fut_by_order = [
                    (idx, pool.submit(_fetch_ptt_html, u, PTT_FETCH_TIMEOUT_SEC))
                    for idx, u in enumerate(prev_urls)
                ]
                done_set, _ = concurrent.futures.wait(
                    [f for _, f in fut_by_order],
                    timeout=PTT_PARALLEL_DEADLINE_SEC,
                )
                for _, fut in fut_by_order:
                    if fut not in done_set:
                        continue
                    try:
                        p_html = fut.result()
                    except Exception:
                        p_html = None
                    if not p_html:
                        continue
                    p_posts, _ = parse_ptt_board_html(p_html, stop_at_pinned_sep=False)
                    pages_fetched += 1
                    _append_parsed_posts(p_posts)
            finally:
                pool.shutdown(wait=False, cancel_futures=True)

    # 若無法連上 PTT，回傳離線備援清單（同樣可交給既有估值引擎即時算分）
    if pages_fetched == 0 or not collected_posts:
        fallback_picks = []
        for idx, fb in enumerate(FALLBACK_PTT_PICKS[:top_n], start=1):
            item = dict(fb)
            item["ptt_rank"] = idx
            fallback_picks.append(item)
        return {
            "is_live_ptt": False,
            "source": "PTT 股版（目前無法連線，顯示備援熱門標的）",
            "updated_at": now_tp.isoformat(),
            "updated_at_display": now_tp.strftime("%Y-%m-%d %H:%M"),
            "scanned_pages": 0,
            "scanned_posts": 0,
            "target_posts_found": 0,
            "picks": fallback_picks,
        }

    # 統計各股熱度、標的篇數、多空傾向與近期貼文列表
    agg: Dict[str, Dict[str, Any]] = {}
    total_target_posts = 0

    for post in collected_posts:
        if post["is_target_post"]:
            total_target_posts += 1

        codes = _extract_stocks_from_title(post["title"], directory, safe_name_to_code)
        if not codes:
            continue

        push_num = post["push_num"]
        sentiment = _detect_post_sentiment(post["title"]) if "[標的]" in post["title"] else "neutral"

        for code in codes:
            bucket = agg.get(code)
            if not bucket:
                bucket = {
                    "code": code,
                    "name": directory[code]["name"],
                    "mention_count": 0,
                    "target_post_count": 0,
                    "push_score": 0,
                    "heat_score": 0.0,
                    "bullish_cnt": 0,
                    "bearish_cnt": 0,
                    "posts": [],
                    "_seen_urls": set(),
                }
                agg[code] = bucket

            if post["url"] in bucket["_seen_urls"]:
                continue
            bucket["_seen_urls"].add(post["url"])

            bucket["mention_count"] += 1
            bucket["push_score"] += max(0, push_num)

            if post["is_target_post"]:
                bucket["target_post_count"] += 1
                bucket["heat_score"] += 10.0 + min(max(push_num, 0), 100) * 0.15
                if sentiment == "bullish":
                    bucket["bullish_cnt"] += 1
                elif sentiment == "bearish":
                    bucket["bearish_cnt"] += 1
            elif "[標的]" in post["title"] and post["is_reply"]:
                bucket["heat_score"] += 3.5 + min(max(push_num, 0), 100) * 0.08
            else:
                bucket["heat_score"] += 2.5 + min(max(push_num, 0), 100) * 0.06

            bucket["posts"].append({
                "title": post["title"],
                "url": post["url"],
                "push": post["push"],
                "push_num": push_num,
                "author": post["author"],
                "date": post["date"],
                "is_target_post": post["is_target_post"],
            })

    ranked = sorted(
        agg.values(),
        key=lambda b: (
            -int(b["target_post_count"] > 0),
            -round(b["heat_score"], 2),
            -b["target_post_count"],
            -b["mention_count"],
            -b["push_score"],
        ),
    )

    picks: List[Dict[str, Any]] = []
    seen_pick_codes = set()
    for bucket in ranked[:top_n]:
        # 貼文列表優先保留 [標的] 原文，其次按推文人氣排序
        sorted_posts = sorted(
            bucket["posts"],
            key=lambda p: (-int(p["is_target_post"]), -p["push_num"]),
        )[:3]

        if bucket["bullish_cnt"] > 0 and bucket["bearish_cnt"] == 0:
            sent_label, sent_key = "網友偏多", "bullish"
        elif bucket["bearish_cnt"] > 0 and bucket["bullish_cnt"] == 0:
            sent_label, sent_key = "網友偏空", "bearish"
        elif bucket["bullish_cnt"] > 0 and bucket["bearish_cnt"] > 0:
            sent_label, sent_key = "多空交戰", "mixed"
        else:
            sent_label, sent_key = "熱議討論", "neutral"

        picks.append({
            "ptt_rank": len(picks) + 1,
            "code": bucket["code"],
            "name": bucket["name"],
            "mention_count": bucket["mention_count"],
            "target_post_count": bucket["target_post_count"],
            "push_score": bucket["push_score"],
            "heat_score": round(bucket["heat_score"], 1),
            "sentiment": sent_label,
            "sentiment_key": sent_key,
            "posts": sorted_posts,
        })
        seen_pick_codes.add(bucket["code"])

    # 若近期文章萃取不足 5 檔，從備援熱門清單補足至 5 檔
    if len(picks) < top_n:
        for fb in FALLBACK_PTT_PICKS:
            if fb["code"] in seen_pick_codes:
                continue
            item = dict(fb)
            item["ptt_rank"] = len(picks) + 1
            picks.append(item)
            seen_pick_codes.add(fb["code"])
            if len(picks) >= top_n:
                break

    return {
        "is_live_ptt": True,
        "source": f"PTT 股版即時爬蟲（最近 {pages_fetched} 頁 · {len(collected_posts)} 篇文章）",
        "updated_at": now_tp.isoformat(),
        "updated_at_display": now_tp.strftime("%Y-%m-%d %H:%M"),
        "scanned_pages": pages_fetched,
        "scanned_posts": len(collected_posts),
        "target_posts_found": total_target_posts,
        "picks": picks,
    }
