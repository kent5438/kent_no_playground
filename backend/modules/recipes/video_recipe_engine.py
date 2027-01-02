"""
影片連結自動產出食譜引擎（支援 YouTube / Instagram Reels & 貼文 / 一般食譜網頁）
- 智慧路由策略（auto）：
  * 預設優先以「Gemini 背景任務（Interactions API background=True / Managed Agent）」執行
  * 若判斷可單純以「Gemini 對話（原生 YouTube 影片理解，或已提供完整貼文文案）」直接完成，自動改用 Gemini 直接對話模式，兼顧速度與準確度
- 完整整理成網站標準食譜格式（菜名、分類、食材克數、調味料匙數、條列步驟、火候小撇步、原始影片來源資訊）
- 零外部相依（純 Python 標準庫 urllib / json / re / html），不須額外安裝 pip 套件
"""
import html as html_lib
import ipaddress
import json
import re
import time
import urllib.error
import urllib.parse
import urllib.request
from typing import Any, Callable, Dict, List, Optional, Tuple

from backend.core.config import Config
from backend.core.llm import (
    call_gemini_video_generate_content,
    call_llm_json,
    create_gemini_interaction,
    extract_interaction_text,
    get_gemini_interaction,
    is_gemini_configured,
    normalize_thinking_level,
    parse_json_from_text,
)
from backend.modules.recipes.custom_recipe_engine import parse_and_polish_custom_recipe

MANAGED_TASK_AGENT = "antigravity-preview-09-2026"

URL_IN_TEXT_RE = re.compile(r"https?://[^\s<>\"'\]\)]+", re.IGNORECASE)

# 網站標準食譜 JSON Schema（供 Gemini Interactions API response_format 使用）
VIDEO_RECIPE_RESPONSE_FORMAT: Dict[str, Any] = {
    "type": "text",
    "mime_type": "application/json",
    "schema": {
        "type": "object",
        "properties": {
            "accessible": {"type": "boolean"},
            "inaccessible_reason": {"type": "string"},
            "video_title": {"type": "string"},
            "source_author": {"type": "string"},
            "title": {"type": "string"},
            "suggested_titles": {"type": "array", "items": {"type": "string"}},
            "subtitle": {"type": "string"},
            "category": {"type": "string"},
            "dish_type": {"type": "string", "enum": ["dish", "veg", "soup"]},
            "tags": {"type": "array", "items": {"type": "string"}},
            "prep_time_min": {"type": "integer"},
            "servings": {"type": "string"},
            "calories_per_serving": {"type": "string"},
            "difficulty": {"type": "string"},
            "ingredients": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {
                        "name": {"type": "string"},
                        "amount": {"type": "string"},
                    },
                    "required": ["name", "amount"],
                },
            },
            "seasonings": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {
                        "name": {"type": "string"},
                        "amount": {"type": "string"},
                    },
                    "required": ["name", "amount"],
                },
            },
            "steps": {"type": "array", "items": {"type": "string"}},
            "fire_tips": {"type": "string"},
            "polish_notes": {"type": "array", "items": {"type": "string"}},
        },
        "required": ["accessible", "title", "ingredients", "steps"],
    },
}


def _is_safe_public_url(url: str) -> bool:
    """Reject non-http(s) URLs and private/loopback IP hosts to avoid SSRF."""
    try:
        parsed = urllib.parse.urlparse(url)
        if parsed.scheme.lower() not in ("http", "https"):
            return False
        host = (parsed.hostname or "").strip().lower()
        if not host or host in ("localhost", "localhost.localdomain") or host.endswith(".local"):
            return False
        try:
            ip = ipaddress.ip_address(host)
            if ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved:
                return False
        except ValueError:
            pass
        return True
    except Exception:
        return False


