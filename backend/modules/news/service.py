"""
Module 7: 總覽即時焦點快報（AI / 科技與商業優先 + 國內外重大事件 + 目前定位地區）
- 固定精選 10 則最新消息，嚴格依三大優先層級配比：
  1. 主要（5 則）：AI、科技與技術（3 則）與商業財經（2 則）
  2. 次要（3 則）：國內外重大事件（國際要聞 + 台灣重大消息）
  3. 三要（2 則）：使用者目前定位之地區焦點（動態依據 county / town 查詢）
- 極速回應架構（目標 < 1.2 秒，硬性上限 3.8 秒）：
  - 採用 non-waiting ThreadPoolExecutor + concurrent.futures.wait(timeout=3.8)，絕不被單一慢速外部站台拖慢
  - 先即時回傳最新 10 則新聞、媒體權威可信度與領域分析簡評；若已設定 LLM_API_KEY，改由背景非阻塞執行 AI 深度簡評升級，前端無須苦等
"""
import concurrent.futures
import copy
import email.utils
import html
import re
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from datetime import datetime
from typing import Any, Dict, List, Optional, Tuple

from backend.core.cache import get_taipei_now, get_taipei_tz, memory_cache
from backend.core.config import Config
from backend.core.database import get_settings
from backend.core.llm import call_llm_json
from backend.core.module_registry import BaseModule

NEWS_TARGET_COUNT = 10
NEWS_CACHE_PREFIX = "overview_news_brief_v3_"
RSS_SINGLE_TIMEOUT_SEC = 3.2
RSS_WALLCLOCK_DEADLINE_SEC = 3.8
RSS_MAX_READ_BYTES = 350_000

# 使用者指定排除之媒體清單（三立、民視、自由、鏡新聞／鏡系、中央社）
EXCLUDED_SOURCE_KEYWORDS = (
    # 三立
    "三立",
    "setn",
    "set news",
    "setnews",
    # 民視
    "民視",
    "ftv",
    # 自由
    "自由時報",
    "自由新聞",
    "自由財經",
    "自由電子報",
    "自由健康",
    "自由娛樂",
    "自由體育",
    "自由汽車",
    "自由評論",
    "ltn",
    # 鏡新聞 / 鏡系
    "鏡新聞",
    "鏡電視",
    "鏡週刊",
    "鏡周刊",
    "鏡傳媒",
    "鏡報",
    "mnews",
    "mirrormedia",
    # 中央社
    "中央社",
    "中央通訊社",
    "focus taiwan",
    "focustaiwan",
)

EXCLUDED_EXACT_SOURCE_NAMES = {"自由", "自由網", "cna"}

EXCLUDED_SOURCE_DOMAINS = (
    "setn.com",
    "settv.com.tw",
    "ftvnews.com.tw",
    "ftv.com.tw",
    "ltn.com.tw",
    "mnews.tw",
    "mnews.com.tw",
    "mirrormedia.mg",
    "cna.com.tw",
    "focustaiwan.tw",
)

# 轉載標題常見署名特徵（攔截入口網站轉載上述排除媒體之稿件）
EXCLUDED_TITLE_ATTRIBUTIONS = (
    "（中央社",
    "(中央社",
    "【中央社",
    "[中央社",
    "中央社記者",
    "中央社報導",
    "三立新聞",
    "三立新聞網",
    "民視新聞",
    "民視新聞網",
    "自由時報",
    "自由財經",
    "自由電子報",
    "鏡新聞",
    "鏡電視",
    "鏡週刊",
)

GOOGLE_SEARCH_DOMAIN_EXCLUSIONS = (
    "-site:setn.com -site:ftvnews.com.tw -site:ltn.com.tw "
    "-site:mnews.tw -site:mirrormedia.mg -site:cna.com.tw"
)


def is_excluded_news_item(
    source: str = "",
    source_url: str = "",
    article_url: str = "",
    title: str = "",
) -> bool:
    """嚴格檢查單則新聞是否屬於使用者指定排除之媒體（三立、民視、自由、鏡新聞、中央社）。"""
    src_clean = (source or "").strip()
    src_l = src_clean.lower()

    if src_l in EXCLUDED_EXACT_SOURCE_NAMES:
        return True
    if any(kw in src_l for kw in EXCLUDED_SOURCE_KEYWORDS):
        return True
    if re.search(r"(?<![a-z])cna(?![a-z])", src_l):
        return True

    for u in (source_url, article_url):
        u_l = (u or "").strip().lower()
        if u_l and any(dom in u_l for dom in EXCLUDED_SOURCE_DOMAINS):
            return True

    t_clean = (title or "").strip()
    if t_clean and any(attr in t_clean for attr in EXCLUDED_TITLE_ATTRIBUTIONS):
        return True

    return False