def detect_video_source(raw_input: str) -> Dict[str, Any]:
    """
    從使用者貼上的連結或分享文字中辨識影片來源平台並正規化 URL。
    回傳：
      {
        "ok": bool,
        "url": canonical_url,
        "original_url": raw_url,
        "platform": "youtube" | "instagram" | "web",
        "platform_label": "YouTube" | "YouTube Shorts" | "Instagram Reels" | "Instagram 貼文" | "食譜網頁／影片",
        "video_id": str,
        "is_shorts": bool,
        "surrounding_text": str,
        "error": str (when ok=False),
      }
    """
    text = (raw_input or "").strip()
    if not text:
        return {"ok": False, "error": "請貼上 YouTube 或 Instagram 影片連結"}

    match = URL_IN_TEXT_RE.search(text)
    if not match:
        # 允許使用者未輸入 https:// 前綴（如 youtu.be/... 或 www.instagram.com/reel/...）
        if re.match(r"^(?:www\.|m\.)?(?:youtube\.com|youtu\.be|instagram\.com|instagr\.am)/", text, re.IGNORECASE):
            raw_url = "https://" + text.split()[0]
            surrounding = text[len(text.split()[0]):].strip()
        else:
            return {"ok": False, "error": "請輸入有效的影片網址（支援 YouTube、YouTube Shorts、Instagram Reels / 貼文）"}
    else:
        raw_url = match.group(0).rstrip(".,;!?，。！？）】》」』")
        surrounding = (text[:match.start()] + " " + text[match.end():]).strip()

    if not _is_safe_public_url(raw_url):
        return {"ok": False, "error": "僅支援公開的 http / https 影片連結"}

    parsed = urllib.parse.urlparse(raw_url)
    host = (parsed.hostname or "").lower()
    path = parsed.path or ""
    qs = urllib.parse.parse_qs(parsed.query)

    # 1. YouTube
    if host in ("youtu.be", "www.youtu.be") or host.endswith("youtube.com"):
        video_id = ""
        is_shorts = False
        if host in ("youtu.be", "www.youtu.be"):
            video_id = path.strip("/").split("/")[0]
        elif path.startswith("/shorts/"):
            video_id = path.split("/shorts/", 1)[1].split("/")[0]
            is_shorts = True
        elif path.startswith("/embed/"):
            video_id = path.split("/embed/", 1)[1].split("/")[0]
        elif path.startswith("/live/"):
            video_id = path.split("/live/", 1)[1].split("/")[0]
        elif "v" in qs and qs["v"]:
            video_id = qs["v"][0].strip()

        video_id = re.sub(r"[^A-Za-z0-9_\-]", "", video_id or "")
        if not video_id:
            return {"ok": False, "error": "無法辨識這則 YouTube 影片 ID，請確認連結是否完整"}

        canonical = f"https://www.youtube.com/watch?v={video_id}"
        return {
            "ok": True,
            "url": canonical,
            "original_url": raw_url,
            "platform": "youtube",
            "platform_label": "YouTube Shorts" if is_shorts else "YouTube",
            "video_id": video_id,
            "is_shorts": is_shorts,
            "surrounding_text": surrounding,
        }

    # 2. Instagram
    if host in ("instagram.com", "www.instagram.com", "m.instagram.com", "instagr.am", "www.instagr.am"):
        ig_match = re.search(r"/(reel|reels|p|tv)/([A-Za-z0-9_\-]+)", path, re.IGNORECASE)
        kind = ig_match.group(1).lower() if ig_match else "post"
        shortcode = ig_match.group(2) if ig_match else ""
        if shortcode:
            norm_kind = "reel" if kind in ("reel", "reels") else kind
            canonical = f"https://www.instagram.com/{norm_kind}/{shortcode}/"
        else:
            canonical = f"https://www.instagram.com{path}"
        label = "Instagram Reels" if kind in ("reel", "reels") else "Instagram 貼文"
        return {
            "ok": True,
            "url": canonical,
            "original_url": raw_url,
            "platform": "instagram",
            "platform_label": label,
            "video_id": shortcode,
            "is_shorts": kind in ("reel", "reels"),
            "surrounding_text": surrounding,
        }

    # 3. Other public recipe / video URLs
    return {
        "ok": True,
        "url": raw_url,
        "original_url": raw_url,
        "platform": "web",
        "platform_label": "食譜網頁／影片",
        "video_id": "",
        "is_shorts": False,
        "surrounding_text": surrounding,
    }


def decide_execution_strategy(
    source_info: Dict[str, Any],
    requested_mode: str = "auto",
    extra_notes: str = "",
) -> Tuple[str, str]:
    """
    決定採用「Gemini 背景任務 (gemini_task)」或「Gemini 直接對話 (gemini_chat)」。
    規則遵循使用者需求：
    - 預設先用 Gemini 任務的方式來執行
    - 若判斷可單純用 Gemini 對話即可完成（例如公開 YouTube 影片支援原生多模態直接看片，或使用者已附上完整文案），則自動改用 Gemini 對話模式
    """
    req = (requested_mode or "auto").strip().lower()
    if req not in ("auto", "gemini_task", "gemini_chat"):
        req = "auto"

    platform = source_info.get("platform", "web")
    notes_clean = (extra_notes or "").strip()
    surrounding = (source_info.get("surrounding_text") or "").strip()
    combined_notes_len = len(notes_clean) + len(surrounding)

    if req == "gemini_task":
        if platform == "youtube":
            return (
                "gemini_task",
                "已指定使用 Gemini 背景任務（非同步觀看 YouTube 影片並整理食譜，長影片不易逾時）",
            )
        return (
            "gemini_task",
            "已指定使用 Gemini 背景任務（啟動背景檢索與結構化食譜產出）",
        )

    if req == "gemini_chat":
        if platform == "youtube":
            return (
                "gemini_chat",
                "已指定使用 Gemini 直接對話（原生多模態觀看 YouTube 影片畫面與旁白）",
            )
        return (
            "gemini_chat",
            "已指定使用 Gemini 直接對話（搭配網址脈絡與即時搜尋解析食譜）",
        )

    # auto（預設智慧判斷：預設任務，可單純對話則改用對話）
    if platform == "youtube":
        return (
            "gemini_chat",
            "YouTube 影片支援 Gemini 原生多模態對話直接觀看畫面與聽旁白，系統自動改用「Gemini 直接對話」快速完成",
        )

    if combined_notes_len >= 50:
        return (
            "gemini_chat",
            "已提供足夠的貼文文案／食譜補充，系統判斷可單純用「Gemini 直接對話」快速整理完成",
        )

    if platform == "instagram":
        return (
            "gemini_task",
            "Instagram 影片／貼文無法由單純對話直接讀片，依預設啟動「Gemini 背景任務」深度檢索與萃取食譜",
        )

    return (
        "gemini_task",
        "非 YouTube 影片連結預設採用「Gemini 背景任務」深度抓取網頁與影片資訊並整理成食譜",
    )