# 台灣與國際媒體來源可信度權威分級表（基準分數 0~100 與查證定位說明）
MEDIA_CREDIBILITY_DB: List[Tuple[List[str], int, str]] = [
    (["reuters", "路透"], 94, "國際權威通訊社，跨國多方核實"),
    (["bloomberg", "彭博"], 92, "國際權威財經媒體，產業數據可信度高"),
    (["associated press", "美聯社", "ap news"], 93, "國際主要通訊社，事實查核標準高"),
    (["bbc"], 91, "英國公共廣播國際新聞，平衡度佳"),
    (["financial times", "金融時報", "wsj", "華爾街日報"], 91, "國際頂級財經媒體，深度調查可靠"),
    (["公視", "pts"], 91, "台灣公共媒體，報導中立且少聳動標題"),
    (["報導者", "twreporter"], 92, "深度調查媒體，資料查證詳盡"),
    (["經濟日報", "udn money"], 88, "台灣主流財經日報，產業線資訊紮實"),
    (["工商時報", "ctee"], 88, "台灣主流商業財經媒體，供應鏈追蹤佳"),
    (["ithome"], 90, "專業資安與企業 IT 技術媒體，技術細節準確"),
    (["科技新報", "technews"], 87, "專業科技與半導體產業媒體，脈絡清晰"),
    (["數位時代", "bnext"], 86, "台灣指標科技商業媒體，趨勢解讀完整"),
    (["天下雜誌", "商業周刊", "今周刊", "財訊", "經理人"], 87, "主流財經商管期刊，具編輯審查流程"),
    (["鉅亨網", "cnyes", "moneydj", "理財網"], 85, "專業金融財經資訊平台，即時性高"),
    (["inside", "硬塞的"], 84, "科技與新創專門媒體，聚焦數位商業"),
    (["techcrunch", "the verge", "ars technica", "wired", "mit technology review"], 88, "國際知名科技媒體，具一手科技消息"),
    (["cnbc", "nikkei", "日經"], 88, "國際財經新聞媒體，市場動態迅速"),
    (["聯合報", "聯合新聞網", "udn"], 84, "台灣主流綜合報系，涵蓋面廣"),
    (["中時", "chinatimes"], 82, "台灣主流綜合媒體，建議搭配多方觀點"),
    (["風傳媒", "storm"], 81, "綜合政經評論媒體，觀點鮮明"),
    (["關鍵評論網", "the news lens"], 82, "綜合資訊與專題媒體，國際議題整理佳"),
    (["ettoday", "東森", "tvbs", "華視", "台視", "中視", "中廣", "rti", "中央廣播"], 78, "台灣即時新聞媒體，快訊迅速建議留意後續更新"),
    (["yahoo", "line today", "msn", "pchome"], 77, "新聞聚合入口，可信度依原始轉載媒體而定"),
]

CLICKBAIT_PATTERNS = (
    "震驚", "驚呆", "看傻", "炸鍋", "瘋傳", "嚇壞", "曝光了", "網氣炸",
    "內行人曝", "網全看傻", "竟然", "傻眼", "太扯", "哭了",
)


def _clean_html_text(raw: str) -> str:
    if not raw:
        return ""
    text = html.unescape(raw)
    text = re.sub(r"<[^>]+>", " ", text)
    text = re.sub(r"\s+", " ", text).strip()
    return text


def _normalize_title_for_dedup(title: str) -> str:
    t = re.sub(r"[\s\-–—|:：,，.。!！?？「」『』【】\[\]()（）'\"’‘“”]+", "", (title or "").lower())
    return t[:26]


def _split_google_news_title_and_source(raw_title: str, xml_source: str = "") -> Tuple[str, str]:
    title = _clean_html_text(raw_title)
    source = _clean_html_text(xml_source)
    if " - " in title:
        parts = title.rsplit(" - ", 1)
        left, right = parts[0].strip(), parts[1].strip()
        if left and 1 <= len(right) <= 28:
            title = left
            if not source:
                source = right
    return title, (source or "網路新聞來源")


def _parse_pub_date(pub_str: str) -> Tuple[str, float]:
    """解析 RSS pubDate，回傳 (台灣時間顯示字串, epoch timestamp)。"""
    now_tp = get_taipei_now()
    if not pub_str:
        return now_tp.strftime("%m/%d %H:%M"), now_tp.timestamp()
    try:
        dt = email.utils.parsedate_to_datetime(pub_str)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=get_taipei_tz())
        dt_tp = dt.astimezone(get_taipei_tz())
        return dt_tp.strftime("%m/%d %H:%M"), dt_tp.timestamp()
    except Exception:
        pass
    try:
        dt = datetime.fromisoformat(pub_str.replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=get_taipei_tz())
        dt_tp = dt.astimezone(get_taipei_tz())
        return dt_tp.strftime("%m/%d %H:%M"), dt_tp.timestamp()
    except Exception:
        return now_tp.strftime("%m/%d %H:%M"), now_tp.timestamp()