def _extract_meta_content(page_html: str, keys: Tuple[str, ...]) -> str:
    for key in keys:
        patterns = [
            rf'<meta[^>]+(?:property|name)=["\']{re.escape(key)}["\'][^>]+content=["\']([^"\']+)["\']',
            rf'<meta[^>]+content=["\']([^"\']+)["\'][^>]+(?:property|name)=["\']{re.escape(key)}["\']',
        ]
        for pat in patterns:
            m = re.search(pat, page_html, re.IGNORECASE)
            if m and m.group(1).strip():
                return html_lib.unescape(m.group(1).strip())
    return ""


def fetch_public_video_metadata(source_info: Dict[str, Any]) -> Dict[str, str]:
    """
    輕量級公開中繼資料預抓（純標準庫、失敗不阻斷主流程）：
    - YouTube：呼叫公開 oEmbed API 取得精確影片標題與頻道名稱
    - Instagram / 一般網頁：嘗試抓取 OpenGraph / meta description / JSON-LD 貼文文案
    """
    url = source_info.get("url", "")
    platform = source_info.get("platform", "web")
    meta: Dict[str, str] = {"title": "", "author": "", "description": ""}
    if not url or not _is_safe_public_url(url):
        return meta

    headers = {
        "User-Agent": (
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
            "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
        ),
        "Accept-Language": "zh-TW,zh;q=0.9,en;q=0.8",
    }

    if platform == "youtube":
        try:
            oembed_url = "https://www.youtube.com/oembed?" + urllib.parse.urlencode(
                {"url": url, "format": "json"}
            )
            req = urllib.request.Request(oembed_url, headers=headers, method="GET")
            with urllib.request.urlopen(req, timeout=6.0) as resp:
                data = json.loads(resp.read().decode("utf-8", errors="ignore"))
                meta["title"] = str(data.get("title") or "").strip()
                meta["author"] = str(data.get("author_name") or "").strip()
        except Exception:
            pass
        return meta

    # Instagram 或其他公開網頁：嘗試抓取 OG meta / JSON-LD（若被擋或需登入則優雅略過）
    try:
        req = urllib.request.Request(url, headers=headers, method="GET")
        with urllib.request.urlopen(req, timeout=7.0) as resp:
            raw_bytes = resp.read(250_000)
            page_html = raw_bytes.decode("utf-8", errors="ignore")

        og_title = _extract_meta_content(page_html, ("og:title", "twitter:title"))
        og_desc = _extract_meta_content(page_html, ("og:description", "description", "twitter:description"))
        if not og_title:
            m_title = re.search(r"<title[^>]*>(.*?)</title>", page_html, re.IGNORECASE | re.DOTALL)
            if m_title:
                og_title = html_lib.unescape(re.sub(r"\s+", " ", m_title.group(1)).strip())

        # 過濾掉 Instagram 登入牆通用標題，避免干擾模型
        login_noise = ("login • instagram", "instagram", "log in to instagram")
        if og_title and og_title.strip().lower() not in login_noise:
            meta["title"] = og_title[:300]
        if og_desc and "create an account or log in to instagram" not in og_desc.lower():
            meta["description"] = og_desc[:2500]

        # 額外檢查 JSON-LD (Recipe / VideoObject)
        ld_matches = re.findall(
            r'<script[^>]+type=["\']application/ld\+json["\'][^>]*>(.*?)</script>',
            page_html,
            re.IGNORECASE | re.DOTALL,
        )
        for ld_raw in ld_matches[:3]:
            try:
                ld_obj = json.loads(ld_raw.strip())
                items = ld_obj if isinstance(ld_obj, list) else [ld_obj]
                for item in items:
                    if not isinstance(item, dict):
                        continue
                    item_type = str(item.get("@type") or "").lower()
                    if any(k in item_type for k in ("recipe", "video", "socialmediaposting")):
                        if not meta["title"] and item.get("name"):
                            meta["title"] = str(item["name"]).strip()[:300]
                        if not meta["author"]:
                            author = item.get("author")
                            if isinstance(author, dict) and author.get("name"):
                                meta["author"] = str(author["name"]).strip()[:120]
                            elif isinstance(author, str):
                                meta["author"] = author.strip()[:120]
                        extra_parts = []
                        for k in ("description", "articleBody", "caption"):
                            if isinstance(item.get(k), str) and item[k].strip():
                                extra_parts.append(item[k].strip())
                        if isinstance(item.get("recipeIngredient"), list):
                            extra_parts.append("食材：" + "、".join(str(x) for x in item["recipeIngredient"]))
                        if extra_parts:
                            merged = "\n".join(extra_parts)
                            if len(merged) > len(meta["description"]):
                                meta["description"] = merged[:3500]
            except Exception:
                continue
    except Exception:
        pass

    return meta


def _build_video_recipe_prompt(
    *,
    source_info: Dict[str, Any],
    metadata: Dict[str, str],
    extra_notes: str,
    servings: str,
    dish_type_hint: str,
    for_agent_task: bool = False,
) -> Tuple[str, str]:
    """組合給 Gemini 對話或 Gemini 背景任務的系統指令與詳細提示詞。"""
    platform = source_info.get("platform", "web")
    platform_label = source_info.get("platform_label", "影片")
    url = source_info.get("url", "")
    surrounding = source_info.get("surrounding_text", "")
    combined_notes = "\n".join(p for p in (surrounding, (extra_notes or "").strip()) if p).strip()

    hint_map = {
        "soup": "使用者指定為「湯品」(dish_type='soup', category='家常湯品')。",
        "veg": "使用者指定為「季節時蔬」(dish_type='veg', category='季節時蔬')。",
        "dish": "使用者指定為「家常菜」(dish_type='dish')。",
    }
    type_instruction = hint_map.get(
        dish_type_hint,
        "請自動判斷 dish_type（'dish' | 'veg' | 'soup'）與 category（例如：豬肉料理、雞肉料理、牛肉料理、海鮮料理、豆腐/蛋料理、季節時蔬、家常湯品、麵飯主食、甜點點心）。",
    )

    meta_lines = []
    if metadata.get("title"):
        meta_lines.append(f"- 預抓標題：{metadata['title']}")
    if metadata.get("author"):
        meta_lines.append(f"- 創作者／頻道：{metadata['author']}")
    if metadata.get("description"):
        meta_lines.append(f"- 預抓貼文／摘要內容：\n{metadata['description']}")
    meta_block = "\n".join(meta_lines) if meta_lines else "（尚未取得公開預抓摘要）"

    if platform == "youtube":
        source_guidance = (
            "你已直接收到這部 YouTube 影片的多模態影音內容。請仔細觀看影片中的食材畫面、字幕、烹調火候與口述旁白，"
            "完整還原影片中示範的料理食譜。"
        )
    elif for_agent_task:
        source_guidance = (
            f"請透過你的網頁存取／檢索／搜尋工具查閱這則 {platform_label} 連結（{url}），"
            "盡可能取得該貼文／短影音的完整文案、創作者發布的食譜內容、食材份量與步驟。"
            "若該貼文為私人帳號或登入牆導致完全無法取得任何與此料理有關的真實資訊，且使用者也未提供補充文案，"
            "請勿憑空編造無關食譜，務必將 accessible 設為 false 並在 inaccessible_reason 用繁體中文說明原因。"
        )
    else:
        source_guidance = (
            f"請結合連結脈絡（{url}）、搜尋結果、預抓摘要以及使用者補充文案，完整整理出這道料理的食譜。"
            "若完全無法讀取連結內容且無足夠資訊可還原料理，請勿憑空捏造，將 accessible 設為 false 並在 inaccessible_reason 說明原因。"
        )

    system_instruction = (
        "你是專業的台灣家常料理主廚與食譜編輯，擅長從料理教學影片（YouTube / Instagram Reels）與食譜貼文中，"
        "精準萃取食材克數、調味料匙數、條理分明的烹飪步驟與關鍵火候小撇步，並以繁體中文整理成標準結構化 JSON。"
        "你必須只回傳一個合法的 JSON Object，不要加任何前言、結語或 Markdown 說明文字。"
    )

    prompt = (
        f"請根據以下{platform_label}影片來源，產出符合網站標準格式的家常食譜 JSON：\n\n"
        f"【影片來源平台】：{platform_label}\n"
        f"【影片連結】：{url}\n"
        f"【系統預抓公開資訊】：\n{meta_block}\n\n"
        f"【使用者額外補充文案／筆記】：\n{combined_notes or '（無）'}\n\n"
        f"【任務指引】：\n"
        f"1. {source_guidance}\n"
        f"2. 全文一律使用自然流暢的「台灣繁體中文」與常見台灣食材／度量單位（克、大匙、茶匙、ml、顆、瓣等）。\n"
        f"3. 份量請依「{servings}」合理標示；若影片未明確提及份量，請依料理常識合理推估並標示精確數字（避免全部只寫適量）。\n"
        f"4. {type_instruction}\n"
        f"5. 務必將「ingredients（主要食材與辛香料）」與「seasonings（調味料與醬汁）」清楚分開，讓使用者能一鍵匯入採買清單。\n"
        f"6. steps 請整理為 4~8 個清晰、具體、可照做的步驟（含備料、火候、時間與起鍋時機）；fire_tips 請濃縮影片中最關鍵的 1~2 個成功秘訣。\n"
        f"7. polish_notes 請用 2~3 點簡述你從影片整理出的重點（例如：從影片中萃取出幾項食材、整理出關鍵火候秘訣等）。\n\n"
        "請嚴格回傳以下 JSON Object 格式（不得包含其他非 JSON 文字）：\n"
        "{\n"
        '  "accessible": true,\n'
        '  "inaccessible_reason": "",\n'
        '  "video_title": "原始影片標題（若有）",\n'
        '  "source_author": "創作者或頻道名稱（若有）",\n'
        '  "title": "清楚道地的料理菜名",\n'
        '  "suggested_titles": ["菜名1", "候補菜名2", "候補菜名3"],\n'
        '  "subtitle": "一句話形容這道菜的風味與亮點",\n'
        '  "category": "分類名稱（如：豬肉料理、雞肉料理、海鮮料理、季節時蔬、家常湯品）",\n'
        '  "dish_type": "dish | veg | soup",\n'
        f'  "tags": ["自訂食譜", "影片食譜", "{platform_label}", "特色標籤"],\n'
        '  "prep_time_min": 20,\n'
        f'  "servings": "{servings}",\n'
        '  "calories_per_serving": "360 kcal",\n'
        '  "difficulty": "簡單 | 適中",\n'
        '  "ingredients": [{"name": "食材名稱", "amount": "精確份量"}],\n'
        '  "seasonings": [{"name": "調味料名稱", "amount": "精確份量"}],\n'
        '  "steps": ["步驟1", "步驟2", "步驟3", "步驟4"],\n'
        '  "fire_tips": "火候小撇步：...",\n'
        '  "polish_notes": ["整理重點1", "整理重點2"]\n'
        "}"
    )

    return system_instruction, prompt