def _fetch_rss_items(
    url: str,
    bucket: str,
    default_source: str = "",
    max_items: int = 12,
    timeout: float = RSS_SINGLE_TIMEOUT_SEC,
) -> List[Dict[str, Any]]:
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
            "Accept": "application/rss+xml, application/xml, text/xml;q=0.9, */*;q=0.8",
            "Accept-Language": "zh-TW,zh;q=0.9,en;q=0.5",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw_xml = resp.read(RSS_MAX_READ_BYTES)
    except Exception:
        return []

    try:
        root = ET.fromstring(raw_xml)
    except Exception:
        # 若因讀取上限截斷尾端，嘗試裁至最後一個完整 </item> 後補齊結尾解析
        raw_text = raw_xml.decode("utf-8", errors="ignore")
        last_item_end = raw_text.rfind("</item>")
        if last_item_end == -1:
            return []
        salvaged = raw_text[: last_item_end + len("</item>")] + "</channel></rss>"
        try:
            root = ET.fromstring(salvaged.encode("utf-8"))
        except Exception:
            return []

    items: List[Dict[str, Any]] = []

    rss_nodes = root.findall(".//item")
    if rss_nodes:
        for node in rss_nodes[: max_items * 3]:
            raw_title = (node.findtext("title") or "").strip()
            link = (node.findtext("link") or "").strip()
            pub_date = (node.findtext("pubDate") or "").strip()
            desc = _clean_html_text(node.findtext("description") or "")
            source_el = node.find("source")
            xml_source = (source_el.text or "").strip() if source_el is not None and source_el.text else default_source
            xml_source_url = (source_el.attrib.get("url") or "").strip() if source_el is not None else ""

            title, source = _split_google_news_title_and_source(raw_title, xml_source)
            if not title or len(title) < 6 or not link:
                continue
            if is_excluded_news_item(source=source, source_url=xml_source_url, article_url=link, title=raw_title):
                continue

            pub_display, pub_ts = _parse_pub_date(pub_date)
            items.append({
                "title": title,
                "url": link,
                "source": source,
                "published_display": pub_display,
                "published_ts": pub_ts,
                "summary": desc[:180],
                "bucket": bucket,
            })
            if len(items) >= max_items:
                break
        return items

    for node in root.findall(".//{*}entry")[: max_items * 3]:
        raw_title = (node.findtext("{*}title") or "").strip()
        link = ""
        for l_el in node.findall("{*}link"):
            href = (l_el.attrib.get("href") or "").strip()
            if href:
                link = href
                break
        pub_date = (node.findtext("{*}updated") or node.findtext("{*}published") or "").strip()
        desc = _clean_html_text(node.findtext("{*}summary") or node.findtext("{*}content") or "")
        title, source = _split_google_news_title_and_source(raw_title, default_source)
        if not title or len(title) < 6 or not link:
            continue
        if is_excluded_news_item(source=source, source_url="", article_url=link, title=raw_title):
            continue
        pub_display, pub_ts = _parse_pub_date(pub_date)
        items.append({
            "title": title,
            "url": link,
            "source": source,
            "published_display": pub_display,
            "published_ts": pub_ts,
            "summary": desc[:180],
            "bucket": bucket,
        })
        if len(items) >= max_items:
            break

    return items


def _evaluate_credibility(
    title: str,
    source: str,
    corroboration_count: int = 1,
) -> Dict[str, Any]:
    """計算單則新聞之來源可信度分數（0~100）、等級標籤與查證依據。"""
    src_l = (source or "").lower()
    score = 75
    reason = "公開新聞媒體報導，建議搭配官方資訊交叉確認"

    for keywords, base_score, desc in MEDIA_CREDIBILITY_DB:
        if any(k in src_l for k in keywords):
            score = base_score
            reason = desc
            break

    if corroboration_count >= 2:
        boost = min(5, corroboration_count * 2)
        score = min(96, score + boost)
        reason = f"{reason}；已有 {corroboration_count} 則相近來源交叉印證"

    if any(p in title for p in CLICKBAIT_PATTERNS):
        score = max(52, score - 11)
        reason = "標題語氣偏聳動，建議優先核對原始公告或一級通訊社"

    if score >= 88:
        level, label = "high", "高可信度"
    elif score >= 80:
        level, label = "medium_high", "中上可信度"
    elif score >= 68:
        level, label = "medium", "中等可信度"
    else:
        level, label = "low", "建議查證"

    return {
        "credibility_score": int(score),
        "credibility_level": level,
        "credibility_label": label,
        "credibility_reason": reason,
    }


def _generate_heuristic_commentary(item: Dict[str, Any], location_label: str) -> str:
    """毫秒級領域規則簡評引擎，依主題與關鍵字提供精簡有觀點的繁體中文點評。"""
    title = item.get("title", "")
    t_low = title.lower()
    cat = item.get("category_key", "ai_tech")

    if cat == "local":
        if any(k in title for k in ("交通", "捷運", "輕軌", "道路", "國道", "高鐵", "台鐵", "停水", "停電", "施工")):
            return f"直接關係 {location_label} 通勤與日常民生動線，建議近期出門前先確認管制時段或班次異動。"
        if any(k in title for k in ("竹科", "園區", "科技", "投資", "建設", "房市", "重劃", "招商", "商場")):
            return f"反映 {location_label} 周邊產業聚落與區域開發脈動，後續可觀察對就業、交通負荷與生活機能的帶動。"
        if any(k in title for k in ("警報", "豪雨", "地震", "颱風", "空品", "火災", "治安", "防疫", "低溫", "高溫")):
            return f"屬 {location_label} 在地即時生活安全資訊，建議同步留意地方政府最新公告與戶外防護。"
        if any(k in title for k in ("活動", "市集", "展演", "補助", "福利", "校園", "醫療", "衛生")):
            return f"與 {location_label} 在地公共服務與生活資源相關，符合資格或有週末規劃需求者可留意申請與開放時程。"
        return f"聚焦 {location_label} 在地公共建設與社區動態，有助掌握近期生活環境變化與地方施政重點。"

    if cat == "ai_tech":
        if any(k in t_low for k in ("nvidia", "輝達", "台積電", "tsmc", "晶片", "半導體", "gpu", "先進製程", "cowos", "封裝", "記憶體", "hbm")):
            return "AI 算力與先進製程仍是硬體軍備賽核心，台灣半導體與伺服器供應鏈的接單能見度與擴產節奏最值得追蹤。"
        if any(k in t_low for k in ("openai", "gemini", "claude", "anthropic", "llm", "模型", "agent", "代理", "多模態", "推理")):
            return "生成式 AI 競爭重心正從單純比拚模型參數，轉向實際工作流整合、推論成本優化與 Agent 落地可靠性。"
        if any(k in t_low for k in ("資安", "漏洞", "駭客", "勒索", "攻擊", "個資", "cve", "詐騙")):
            return "隨 AI 工具與雲端服務普及，資安攻擊面同步擴大，企業與個人都應優先落實版本修補與權限最小化。"
        if any(k in t_low for k in ("機器人", "人形", "自駕", "電動車", "無人機")):
            return "具身智慧與自動化硬體加速邁向商轉測試，關鍵瓶頸仍在感測器成本下降速度與真實場域安全性驗證。"
        if any(k in t_low for k in ("蘋果", "apple", "微軟", "microsoft", "google", "meta", "aws", "雲端")):
            return "科技巨頭持續將 AI 推向終端裝置與雲端生態系綁定，未來半年重點在觀察企業與消費端實際付費轉換率。"
        return "顯示 AI 與關鍵技術正加速商業化落地，建議聚焦能實際降低營運成本或提升生產力的應用進展。"

    if cat == "business":
        if any(k in t_low for k in ("fed", "聯準會", "央行", "利率", "降息", "升息", "通膨", "cpi", "匯率", "台幣", "美元", "美債")):
            return "總體利率與匯率預期直接牽動全球資金成本與股債評價，後續關鍵在通膨黏性與央行政策路徑是否轉向。"
        if any(k in t_low for k in ("財報", "營收", "獲利", "eps", "配息", "股利", "殖利率", "法說")):
            return "企業基本面與獲利兌現度正接受市場檢驗，建議優先對照毛利率與營業現金流變化，區分短線題材與長期體質。"
        if any(k in t_low for k in ("關稅", "貿易", "供應鏈", "出口", "外貿", "美中", "制裁")):
            return "跨境貿易與關稅政策變數升溫，具備多地產能調度彈性與高附加價值的企業較有能力轉嫁成本並守住毛利。"
        if any(k in t_low for k in ("併購", "ipo", "募資", "投資", "擴廠", "資本支出")):
            return "反映產業資本配置加速向高成長領域集中，可觀察整併綜效與後續折舊攤提對短期獲利的影響。"
        return "反映當前商業資金流向與產業競爭格局調整，可持續追蹤指標龍頭企業的定價能力與庫存健康度。"

    # major_event (次要：國內外重大事件)
    if any(k in title for k in ("戰爭", "衝突", "停火", "峰會", "外交", "川普", "美國", "中國", "歐盟", "日本", "韓國", "中東")):
        return "國際地緣政治與大國政策互動牽動能源、航運與供應鏈穩定，對台灣外貿與市場風險偏好具連動外溢效應。"
    if any(k in title for k in ("立院", "政院", "法案", "預算", "健保", "電價", "物價", "稅", "補貼", "政策", "勞動")):
        return "屬影響層面廣泛的國內公共政策與民生議題，建議持續追蹤實際上路時程與對日常收支的具體影響。"
    return "屬當前高度受矚目的國內外重要動態，建議以官方與一級通訊社後續更新為準，避免被單一片段資訊影響判斷。"