def _convert_freeform_text_to_recipe_json(
    raw_output_text: str,
    *,
    source_info: Dict[str, Any],
    servings: str,
    dish_type_hint: str,
) -> Optional[Dict[str, Any]]:
    """若 Gemini Agent 回傳的是 Markdown／文字報告而非純 JSON，進行一次快速結構化轉換。"""
    if not raw_output_text or len(raw_output_text.strip()) < 15:
        return None
    platform_label = source_info.get("platform_label", "影片")
    prompt = (
        f"以下是一段從 {platform_label} 料理影片整理出來的文字結果，請將其嚴格轉換成標準食譜 JSON Object。\n"
        "若原文明確指出無法存取貼文／私人帳號且沒有任何食譜內容，請回傳 {\"accessible\": false, \"inaccessible_reason\": \"原因\"}。\n\n"
        f"【原始文字】：\n{raw_output_text[:12000]}\n\n"
        f"【目標份量】：{servings}\n"
        f"【指定類型提示】：{dish_type_hint}\n\n"
        "回傳純 JSON Object，欄位包含：accessible, inaccessible_reason, video_title, source_author, title, "
        "suggested_titles, subtitle, category, dish_type('dish'|'veg'|'soup'), tags, prep_time_min, servings, "
        "calories_per_serving, difficulty, ingredients([{name, amount}]), seasonings([{name, amount}]), "
        "steps([string]), fire_tips, polish_notes([string])。"
    )
    parsed = call_llm_json(
        prompt,
        system_instruction="你是食譜結構化轉換器，請只輸出合法 JSON Object（繁體中文）。",
        thinking_level="low",
        timeout=35.0,
    )
    return parsed if isinstance(parsed, dict) else None