def _enrich_items_with_llm_sync(items: List[Dict[str, Any]], location_label: str) -> bool:
    """背景執行緒專用：單次批次呼叫 LLM 深化 10 則新聞之簡評與可信度說明。"""
    if not items or not Config.has_valid_key(Config.LLM_API_KEY):
        return False

    compact_input = [
        {
            "idx": i + 1,
            "priority": it["priority_label"],
            "title": it["title"],
            "source": it["source"],
            "baseline_credibility": it["credibility_score"],
        }
        for i, it in enumerate(items)
    ]

    prompt = (
        f"你是資深科技商業分析師與事實查核編輯。使用者目前定位於「{location_label}」。\n"
        f"請針對以下 {len(items)} 則新聞，以繁體中文（台灣慣用語）為每一則輸出：\n"
        "1. credibility_score：0~100 整數（依媒體權威性與標題客觀度微調）\n"
        "2. credibility_reason：12~24 字，說明可信度依據\n"
        "3. commentary：30~65 字，精闢有觀點的簡評（點出對科技產業、商業趨勢、風險或在地生活的實質影響，勿僅重述標題）\n\n"
        f"新聞清單：\n{compact_input}\n\n"
        '只回傳 JSON 陣列：[{"idx":1,"credibility_score":90,"credibility_reason":"...","commentary":"..."}]'
    )

    result = call_llm_json(
        prompt,
        system_instruction="你是嚴謹客觀的繁體中文科技財經與事實查核分析師，只輸出合法 JSON 陣列。",
        thinking_level="minimal",
        temperature=0.3,
        timeout=14.0,
    )
    if not isinstance(result, list) or not result:
        return False

    by_idx: Dict[int, Dict[str, Any]] = {}
    for row in result:
        if not isinstance(row, dict):
            continue
        try:
            idx = int(row.get("idx", 0))
        except Exception:
            continue
        if 1 <= idx <= len(items):
            by_idx[idx] = row

    if not by_idx:
        return False

    for i, item in enumerate(items):
        row = by_idx.get(i + 1)
        if not row:
            continue
        commentary = str(row.get("commentary") or "").strip()
        if commentary:
            item["commentary"] = commentary
            item["commentary_source"] = "llm"

        reason = str(row.get("credibility_reason") or "").strip()
        if reason:
            item["credibility_reason"] = reason

        try:
            raw_score = int(row.get("credibility_score"))
            if 35 <= raw_score <= 98:
                item["credibility_score"] = raw_score
                if raw_score >= 88:
                    item["credibility_level"], item["credibility_label"] = "high", "高可信度"
                elif raw_score >= 80:
                    item["credibility_level"], item["credibility_label"] = "medium_high", "中上可信度"
                elif raw_score >= 68:
                    item["credibility_level"], item["credibility_label"] = "medium", "中等可信度"
                else:
                    item["credibility_level"], item["credibility_label"] = "low", "建議查證"
        except Exception:
            pass

    return True