def _finalize_video_recipe_payload(
    *,
    parsed: Dict[str, Any],
    source_info: Dict[str, Any],
    metadata: Dict[str, str],
    servings: str,
    dish_type_hint: str,
    resolved_mode: str,
    mode_reason: str,
    engine_label: str,
    normalize_recipe_fn: Callable[[Dict[str, Any], str], Dict[str, Any]],
) -> Dict[str, Any]:
    """驗證 Gemini 回傳 JSON 並正規化為網站完全一致的食譜結構。"""
    if parsed.get("accessible") is False:
        reason = str(parsed.get("inaccessible_reason") or "").strip()
        if not reason:
            reason = (
                f"無法直接讀取這則 {source_info.get('platform_label', '影片')} 的內容（可能為私人帳號、登入限制或影片已下架）。"
                "建議複製貼文文字貼到「補充貼文文案」欄位再試一次！"
            )
        return {"ok": False, "error": reason}

    title = str(parsed.get("title") or "").strip()
    steps = parsed.get("steps") if isinstance(parsed.get("steps"), list) else []
    ingredients = parsed.get("ingredients") if isinstance(parsed.get("ingredients"), list) else []
    if not title or (not steps and not ingredients):
        return {
            "ok": False,
            "error": (
                f"未能從這則 {source_info.get('platform_label', '影片')} 中辨識出完整食譜內容，"
                "請確認連結為公開料理教學影片，或在下方補充貼文文案後重試。"
            ),
        }

    platform = source_info.get("platform", "web")
    platform_label = source_info.get("platform_label", "影片")
    hint_clean = (dish_type_hint or "auto").strip().lower()
    if hint_clean in ("dish", "veg", "soup"):
        parsed["dish_type"] = hint_clean

    raw_tags = parsed.get("tags") if isinstance(parsed.get("tags"), list) else []
    tags: List[str] = []
    for base_tag in ("自訂食譜", "影片食譜", platform_label):
        if base_tag not in tags:
            tags.append(base_tag)
    for t in raw_tags:
        ts = str(t).strip()
        if ts and ts not in tags:
            tags.append(ts)
    parsed["tags"] = tags[:5]
    parsed["is_custom"] = True
    parsed["source_url"] = source_info.get("url", "")
    parsed["source_platform"] = platform
    parsed["source_author"] = str(parsed.get("source_author") or metadata.get("author") or "").strip()
    parsed["video_title"] = str(parsed.get("video_title") or metadata.get("title") or "").strip()
    parsed["execution_mode"] = resolved_mode
    parsed["execution_reason"] = mode_reason

    normalized = normalize_recipe_fn(parsed, servings)
    normalized["is_custom"] = True
    normalized["source_url"] = parsed["source_url"]
    normalized["source_platform"] = platform
    if parsed["source_author"]:
        normalized["source_author"] = parsed["source_author"]
    if parsed["video_title"]:
        normalized["video_title"] = parsed["video_title"]
    normalized["execution_mode"] = resolved_mode
    normalized["execution_reason"] = mode_reason

    suggested_titles = [
        str(t).strip()
        for t in (parsed.get("suggested_titles") or [])
        if str(t).strip()
    ]
    if normalized["title"] not in suggested_titles:
        suggested_titles.insert(0, normalized["title"])

    polish_notes = [
        str(n).strip()
        for n in (parsed.get("polish_notes") or [])
        if str(n).strip()
    ]
    mode_tag = "Gemini 對話模式" if resolved_mode == "gemini_chat" else "Gemini 背景任務模式"
    if not polish_notes:
        polish_notes = [f"已透過 {mode_tag} 解析 {platform_label} 影片並整理成網站標準食譜格式"]

    return {
        "ok": True,
        "recipe": normalized,
        "auto_named": True,
        "suggested_titles": suggested_titles[:4],
        "polished": True,
        "polish_notes": polish_notes[:4],
        "source": engine_label,
        "resolved_mode": resolved_mode,
        "mode_reason": mode_reason,
        "platform": platform,
        "platform_label": platform_label,
    }


def execute_video_recipe_generation(
    *,
    source_info: Dict[str, Any],
    resolved_mode: str,
    mode_reason: str,
    extra_notes: str = "",
    servings: str = "2 人份",
    dish_type_hint: str = "auto",
    normalize_recipe_fn: Callable[[Dict[str, Any], str], Dict[str, Any]],
    on_progress: Optional[Callable[[str, Optional[str], Optional[str]], None]] = None,
    poll_interval_sec: float = 3.0,
    max_poll_seconds: float = 180.0,
) -> Dict[str, Any]:
    """
    核心執行器：依 resolved_mode 執行「Gemini 直接對話」或「Gemini 背景任務」，
    回傳統一的網站標準食譜結果物件。
    """
    def _report(msg: str, interaction_id: Optional[str] = None, engine: Optional[str] = None):
        if on_progress:
            try:
                on_progress(msg, interaction_id, engine)
            except Exception:
                pass

    platform = source_info.get("platform", "web")
    platform_label = source_info.get("platform_label", "影片")
    url = source_info.get("url", "")
    servings_clean = (servings or "2 人份").strip() or "2 人份"
    hint_clean = (dish_type_hint or "auto").strip().lower()
    if hint_clean not in ("auto", "dish", "veg", "soup"):
        hint_clean = "auto"

    _report(f"正在讀取 {platform_label} 公開資訊...")
    metadata = fetch_public_video_metadata(source_info)
    combined_notes = "\n".join(
        p for p in (source_info.get("surrounding_text", ""), (extra_notes or "").strip()) if p
    ).strip()

    # 若未設定 Gemini API Key，檢查是否有補充文字可退回本地解析引擎
    if not is_gemini_configured():
        fallback_text = combined_notes or metadata.get("description", "")
        if fallback_text:
            _report("未偵測到 Gemini API Key，改以貼文文字搭配本地食譜引擎解析...")
            local_res = parse_and_polish_custom_recipe(
                raw_text=fallback_text,
                user_title=metadata.get("title", ""),
                servings=servings_clean,
                dish_type_hint=hint_clean,
                polish_steps=True,
                normalize_recipe_fn=normalize_recipe_fn,
            )
            if local_res.get("ok") and local_res.get("recipe"):
                rec = local_res["recipe"]
                rec["source_url"] = url
                rec["source_platform"] = platform
                if metadata.get("author"):
                    rec["source_author"] = metadata["author"]
                if metadata.get("title"):
                    rec["video_title"] = metadata["title"]
                rec["execution_mode"] = "local_fallback"
                rec["execution_reason"] = "未設定 Gemini API Key，改用貼文文案以本地引擎解析"
                tags = rec.get("tags") or []
                for t in ("自訂食譜", "影片食譜", platform_label):
                    if t not in tags:
                        tags.append(t)
                rec["tags"] = tags[:5]
                local_res["resolved_mode"] = resolved_mode
                local_res["mode_reason"] = rec["execution_reason"]
                local_res["platform"] = platform
                local_res["platform_label"] = platform_label
                return local_res
        return {
            "ok": False,
            "error": (
                "影片連結自動產出食譜需要設定 Google Gemini API Key（請於 .env 設定 LLM_PROVIDER=gemini 與 LLM_API_KEY）。"
                "或者您也可以先複製貼文文字貼入「補充貼文文案」欄位使用本地引擎整理。"
            ),
        }

    target_model = Config.LLM_MODEL or "gemini-helium"
    thinking_lvl = normalize_thinking_level(Config.LLM_THINKING_LEVEL)

    # =========================================================================
    # 路徑 A：Gemini 直接對話模式 (gemini_chat)
    # =========================================================================
    if resolved_mode == "gemini_chat":
        sys_inst, prompt = _build_video_recipe_prompt(
            source_info=source_info,
            metadata=metadata,
            extra_notes=extra_notes,
            servings=servings_clean,
            dish_type_hint=hint_clean,
            for_agent_task=False,
        )

        raw_text = ""
        engine_label = f"Gemini 直接對話 ({target_model} · {thinking_lvl})"
        err_msg: Optional[str] = None

        if platform == "youtube":
            _report(f"正在以 Gemini 對話直接觀看 YouTube 影片（{target_model}）...", None, engine_label)
            resp, err_msg = create_gemini_interaction(
                model=target_model,
                input_payload=[
                    {"type": "text", "text": prompt},
                    {"type": "video", "uri": url},
                ],
                system_instruction=sys_inst,
                thinking_level=thinking_lvl,
                response_format=VIDEO_RECIPE_RESPONSE_FORMAT,
                background=False,
                timeout=95.0,
            )
            if resp:
                raw_text = extract_interaction_text(resp)
            if not raw_text:
                # 備援：以 generateContent fileData.fileUri 呼叫 YouTube 影片理解
                _report("改以 Gemini generateContent 影片介面重新解析...", None, f"Gemini 影片對話 ({target_model})")
                fb_text, fb_err = call_gemini_video_generate_content(
                    video_uri=url,
                    prompt=prompt,
                    system_instruction=sys_inst,
                    model=target_model,
                    thinking_level=thinking_lvl,
                    timeout=95.0,
                )
                if fb_text:
                    raw_text = fb_text
                    err_msg = None
                elif fb_err:
                    err_msg = fb_err
        else:
            _report(f"正在以 Gemini 對話整合貼文與網址脈絡（{target_model}）...", None, engine_label)
            resp, err_msg = create_gemini_interaction(
                model=target_model,
                input_payload=prompt,
                system_instruction=sys_inst,
                tools=[{"type": "url_context"}, {"type": "google_search"}],
                thinking_level=thinking_lvl,
                response_format=VIDEO_RECIPE_RESPONSE_FORMAT,
                background=False,
                timeout=85.0,
            )
            if resp:
                raw_text = extract_interaction_text(resp)

        if not raw_text:
            return {
                "ok": False,
                "error": f"Gemini 對話解析失敗：{err_msg or '未取得回應內容'}",
            }

        parsed = parse_json_from_text(raw_text)
        if not isinstance(parsed, dict):
            _report("正在整理 Gemini 回應為網站標準食譜格式...")
            parsed = _convert_freeform_text_to_recipe_json(
                raw_text,
                source_info=source_info,
                servings=servings_clean,
                dish_type_hint=hint_clean,
            )

        if not isinstance(parsed, dict):
            return {"ok": False, "error": "Gemini 回傳內容無法解析為食譜格式，請稍後再試"}

        return _finalize_video_recipe_payload(
            parsed=parsed,
            source_info=source_info,
            metadata=metadata,
            servings=servings_clean,
            dish_type_hint=hint_clean,
            resolved_mode="gemini_chat",
            mode_reason=mode_reason,
            engine_label=engine_label,
            normalize_recipe_fn=normalize_recipe_fn,
        )

    # =========================================================================
    # 路徑 B：Gemini 背景任務模式 (gemini_task)
    # - YouTube 強制任務模式：Interactions API background=True 原生觀看影片
    # - Instagram / 非 YouTube：優先啟動 Managed Agent (antigravity-preview-09-2026)
    #   背景任務；若帳號方案未開通 Managed Agent，自動無縫切換為
    #   Interactions API background=True + url_context + google_search
    # =========================================================================
    interaction_resp: Optional[dict] = None
    err_msg = None
    engine_label = ""

    if platform == "youtube":
        sys_inst, prompt = _build_video_recipe_prompt(
            source_info=source_info,
            metadata=metadata,
            extra_notes=extra_notes,
            servings=servings_clean,
            dish_type_hint=hint_clean,
            for_agent_task=False,
        )
        engine_label = f"Gemini 背景任務 ({target_model} · Video)"
        _report("正在建立 Gemini 影片理解背景任務...", None, engine_label)
        interaction_resp, err_msg = create_gemini_interaction(
            model=target_model,
            input_payload=[
                {"type": "text", "text": prompt},
                {"type": "video", "uri": url},
            ],
            system_instruction=sys_inst,
            thinking_level=thinking_lvl,
            response_format=VIDEO_RECIPE_RESPONSE_FORMAT,
            background=True,
            timeout=45.0,
        )
    else:
        sys_inst, prompt = _build_video_recipe_prompt(
            source_info=source_info,
            metadata=metadata,
            extra_notes=extra_notes,
            servings=servings_clean,
            dish_type_hint=hint_clean,
            for_agent_task=True,
        )
        # Tier 1: Gemini Managed Agent 背景任務
        engine_label = f"Gemini 任務 Agent ({MANAGED_TASK_AGENT})"
        _report(f"正在啟動 Gemini 任務 Agent 檢索 {platform_label}...", None, engine_label)
        interaction_resp, err_msg = create_gemini_interaction(
            agent=MANAGED_TASK_AGENT,
            environment="remote",
            input_payload=prompt,
            system_instruction=sys_inst,
            background=True,
            timeout=45.0,
        )

        # Tier 2: 若 Managed Agent 不可用，自動降級為模型背景任務 (url_context + google_search)
        if not interaction_resp:
            engine_label = f"Gemini 背景任務 ({target_model} · URL+Search)"
            _report(f"改以 Gemini 背景任務（網址脈絡＋搜尋）解析 {platform_label}...", None, engine_label)
            interaction_resp, err_msg = create_gemini_interaction(
                model=target_model,
                input_payload=prompt,
                system_instruction=sys_inst,
                tools=[{"type": "url_context"}, {"type": "google_search"}],
                thinking_level=thinking_lvl,
                response_format=VIDEO_RECIPE_RESPONSE_FORMAT,
                background=True,
                timeout=45.0,
            )

    if not interaction_resp:
        return {
            "ok": False,
            "error": f"無法建立 Gemini 背景任務：{err_msg or '請確認 API Key 與網路連線'}",
        }

    interaction_id = str(interaction_resp.get("id") or "").strip()
    status = str(interaction_resp.get("status") or "").lower()
    _report(f"Gemini 背景任務已啟動，正在分析 {platform_label} 內容...", interaction_id, engine_label)

    # 輪詢背景任務直到完成
    started_at = time.monotonic()
    latest_resp = interaction_resp
    while status in ("", "queued", "in_progress"):
        if not interaction_id:
            break
        elapsed = time.monotonic() - started_at
        if elapsed >= max_poll_seconds:
            return {
                "ok": False,
                "error": f"Gemini 背景任務執行超過 {int(max_poll_seconds)} 秒逾時，請稍後再試",
            }
        time.sleep(poll_interval_sec)
        polled, poll_err = get_gemini_interaction(interaction_id)
        if polled:
            latest_resp = polled
            status = str(polled.get("status") or "").lower()
            elapsed_s = int(time.monotonic() - started_at)
            if status in ("queued", "in_progress"):
                _report(
                    f"Gemini 背景任務執行中（已耗時 {elapsed_s} 秒，正在萃取食材與料理步驟）...",
                    interaction_id,
                    engine_label,
                )
        elif poll_err:
            # 暫時性輪詢錯誤容忍一次，下輪再試
            elapsed_s = int(time.monotonic() - started_at)
            _report(f"等待 Gemini 背景任務回應中（{elapsed_s} 秒）...", interaction_id, engine_label)

    if status in ("failed", "cancelled", "incomplete"):
        err_detail = latest_resp.get("error")
        if isinstance(err_detail, dict):
            err_detail = err_detail.get("message") or json.dumps(err_detail, ensure_ascii=False)
        return {
            "ok": False,
            "error": f"Gemini 背景任務未完成（狀態：{status}）{f'：{err_detail}' if err_detail else ''}",
        }

    raw_text = extract_interaction_text(latest_resp)
    if not raw_text:
        return {"ok": False, "error": "Gemini 背景任務已完成但未回傳食譜內容，請稍後再試"}

    _report("已完成影片分析，正在整理為網站食譜格式...", interaction_id, engine_label)
    parsed = parse_json_from_text(raw_text)
    if not isinstance(parsed, dict):
        parsed = _convert_freeform_text_to_recipe_json(
            raw_text,
            source_info=source_info,
            servings=servings_clean,
            dish_type_hint=hint_clean,
        )

    if not isinstance(parsed, dict):
        return {"ok": False, "error": "無法將 Gemini 任務結果整理為標準食譜格式，請再試一次或附上貼文文案"}

    return _finalize_video_recipe_payload(
        parsed=parsed,
        source_info=source_info,
        metadata=metadata,
        servings=servings_clean,
        dish_type_hint=hint_clean,
        resolved_mode="gemini_task",
        mode_reason=mode_reason,
        engine_label=engine_label,
        normalize_recipe_fn=normalize_recipe_fn,
    )