def _build_offline_fallback_items(county: str, town: str) -> List[Dict[str, Any]]:
    now_str = get_taipei_now().strftime("%m/%d %H:%M")
    loc_label = f"{county}{town}".strip() or "新竹縣竹東鎮"
    templates = [
        ("ai_tech", 1, "主要 · AI 科技", "AI 代理與多模態模型進入企業生產環境部署關鍵期", "科技觀察備援", "https://news.google.com/search?q=AI+%E7%A7%91%E6%8A%80&hl=zh-TW"),
        ("ai_tech", 1, "主要 · AI 科技", "先進製程與高頻寬記憶體供給持續左右 AI 伺服器出貨節奏", "科技觀察備援", "https://news.google.com/search?q=%E5%8D%8A%E5%B0%8E%E9%AB%94+AI&hl=zh-TW"),
        ("ai_tech", 1, "主要 · AI 科技", "開源大模型推論效率提升，邊緣運算與終端 AI 應用加速普及", "科技觀察備援", "https://news.google.com/search?q=%E9%96%8B%E6%BA%90+AI+%E6%A8%A1%E5%9E%8B&hl=zh-TW"),
        ("business", 1, "主要 · 商業財經", "全球科技巨頭資本支出聚焦雲端算力與電力基礎設施投資", "商業觀察備援", "https://news.google.com/topics/CAAqJggKIiBDQkFTRWdvSUwyMHZNRGx6TVdZU0JYcG9MVlJYS0FBUAE?hl=zh-TW"),
        ("business", 1, "主要 · 商業財經", "企業數位轉型與自動化投資回報率成為財報季核心檢視指標", "商業觀察備援", "https://news.google.com/topics/CAAqJggKIiBDQkFTRWdvSUwyMHZNRGx6TVdZU0JYcG9MVlJYS0FBUAE?hl=zh-TW"),
        ("major_event", 2, "次要 · 國內外重大", "全球經貿供應鏈重組與主要央行利率動向持續牽動國際市場", "國際要聞備援", "https://news.google.com/topics/CAAqJggKIiBDQkFTRWdvSUwyMHZNRGx1YlY4U0JYcG9MVlJYS0FBUAE?hl=zh-TW"),
        ("major_event", 2, "次要 · 國內外重大", "台灣能源轉型、電網韌性與產業升級政策進展受各界關注", "國內要聞備援", "https://news.google.com/?hl=zh-TW&gl=TW&ceid=TW:zh-Hant"),
        ("major_event", 2, "次要 · 國內外重大", "資安聯防與關鍵基礎設施防護成國內外公私部門年度重點", "國內外要聞備援", "https://news.google.com/?hl=zh-TW&gl=TW&ceid=TW:zh-Hant"),
        ("local", 3, f"三要 · {loc_label}", f"{loc_label}近期交通建設、公共服務與社區活動最新動態總覽", "在地焦點備援", f"https://news.google.com/search?q={urllib.parse.quote(loc_label)}&hl=zh-TW"),
        ("local", 3, f"三要 · {county or loc_label}", f"{county or loc_label}產業聚落發展、民生設施與天氣防災提醒", "在地焦點備援", f"https://news.google.com/search?q={urllib.parse.quote(county or loc_label)}&hl=zh-TW"),
    ]
    out: List[Dict[str, Any]] = []
    for idx, (cat_key, prio, prio_label, title, src, url) in enumerate(templates, start=1):
        item = {
            "rank": idx,
            "category_key": cat_key,
            "priority": prio,
            "priority_label": prio_label,
            "title": title,
            "url": url,
            "source": src,
            "published_display": now_str,
            "summary": "目前伺服器無法連線外部新聞 RSS，此為離線結構備援，連網後點擊重整即可取得即時新聞。",
            "credibility_score": 60,
            "credibility_level": "low",
            "credibility_label": "離線備援",
            "credibility_reason": "目前無法連線外部即時新聞源，請於連網後重整更新",
            "commentary_source": "heuristic",
        }
        item["commentary"] = _generate_heuristic_commentary(item, loc_label)
        out.append(item)
    return out


class NewsBriefModule(BaseModule):
    module_id = "news"
    name = "AI 與國內外即時焦點快報 (Top 10)"
    description = "每次開啟／重整極速更新 10 則消息（科技商業優先、國內外重大次要、定位地區三要），附可信度與簡評"

    def _build_feed_plan(self, county: str, town: str) -> List[Tuple[str, str, str]]:
        """建立高速低延遲的 6 支 RSS 並發抓取清單（避開易受防火牆阻擋卡住之慢速站台）。"""
        c = (county or "").strip()
        t = (town or "").strip()
        t_short = re.sub(r"[鄉鎮市區]$", "", t) if len(t) >= 3 else t
        c_short = re.sub(r"[縣市]$", "", c) if len(c) >= 3 else c

        if c and t:
            local_q = f'(("{c}" "{t_short}") OR "{c}{t}" OR "{c}") {GOOGLE_SEARCH_DOMAIN_EXCLUSIONS} when:14d'
        elif c:
            local_q = f'("{c}" OR "{c_short}") {GOOGLE_SEARCH_DOMAIN_EXCLUSIONS} when:14d'
        else:
            local_q = f"新竹縣 竹東 {GOOGLE_SEARCH_DOMAIN_EXCLUSIONS} when:14d"

        ai_tech_q = f"(AI OR 人工智慧 OR OpenAI OR Gemini OR 半導體 OR 輝達 OR 台積電) {GOOGLE_SEARCH_DOMAIN_EXCLUSIONS} when:3d"
        tech_media_q = "site:technews.tw OR site:bnext.com.tw OR site:ithome.com.tw when:3d"
        biz_q = f"(科技商業 OR 財報 OR 半導體供應鏈 OR 聯準會 OR 產業趨勢) {GOOGLE_SEARCH_DOMAIN_EXCLUSIONS} when:3d"

        g_base = "https://news.google.com/rss"
        g_suffix = "hl=zh-TW&gl=TW&ceid=TW:zh-Hant"

        return [
            ("ai_tech", f"{g_base}/search?q={urllib.parse.quote(ai_tech_q)}&{g_suffix}", ""),
            ("ai_tech", f"{g_base}/search?q={urllib.parse.quote(tech_media_q)}&{g_suffix}", ""),
            ("ai_tech", "https://www.ithome.com.tw/rss", "iThome"),
            ("business", f"{g_base}/headlines/section/topic/BUSINESS?{g_suffix}", ""),
            ("business", f"{g_base}/search?q={urllib.parse.quote(biz_q)}&{g_suffix}", ""),
            ("major_event", f"{g_base}?{g_suffix}", ""),
            ("major_event", f"{g_base}/headlines/section/topic/WORLD?{g_suffix}", ""),
            ("local", f"{g_base}/search?q={urllib.parse.quote(local_q)}&{g_suffix}", ""),
        ]

    def _schedule_background_llm_enrichment(
        self,
        cache_key: str,
        base_payload: Dict[str, Any],
        location_label: str,
    ) -> None:
        """於背景執行緒非阻塞執行 LLM 簡評深化，完成後原地更新 RAM 與磁碟快取。"""
        job_key = f"llm_enrich_{cache_key}"

        def _worker():
            cloned = copy.deepcopy(base_payload)
            items = cloned.get("items") or []
            ok = _enrich_items_with_llm_sync(items, location_label)
            cloned["llm_enriching"] = False
            if ok:
                cloned["commentary_engine"] = "llm"
            memory_cache.set(cache_key, cloned, ttl_seconds=300, persist_disk=True)

        started = memory_cache.trigger_background(job_key, _worker)
        if not started:
            # 若已有同地區背景任務執行中，維持現狀即可
            pass

    def get_news_brief(
        self,
        county: Optional[str] = None,
        town: Optional[str] = None,
        force_refresh: bool = True,
    ) -> Dict[str, Any]:
        """
        極速取得 10 則精選焦點消息（預設 force_refresh=True，每次開啟／重整即時抓取，硬性上限 3.8 秒內回應）。
        """
        settings = get_settings()
        use_county = (county or settings.get("county") or "新竹縣").strip()
        use_town = (town or settings.get("town") or "竹東鎮").strip()
        location_label = f"{use_county}{use_town}".strip() or "新竹縣竹東鎮"
        cache_key = f"{NEWS_CACHE_PREFIX}{use_county}_{use_town}"

        if not force_refresh:
            cached, is_fresh, _ = memory_cache.get(cache_key)
            if cached is not None and is_fresh:
                return cached

        now_tp = get_taipei_now()
        feed_plan = self._build_feed_plan(use_county, use_town)

        raw_buckets: Dict[str, List[Dict[str, Any]]] = {
            "ai_tech": [],
            "business": [],
            "major_event": [],
            "local": [],
        }

        # 關鍵效能保證：使用 wait(timeout=3.8) + shutdown(wait=False)，絕不因單一慢速連線卡住整個請求！
        pool = concurrent.futures.ThreadPoolExecutor(max_workers=len(feed_plan))
        try:
            futures = {
                pool.submit(_fetch_rss_items, url, bucket, def_src, 12, RSS_SINGLE_TIMEOUT_SEC): bucket
                for bucket, url, def_src in feed_plan
            }
            done, _not_done = concurrent.futures.wait(
                futures.keys(),
                timeout=RSS_WALLCLOCK_DEADLINE_SEC,
            )
            for fut in done:
                bucket = futures[fut]
                try:
                    rows = fut.result()
                    if rows:
                        raw_buckets[bucket].extend(rows)
                except Exception:
                    pass
        finally:
            pool.shutdown(wait=False, cancel_futures=True)

        total_fetched = sum(len(v) for v in raw_buckets.values())

        if total_fetched == 0:
            prev_cached, _, _ = memory_cache.get(cache_key)
            if prev_cached is None:
                prev_cached, _, _ = memory_cache.load_disk(cache_key, ttl_seconds=0)
            if prev_cached is not None:
                fallback_out = dict(prev_cached)
                fallback_out["is_live"] = False
                fallback_out["llm_enriching"] = False
                fallback_out["fetch_note"] = "外部新聞源暫時逾時，顯示最近一次成功更新之快取"
                return fallback_out

            offline_items = _build_offline_fallback_items(use_county, use_town)
            return {
                "ok": True,
                "is_live": False,
                "llm_enriching": False,
                "location": {"county": use_county, "town": use_town, "label": location_label},
                "updated_at": now_tp.isoformat(),
                "updated_at_display": now_tp.strftime("%Y-%m-%d %H:%M:%S"),
                "total": len(offline_items),
                "commentary_engine": "heuristic",
                "fetch_note": "目前無法連線外部新聞 RSS，顯示離線備援訊息",
                "priority_breakdown": {"primary_tech_biz": 5, "secondary_major": 3, "tertiary_local": 2},
                "items": offline_items,
            }

        norm_counts: Dict[str, int] = {}
        for rows in raw_buckets.values():
            for r in rows:
                nk = _normalize_title_for_dedup(r["title"])
                if nk:
                    norm_counts[nk] = norm_counts.get(nk, 0) + 1

        bucket_meta = {
            "ai_tech": (1, "主要 · AI 科技"),
            "business": (1, "主要 · 商業財經"),
            "major_event": (2, "次要 · 國內外重大"),
            "local": (3, f"三要 · {location_label}"),
        }
        quotas = [
            ("ai_tech", 3),
            ("business", 2),
            ("major_event", 3),
            ("local", 2),
        ]

        now_ts = now_tp.timestamp()
        for b_key, rows in raw_buckets.items():
            for r in rows:
                nk = _normalize_title_for_dedup(r["title"])
                corr = norm_counts.get(nk, 1)
                cred = _evaluate_credibility(r["title"], r["source"], corroboration_count=corr)
                r["_cred"] = cred
                r["_corr"] = corr
                age_hours = max(0.0, (now_ts - float(r.get("published_ts") or now_ts)) / 3600.0)
                recency_score = max(0.0, 30.0 - age_hours * 0.4)
                local_bonus = 0.0
                if b_key == "local":
                    t_short = re.sub(r"[鄉鎮市區]$", "", use_town) if len(use_town) >= 3 else use_town
                    if t_short and t_short in r["title"]:
                        local_bonus = 18.0
                    elif use_county and use_county in r["title"]:
                        local_bonus = 8.0
                r["_rank_score"] = cred["credibility_score"] * 0.7 + recency_score + local_bonus + min(corr, 3) * 3.0
            rows.sort(key=lambda x: -x["_rank_score"])

        selected: List[Dict[str, Any]] = []
        seen_norms = set()
        seen_urls = set()

        def _try_pick_from(b_key: str, limit: int) -> int:
            picked = 0
            prio, prio_label = bucket_meta[b_key]
            for r in raw_buckets[b_key]:
                if picked >= limit or len(selected) >= NEWS_TARGET_COUNT:
                    break
                if is_excluded_news_item(source=r.get("source", ""), article_url=r.get("url", ""), title=r.get("title", "")):
                    continue
                nk = _normalize_title_for_dedup(r["title"])
                if not nk or nk in seen_norms or r["url"] in seen_urls:
                    continue
                seen_norms.add(nk)
                seen_urls.add(r["url"])
                cred = r["_cred"]
                item = {
                    "rank": len(selected) + 1,
                    "category_key": b_key,
                    "priority": prio,
                    "priority_label": prio_label,
                    "title": r["title"],
                    "url": r["url"],
                    "source": r["source"],
                    "published_display": r["published_display"],
                    "summary": r.get("summary", ""),
                    "corroboration_count": r.get("_corr", 1),
                    "credibility_score": cred["credibility_score"],
                    "credibility_level": cred["credibility_level"],
                    "credibility_label": cred["credibility_label"],
                    "credibility_reason": cred["credibility_reason"],
                    "commentary_source": "heuristic",
                }
                item["commentary"] = _generate_heuristic_commentary(item, location_label)
                selected.append(item)
                picked += 1
            return picked

        for b_key, q in quotas:
            _try_pick_from(b_key, q)

        if len(selected) < NEWS_TARGET_COUNT:
            for b_key in ("ai_tech", "business", "major_event", "local"):
                if len(selected) >= NEWS_TARGET_COUNT:
                    break
                _try_pick_from(b_key, NEWS_TARGET_COUNT - len(selected))

        selected.sort(key=lambda x: (x["priority"], x["rank"]))
        for idx, item in enumerate(selected, start=1):
            item["rank"] = idx

        has_llm = Config.has_valid_key(Config.LLM_API_KEY)
        primary_cnt = sum(1 for x in selected if x["priority"] == 1)
        secondary_cnt = sum(1 for x in selected if x["priority"] == 2)
        tertiary_cnt = sum(1 for x in selected if x["priority"] == 3)

        payload = {
            "ok": True,
            "is_live": True,
            "llm_enriching": has_llm,
            "location": {
                "county": use_county,
                "town": use_town,
                "label": location_label,
            },
            "updated_at": now_tp.isoformat(),
            "updated_at_display": now_tp.strftime("%Y-%m-%d %H:%M:%S"),
            "total": len(selected),
            "commentary_engine": "heuristic",
            "fetch_note": f"已即時彙整 {total_fetched} 則多源新聞並精選 Top {len(selected)}",
            "priority_breakdown": {
                "primary_tech_biz": primary_cnt,
                "secondary_major": secondary_cnt,
                "tertiary_local": tertiary_cnt,
            },
            "items": selected,
        }

        memory_cache.set(cache_key, payload, ttl_seconds=300, persist_disk=True)

        # 非阻塞背景深化 AI 簡評：不拖慢首屏回應！
        if has_llm:
            self._schedule_background_llm_enrichment(cache_key, payload, location_label)

        return payload


news_module = NewsBriefModule()
