"""
自訂食譜智慧解析、自動判斷菜名、流程修飾與食材萃取引擎
- 支援使用者自由貼上任意格式的食譜文字（條列式、段落筆記、僅做法、或分開填寫食材與步驟）
- 支援 Gemini / OpenAI LLM 深度解析與流程優化，並具備完整零延遲本地智慧引擎備援
- 自動判斷精準菜名（並提供 2~3 個候補菜名）、料理分類（主菜/家常菜/時蔬/湯品）
- 自動拆分「精確食材清單」與「調味料清單」，可直接無縫匯入智慧採買清單與永久收藏至我的最愛
"""
import re
import uuid
from typing import Any, Callable, Dict, List, Optional, Tuple

from backend.core.config import Config
from backend.core.llm import call_llm_json, normalize_thinking_level
from backend.modules.recipes.meal_set_engine import is_soup_recipe, is_veg_recipe

# 常見台灣家庭調味料關鍵字（用於區分「食材」與「調味料」）
SEASONING_KEYWORDS: Tuple[str, ...] = (
    "醬油膏", "薄鹽醬油", "素蠔油", "辣豆瓣醬", "豆瓣醬", "甜麵醬", "沙茶醬", "番茄醬",
    "胡麻醬", "美乃滋", "破布子", "豆腐乳", "白味噌", "味噌", "烏醋", "白醋", "米醋", "果醋",
    "黑麻油", "花椒油", "橄欖油", "沙拉油", "葵花油", "食用油", "苦茶油", "豬油", "麻油", "香油", "辣油",
    "無鹽奶油", "奶油", "醬油", "蠔油", "米酒", "料理米酒", "紹興酒", "味醂", "魚露",
    "細砂糖", "二砂糖", "白砂糖", "砂糖", "冰糖", "黑糖", "蜂蜜", "海鹽", "鹽巴", "精鹽",
    "白胡椒粉", "黑胡椒粗粒", "黑胡椒粒", "黑胡椒粉", "黑胡椒", "白胡椒", "胡椒粉", "五香粉",
    "七味粉", "咖哩粉", "咖哩塊", "孜然粉", "辣椒粉", "花椒粒", "花椒", "八角", "月桂葉",
    "太白粉水", "太白粉", "玉米粉", "地瓜粉", "樹薯粉", "低筋麵粉", "中筋麵粉", "麵粉",
    "柴魚片", "柴魚高湯", "昆布高湯", "雞高湯", "高湯", "鮮味炒手", "雞粉", "鰹魚粉",
    "檸檬汁", "白芝麻", "黑芝麻", "芝麻", "糖", "鹽", "醋",
)

# 常見主食材關鍵字（依長度由長到短比對，避免短字誤切）
COMMON_INGREDIENT_TERMS: Tuple[str, ...] = tuple(sorted({
    # 豬肉
    "松阪豬肉", "松阪豬", "梅花豬肉片", "梅花豬", "豬五花肉", "豬五花", "五花肉",
    "豬絞肉", "里肌肉排", "豬里肌", "里肌肉", "客家鹹豬肉", "鹹豬肉", "豬排骨", "排骨",
    "豬肋排", "豬大腸", "滷大腸", "大腸", "豬肉片", "豬肉絲", "豬肉", "培根", "火腿", "香腸", "貢丸", "肉丸",
    # 雞鴨肉
    "去骨雞腿肉", "去骨雞腿排", "雞腿肉", "雞腿排", "雞腿", "雞胸肉", "雞胸", "雞柳",
    "雞里肌", "雞翅", "棒棒腿", "雞肉", "鴨肉", "鴨胸",
    # 牛肉
    "牛五花肉", "牛五花", "牛里肌", "牛肉片", "牛肉絲", "骰子牛", "板腱牛", "牛肋條",
    "牛腩", "牛腱", "牛絞肉", "牛排", "牛肉", "羊肉片", "羊肉",
    # 海鮮
    "金目鱸魚", "鱸魚排", "鱸魚", "鮭魚菲力", "鮭魚排", "鮭魚", "鯛魚片", "台灣鯛", "鯛魚",
    "鯖魚", "鱈魚", "吳郭魚", "虱目魚肚", "虱目魚", "吻仔魚", "秋刀魚", "魚排", "魚片", "魚肉",
    "白蝦仁", "草蝦仁", "蝦仁", "白蝦", "草蝦", "鮮蝦", "明蝦", "透抽", "中卷", "小卷", "魷魚", "花枝",
    "文蛤", "蛤蜊", "蚵仔", "鮮蚵", "牡蠣", "干貝", "蟹肉", "蟹味棒", "小魚乾",
    # 蛋豆製品
    "熟鹹鴨蛋", "鹹鴨蛋", "鹹蛋黃", "鹹蛋", "皮蛋", "鳥蛋", "鵪鶉蛋", "雞蛋", "荷包蛋",
    "雞蛋豆腐", "板豆腐", "嫩豆腐", "百頁豆腐", "凍豆腐", "油豆腐", "豆腐", "黃豆干", "五香豆干", "豆干",
    "生豆皮", "炸豆皮", "豆皮", "豆包", "腐竹", "毛豆仁", "毛豆",
    # 蔬菜與瓜果
    "白玉苦瓜", "山苦瓜", "苦瓜", "麻糬茄子", "茄子", "牛番茄", "小番茄", "聖女番茄", "番茄", "蕃茄",
    "高麗菜", "大白菜", "娃娃菜", "小白菜", "空心菜", "地瓜葉", "青江菜", "菠菜", "大陸妹", "A菜",
    "油菜", "芥蘭菜", "芥蘭", "水蓮", "龍鬚菜", "過貓", "青花菜", "花椰菜", "綠花椰", "白花椰",
    "四季豆", "敏豆", "長豆", "甜豆", "豌豆", "秋葵", "蘆筍", "芹菜", "西洋芹", "韭菜花", "韭菜", "韭黃",
    "絲瓜", "澎湖絲瓜", "大黃瓜", "小黃瓜", "櫛瓜", "冬瓜", "南瓜", "蒲瓜", "瓠瓜", "佛手瓜",
    "白蘿蔔", "紅蘿蔔", "胡蘿蔔", "馬鈴薯", "洋芋", "地瓜", "芋頭", "山藥", "蓮藕", "竹筍", "綠竹筍", "筍絲", "茭白筍",
    "玉米筍", "甜玉米", "水果玉米", "玉米", "洋蔥", "紫洋蔥", "甜椒", "紅甜椒", "黃甜椒", "青椒", "彩椒",
    "客家酸菜", "酸菜心", "酸菜", "韓式泡菜", "泡菜", "剝皮辣椒", "木耳", "黑木耳", "白木耳", "海帶芽", "海帶結", "海帶", "昆布", "紫菜",
    # 菇類
    "杏鮑菇", "鮮香菇", "乾香菇", "香菇", "金針菇", "鴻喜菇", "雪白菇", "秀珍菇", "舞菇", "蘑菇", "洋菇", "美白菇",
    # 辛香料
    "青蒜苗", "蒜苗", "蒜頭", "蒜瓣", "蒜末", "蒜片", "大蒜", "青蔥", "蔥花", "蔥段", "三星蔥",
    "老薑", "嫩薑", "薑片", "薑絲", "薑末", "紅辣椒", "朝天椒", "辣椒", "九層塔", "羅勒", "香菜", "紅蔥頭", "枸杞", "紅棗",
    # 主食與配料
    "白飯", "隔夜飯", "白米", "糙米", "烏龍麵", "拉麵", "意麵", "油麵", "義大利麵", "冬粉", "寬粉", "米粉", "粄條", "年糕", "泡麵", "吐司", "麵條",
    "鳳梨", "蘋果", "蛤蠣", "蛋", "蔥", "薑", "蒜",
}, key=len, reverse=True))

# 烹調手法與菜名命名規則
METHOD_PATTERNS: List[Tuple[str, Tuple[str, ...], str]] = [
    ("三杯", ("三杯",), "三杯"),
    ("麻婆", ("麻婆",), "麻婆"),
    ("打拋", ("打拋",), "打拋"),
    ("宮保", ("宮保",), "宮保"),
    ("金沙", ("金沙", "鹹蛋黃"), "金沙"),
    ("糖醋", ("糖醋",), "糖醋"),
    ("照燒", ("照燒",), "照燒"),
    ("沙茶", ("沙茶",), "沙茶炒"),
    ("紅燒", ("紅燒", "滷", "悶煮", "煨煮", "收汁"), "紅燒"),
    ("清蒸", ("清蒸", "蒸鍋", "電鍋蒸", "蒸熟", "大火蒸", "中火蒸", "蒸"), "清蒸"),
    ("燉湯", ("燉湯", "煲湯", "熬湯", "煮湯", "滾水煮", "清燉", "味噌湯", "蛋花湯", "湯鍋"), "湯"),
    ("涼拌", ("涼拌", "冰鎮", "拌勻即可食用"), "涼拌"),
    ("氣炸", ("氣炸鍋", "氣炸"), "氣炸"),
    ("烘烤", ("烤箱", "烘烤", "焗烤"), "烤"),
    ("滑蛋", ("滑蛋", "蛋液"), "滑蛋"),
    ("香煎", ("乾煎", "香煎", "煎至金黃", "兩面煎", "煎熟", "慢煎"), "香煎"),
    ("爆炒", ("爆炒", "蔥爆", "大火快炒", "快炒", "翻炒", "拌炒", "炒香", "炒熟", "炒"), "炒"),
    ("燉煮", ("燉", "煨", "煲"), "煲"),
]

SOUP_STRONG_HINTS = ("湯鍋", "煮湯", "燉湯", "煲湯", "熬湯", "味噌湯", "蛋花湯", "排骨湯", "雞湯", "魚湯", "蛤蜊湯", "蘿蔔湯", "酸辣湯", "羹湯", "高湯 600", "清水 700", "清水 800", "水 600", "水 800", "水 1000")

AROMATIC_ONLY = {"蒜頭", "蒜瓣", "蒜末", "蒜片", "大蒜", "蒜", "青蔥", "蔥花", "蔥段", "蔥", "三星蔥", "老薑", "嫩薑", "薑片", "薑絲", "薑末", "薑", "紅辣椒", "朝天椒", "辣椒", "香菜", "紅蔥頭", "枸杞", "紅棗"}
FLAVOR_HIGHLIGHT_AROMATICS = {
    "九層塔": "塔香",
    "羅勒": "塔香",
    "蒜苗": "蒜苗",
    "青蒜苗": "蒜苗",
    "青蔥": "蔥爆",
    "蔥段": "蔥香",
    "蒜頭": "蒜香",
    "蒜片": "蒜香",
    "蒜末": "蒜香",
    "老薑": "薑香",
    "嫩薑": "薑絲",
    "薑絲": "薑絲",
    "奶油": "奶油",
    "無鹽奶油": "奶油",
    "黑麻油": "麻油",
    "麻油": "麻油",
    "沙茶醬": "沙茶",
    "辣豆瓣醬": "川味辣炒",
    "豆瓣醬": "醬燒",
    "甜麵醬": "醬爆",
    "豆腐乳": "腐乳",
    "破布子": "樹子",
    "味噌": "味噌",
    "白味噌": "味噌",
    "剝皮辣椒": "剝皮辣椒",
    "酸菜": "酸菜",
    "泡菜": "泡菜",
    "咖哩塊": "咖哩",
    "咖哩粉": "咖哩",
}

AMOUNT_REGEX = re.compile(
    r"((?:約|大約|大概)?\s*(?:\d+(?:\.\d+)?(?:\s*[~～\-]\s*\d+(?:\.\d+)?)?|[一二兩三四五六七八九十半少許適量]+)\s*"
    r"(?:公斤|台斤|斤|公克|克|g|kg|毫升|ml|cc|公升|l|大匙|茶匙|小匙|湯匙|匙|杯|碗|顆|粒|個|片|條|根|支|把|束|朵|瓣|塊|盒|包|罐|瓶|隻|尾|段|份|滴|撮)|適量|少許)",
    re.IGNORECASE,
)


def _is_seasoning_name(name: str) -> bool:
    clean = re.sub(r"[（(][^）)]*[）)]", "", name or "").strip()
    if not clean:
        return False
    # 避免「雞蛋豆腐」誤判為「豆腐乳」或「杏鮑菇」誤判
    for kw in SEASONING_KEYWORDS:
        if clean == kw or (len(kw) >= 2 and kw in clean and not any(m in clean for m in ("豆腐", "豬", "雞", "牛", "魚", "蝦", "菜", "菇", "蛋") if kw not in ("豆腐乳", "無鹽奶油", "奶油", "雞高湯", "雞粉", "柴魚高湯", "柴魚片", "魚露"))):
            return True
    if clean in ("油", "鹽", "糖", "醋", "酒", "水", "清水", "熱水", "溫水", "冷水"):
        return True
    return False


def _canonical_short_name(raw: str) -> str:
    s = re.sub(r"[（(][^）)]*[）)]", "", str(raw or "")).strip()
    s = re.sub(r"^(?:新鮮|市售|自製|去皮|去籽|洗淨|切塊|切片|切段|切絲|切丁|切末|帶皮|無骨)\s*", "", s)
    return s.strip() or str(raw or "").strip()


# 同義食材歸一群組（避免同時抽出「豬五花」與「五花肉」、或「蒜頭」與「蒜片」造成採買重複）
SYNONYM_DEDUP_GROUPS: Tuple[Tuple[str, ...], ...] = (
    ("豬五花肉", "豬五花", "五花肉"),
    ("松阪豬肉", "松阪豬"),
    ("梅花豬肉片", "梅花豬"),
    ("豬里肌", "里肌肉", "里肌肉排"),
    ("去骨雞腿肉", "去骨雞腿排", "雞腿肉", "雞腿排", "雞腿"),
    ("雞胸肉", "雞胸"),
    ("蒜頭", "蒜瓣", "蒜片", "蒜末", "大蒜", "蒜"),
    ("青蔥", "蔥段", "蔥花", "三星蔥", "蔥"),
    ("青蒜苗", "蒜苗"),
    ("老薑", "嫩薑", "薑片", "薑絲", "薑末", "薑"),
    ("紅辣椒", "朝天椒", "辣椒"),
    ("牛番茄", "小番茄", "聖女番茄", "番茄", "蕃茄"),
    ("黃豆干", "五香豆干", "豆干"),
    ("白蝦仁", "草蝦仁", "蝦仁"),
    ("鮮香菇", "乾香菇", "香菇"),
    ("胡蘿蔔", "紅蘿蔔"),
    ("洋芋", "馬鈴薯"),
)


def _dedup_family_key(name: str) -> str:
    short = _canonical_short_name(name)
    for grp in SYNONYM_DEDUP_GROUPS:
        if any(tok == short or (len(tok) >= 2 and tok in short) for tok in grp):
            return grp[0]
    return short


def _parse_ingredient_line(line: str) -> Optional[Tuple[str, str]]:
    text = re.sub(r"^[\-\*•·●▪▸\d\.\)、\s]+", "", line.strip()).strip()
    if not text or len(text) > 48:
        return None
    # 支援「食材：份量」或「食材 份量」
    colon_match = re.match(r"^([^:：]{1,28})[:：]\s*(.+)$", text)
    if colon_match:
        name = colon_match.group(1).strip()
        amt = colon_match.group(2).strip()
        if name:
            return name, amt or "適量"

    amt_match = AMOUNT_REGEX.search(text)
    if amt_match:
        amt = amt_match.group(1).strip()
        name = (text[:amt_match.start()] + text[amt_match.end():]).strip(" ：:,，、-－")
        if name:
            return name, amt
    return text, "適量"


def _extract_sections_and_items(
    raw_text: str,
    ingredients_text: str = "",
) -> Tuple[Optional[str], List[Dict[str, str]], List[Dict[str, str]], List[str]]:
    """從自由輸入文字中切分可能存在的標題、食材、調味料與原始步驟行。"""
    lines = [ln.strip() for ln in re.split(r"[\r\n]+", raw_text or "") if ln.strip()]
    explicit_title: Optional[str] = None
    ingredients: List[Dict[str, str]] = []
    seasonings: List[Dict[str, str]] = []
    raw_steps: List[str] = []

    seen_ing = set()
    seen_seas = set()

    def _add_item(name: str, amount: str, force_seasoning: Optional[bool] = None):
        clean_name = name.strip(" ：:,，、;；")
        if not clean_name or len(clean_name) > 40:
            return
        # 過濾像步驟句子的雜訊
        if any(v in clean_name for v in ("分鐘", "起鍋", "關火", "翻炒", "煮滾", "倒入", "加熱")):
            return
        is_seas = force_seasoning if force_seasoning is not None else _is_seasoning_name(clean_name)
        key = _canonical_short_name(clean_name) if is_seas else _dedup_family_key(clean_name)
        if is_seas:
            if key not in seen_seas:
                seen_seas.add(key)
                seasonings.append({"name": clean_name, "amount": amount or "適量"})
        else:
            if key not in seen_ing:
                seen_ing.add(key)
                ingredients.append({"name": clean_name, "amount": amount or "適量"})

    # 1. 先解析使用者額外填寫的 ingredients_text 欄位
    if ingredients_text and ingredients_text.strip():
        for chunk in re.split(r"[\r\n,，、;；]+", ingredients_text.strip()):
            chunk = chunk.strip()
            if not chunk:
                continue
            parsed = _parse_ingredient_line(chunk)
            if parsed:
                _add_item(parsed[0], parsed[1])

    # 2. 解析主文區塊
    mode = "auto"  # 'auto' | 'ingredients' | 'seasonings' | 'steps'
    step_action_hints = ("先", "將", "把", "熱鍋", "起鍋", "放入", "加入", "倒入", "淋入", "翻炒", "拌炒", "煎", "煮", "蒸", "燉", "切", "洗淨", "爆香", "關火", "盛盤", "醃", "燙", "汆燙", "悶")

    for idx, ln in enumerate(lines):
        # 明確菜名標記
        m_title = re.match(r"^(?:菜名|料理名稱|食譜名稱|名稱|料理)[:：]\s*(.+)$", ln)
        if m_title:
            explicit_title = m_title.group(1).strip()
            continue

        # 區塊切換標頭
        m_ing_hdr = re.match(r"^(?:主要食材|所需食材|食材清單|食材|材料|備料|主料|配料)[:：]?\s*(.*)$", ln)
        if m_ing_hdr:
            mode = "ingredients"
            rest = m_ing_hdr.group(1).strip()
            if rest:
                for tok in re.split(r"[,，、;；]+", rest):
                    parsed = _parse_ingredient_line(tok)
                    if parsed:
                        _add_item(parsed[0], parsed[1], force_seasoning=False)
            continue

        m_seas_hdr = re.match(r"^(?:調味料|調味|醬料|醬汁|醃料)[:：]?\s*(.*)$", ln)
        if m_seas_hdr:
            mode = "seasonings"
            rest = m_seas_hdr.group(1).strip()
            if rest:
                for tok in re.split(r"[,，、;；]+", rest):
                    parsed = _parse_ingredient_line(tok)
                    if parsed:
                        _add_item(parsed[0], parsed[1], force_seasoning=True)
            continue

        m_step_hdr = re.match(r"^(?:烹飪步驟|步驟|做法|作法|料理步驟|流程|料理流程)[:：]?\s*(.*)$", ln)
        if m_step_hdr:
            mode = "steps"
            rest = m_step_hdr.group(1).strip()
            if rest:
                raw_steps.append(rest)
            continue

        # 若是第一行、很短（<= 16字）、沒有動詞也沒有序號與冒號，極可能是使用者貼上的標題
        if (
            idx == 0
            and mode == "auto"
            and explicit_title is None
            and len(lines) >= 2
            and 2 <= len(ln) <= 16
            and not re.match(r"^[\d一二三四五六七八九十]+[\.\)、]", ln)
            and not any(h in ln for h in step_action_hints)
            and not re.search(r"[,，、。;；:：]", ln)
        ):
            explicit_title = ln.strip("【】[]「」『』# ")
            continue

        if mode == "ingredients":
            for tok in re.split(r"[,，、;；]+", ln):
                parsed = _parse_ingredient_line(tok)
                if parsed:
                    _add_item(parsed[0], parsed[1])
        elif mode == "seasonings":
            for tok in re.split(r"[,，、;；]+", ln):
                parsed = _parse_ingredient_line(tok)
                if parsed:
                    _add_item(parsed[0], parsed[1], force_seasoning=True)
        elif mode == "steps":
            raw_steps.append(ln)
        else:
            # auto 模式：判斷這一行像是食材項目還是步驟描述
            is_short_item = (
                len(ln) <= 24
                and not any(v in ln for v in ("翻炒", "拌炒", "爆香", "起鍋", "關火", "盛盤", "轉小火", "轉大火", "煮滾", "悶煮", "倒入", "放入", "把", "接著", "最後"))
                and (AMOUNT_REGEX.search(ln) is not None or ("、" in ln and len(ln) <= 22))
            )
            if is_short_item and not re.match(r"^\d+[\.\)、]", ln):
                for tok in re.split(r"[,，、;；]+", ln):
                    parsed = _parse_ingredient_line(tok)
                    if parsed:
                        _add_item(parsed[0], parsed[1])
            else:
                raw_steps.append(ln)

    # 3. 從整個文本補掃描遺漏的食材與調味料（確保即使使用者只寫一段做法，也能完整萃取出採買食材！）
    full_scan_text = f"{ingredients_text or ''}\n{raw_text or ''}"

    # 掃描調味料
    for kw in sorted(SEASONING_KEYWORDS, key=len, reverse=True):
        if kw in full_scan_text:
            # 避免「逼出豬油 / 逼出雞油」誤判成需要額外採買豬油
            if kw in ("豬油", "雞油") and re.search(rf"(?:逼出|煎出|鍋中){kw}", full_scan_text):
                continue
            # 避免「醬油膏」已抓到後又重複抓「醬油」
            if any(kw != existing["name"] and kw in existing["name"] for existing in seasonings):
                continue
            # 嘗試找後方或緊鄰前方的份量（例如「醬油 1.5大匙」或「半茶匙糖」）
            m_after = re.search(rf"{re.escape(kw)}\s*(?:約|大約)?\s*({AMOUNT_REGEX.pattern})", full_scan_text)
            m_before = re.search(rf"({AMOUNT_REGEX.pattern})\s*(?:的)?\s*{re.escape(kw)}", full_scan_text)
            amt = (
                m_after.group(1).strip()
                if m_after
                else (m_before.group(1).strip() if m_before else "適量")
            )
            _add_item(kw, amt, force_seasoning=True)

    # 掃描主食材
    occupied_spans: List[Tuple[int, int]] = []
    for term in COMMON_INGREDIENT_TERMS:
        for m in re.finditer(re.escape(term), full_scan_text):
            s, e = m.start(), m.end()
            # 避免子字串重疊（例如已匹配「松阪豬肉」就不再匹配「豬肉」；已匹配「白蘿蔔」不再匹配「蘿蔔」）
            if any(not (e <= os or s >= oe) for os, oe in occupied_spans):
                continue
            # 避免單字「蛋」在「蛋黃」「鹹蛋」或「蔥」在「洋蔥」中誤觸（已靠長度排序 + occupied_spans 排除）
            # 額外避免「大蒜/蒜」與「蒜苗」混、以及「高湯」誤判
            if term in ("蛋", "蔥", "薑", "蒜"):
                # 若已被更長詞彙涵蓋則跳過
                if any(term in existing["name"] for existing in ingredients):
                    occupied_spans.append((s, e))
                    continue
            # 避免調味料中的字被抓成食材（例如「黑胡椒」不進食材、「番茄醬」不進「番茄」）
            after_char = full_scan_text[e:e + 1]
            before_char = full_scan_text[max(0, s - 2):s]
            if term in ("番茄", "蕃茄", "辣椒", "芝麻", "檸檬", "鳳梨", "蒜", "蔥", "薑", "豆腐") and after_char in ("醬", "油", "粉", "醋", "汁", "乳", "精"):
                continue
            if term == "蛋" and (before_char.endswith("鹹") or before_char.endswith("皮") or after_char in ("液", "黃", "白", "餅", "糕")):
                # 「蛋液」通常代表有雞蛋
                if after_char == "液" and not any("蛋" in it["name"] for it in ingredients):
                    occupied_spans.append((s, e))
                    _add_item("雞蛋", "2~3 顆", force_seasoning=False)
                continue
            occupied_spans.append((s, e))
            # 找緊接在後面的份量
            tail = full_scan_text[e:e + 18]
            m_amt = re.match(rf"^[\s:：]*({AMOUNT_REGEX.pattern})", tail)
            amt = m_amt.group(1).strip() if m_amt else "適量"
            display_term = {"蛋": "雞蛋", "蔥": "青蔥", "蒜": "蒜頭", "薑": "老薑"}.get(term, term)
            if not any(_canonical_short_name(it["name"]) == display_term or display_term in it["name"] or it["name"] in display_term for it in ingredients):
                _add_item(display_term, amt, force_seasoning=False)

    return explicit_title, ingredients, seasonings, raw_steps


def _infer_dish_type(title: str, raw_text: str, ingredients: List[Dict[str, str]], hint: str = "") -> str:
    hint_clean = (hint or "").strip().lower()
    if hint_clean in ("soup", "veg", "dish"):
        return hint_clean

    combined = f"{title} {raw_text}"
    if any(k in combined for k in SOUP_STRONG_HINTS) or title.endswith("湯") or title.endswith("羹") or "湯品" in combined:
        return "soup"

    ing_names = " ".join(i["name"] for i in ingredients)
    fake_recipe = {"title": title, "category": "", "ingredients": ingredients}
    if is_soup_recipe(fake_recipe):
        return "soup"

    meat_hints = ("豬", "牛", "雞", "鴨", "羊", "排骨", "五花", "松阪", "里肌", "絞肉", "肉", "蝦", "魚", "魷魚", "透抽", "中卷", "蛤蜊", "蚵", "大腸", "培根", "香腸", "火腿", "貢丸")
    has_meat = any(m in ing_names or m in title for m in meat_hints)
    if not has_meat and is_veg_recipe(fake_recipe):
        return "veg"
    return "dish"


def _infer_category(dish_type: str, title: str, ingredients: List[Dict[str, str]]) -> str:
    if dish_type == "soup":
        return "家常湯品"
    if dish_type == "veg":
        return "季節時蔬"
    text = title + " " + " ".join(i["name"] for i in ingredients)
    if any(k in text for k in ("豬", "五花", "松阪", "里肌", "排骨", "絞肉", "鹹豬肉", "大腸")):
        return "豬肉料理"
    if any(k in text for k in ("雞", "雞腿", "雞胸", "雞柳")):
        return "雞肉料理"
    if any(k in text for k in ("牛", "牛腩", "牛肋", "骰子牛", "牛排")):
        return "牛肉料理"
    if any(k in text for k in ("蝦", "魚", "鱸魚", "鮭魚", "鯛魚", "鯖魚", "蛤蜊", "魷魚", "透抽", "中卷", "蚵")):
        return "海鮮料理"
    if any(k in text for k in ("豆腐", "豆干", "豆皮")):
        return "豆腐/蛋料理"
    if any(k in text for k in ("蛋", "雞蛋")):
        return "蛋料理"
    return "自訂家常菜"


def _auto_generate_titles(
    raw_text: str,
    ingredients: List[Dict[str, str]],
    seasonings: List[Dict[str, str]],
    dish_type_hint: str = "",
) -> Tuple[str, List[str]]:
    """依食材、調味料與烹調手法自動判斷最自然道地的台灣家常菜名（含 2~3 個候補）。"""
    all_ing_names = [_canonical_short_name(i["name"]) for i in ingredients]
    all_seas_names = [_canonical_short_name(s["name"]) for s in seasonings]

    core_ings = [x for x in all_ing_names if x not in AROMATIC_ONLY]
    if not core_ings:
        core_ings = all_ing_names[:2]

    # 排序：蛋白質 / 主角優先，其次蔬菜
    protein_hints = ("豬", "牛", "雞", "鴨", "羊", "排骨", "五花", "松阪", "里肌", "絞肉", "鹹豬肉", "大腸", "蝦", "魚", "鱸魚", "鮭魚", "鯛魚", "鯖魚", "魷魚", "透抽", "中卷", "蛤蜊", "蚵", "豆腐", "豆干", "蛋")
    proteins = [x for x in core_ings if any(p in x for p in protein_hints)]
    vegs = [x for x in core_ings if x not in proteins]
    ordered_mains = (proteins + vegs)[:3]

    # 偵測特殊經典風味關鍵字
    flavor_prefix = ""
    for kw, prefix in FLAVOR_HIGHLIGHT_AROMATICS.items():
        if kw in raw_text or kw in all_ing_names or kw in all_seas_names:
            flavor_prefix = prefix
            break

    # 偵測烹調手法
    method_label = "家常炒"
    method_verb = "炒"
    for label, kws, verb in METHOD_PATTERNS:
        if any(k in raw_text for k in kws):
            method_label = label
            method_verb = verb
            break

    is_soup = (
        dish_type_hint == "soup"
        or method_verb == "湯"
        or any(k in raw_text for k in SOUP_STRONG_HINTS)
    )

    candidates: List[str] = []

    if is_soup:
        main_pair = "".join(ordered_mains[:2]) if ordered_mains else "家常時蔬"
        if flavor_prefix and flavor_prefix not in main_pair:
            candidates.append(f"{flavor_prefix}{main_pair}湯")
        candidates.append(f"家常{main_pair}暖胃湯")
        if ordered_mains:
            candidates.append(f"清燉{main_pair}湯")
    else:
        if len(ordered_mains) >= 2:
            m1, m2 = ordered_mains[0], ordered_mains[1]
            # 常見自然組合命名
            if method_label in ("三杯", "麻婆", "打拋", "宮保", "金沙", "糖醋", "照燒"):
                candidates.append(f"{method_label}{m1}{m2}")
                candidates.append(f"家常{method_label}{m1}")
            elif method_verb in ("炒", "香煎", "紅燒", "清蒸", "涼拌", "氣炸", "烤", "滑蛋", "煲"):
                if method_verb == "炒":
                    if flavor_prefix and flavor_prefix not in (m1 + m2):
                        candidates.append(f"{flavor_prefix}{m1}炒{m2}")
                    candidates.append(f"{m2}炒{m1}")
                    candidates.append(f"家常{m1}{m2}快炒")
                elif method_verb == "滑蛋":
                    non_egg = [x for x in ordered_mains if "蛋" not in x]
                    partner = non_egg[0] if non_egg else m1
                    candidates.append(f"{partner}滑蛋")
                    candidates.append(f"家常{partner}炒滑蛋")
                elif method_verb == "香煎":
                    candidates.append(f"{flavor_prefix}香煎{m1}{m2}" if flavor_prefix else f"香煎{m1}{m2}")
                    candidates.append(f"焦香{m1}佐{m2}")
                elif method_verb == "紅燒":
                    candidates.append(f"紅燒{m1}{m2}")
                    candidates.append(f"醬香滷{m1}{m2}")
                elif method_verb == "清蒸":
                    candidates.append(f"{flavor_prefix}清蒸{m1}" if flavor_prefix else f"清蒸{m1}{m2}")
                    candidates.append(f"家常鮮蒸{m1}")
                else:
                    candidates.append(f"{method_verb}{m1}{m2}")
                    candidates.append(f"家常{m1}{m2}")
            else:
                candidates.append(f"{method_verb}{m1}{m2}")
        elif len(ordered_mains) == 1:
            m1 = ordered_mains[0]
            if flavor_prefix and flavor_prefix not in m1:
                candidates.append(f"{flavor_prefix}{method_verb}{m1}")
            candidates.append(f"家常{method_verb}{m1}")
            candidates.append(f"私房風味{m1}")
        else:
            candidates.append("私房家常自煮料理")
            candidates.append("主廚特調家常菜")

    # 清理重複與過長
    cleaned: List[str] = []
    for c in candidates:
        c = re.sub(r"\s+", "", c).strip()
        # 移除連續重複字詞（例如「蒜苗蒜苗」或「炒炒」）
        c = re.sub(r"(.{1,3})\1", r"\1", c)
        if c and c not in cleaned:
            cleaned.append(c[:22])

    primary = cleaned[0] if cleaned else "私房家常料理"
    return primary, cleaned[:3]


def _split_and_polish_steps(
    raw_steps: List[str],
    raw_text: str,
    ingredients: List[Dict[str, str]],
    polish_steps: bool = True,
) -> Tuple[List[str], List[str], List[str]]:
    """
    回傳 (steps_to_use, original_steps, polish_notes)。
    """
    # 先把原始文字整理成乾淨條列
    source_lines = raw_steps if raw_steps else [ln.strip() for ln in re.split(r"[\r\n]+", raw_text or "") if ln.strip()]
    original_steps: List[str] = []

    for ln in source_lines:
        # 去除前綴序號（1. / 1、/ (1) / 步驟1：）
        cleaned = re.sub(r"^(?:步驟\s*\d+[:：.\s]*|[\(（]?\d+[\)）]?[\.\)、\s]+|[一二三四五六七八九十]+[、.\s]+|[\-\*•·●]+\s*)", "", ln.strip()).strip()
        if not cleaned:
            continue
        # 若單行很長且含多個句號或「接著/然後/最後」或逗號串接動作，協助拆分成易讀步驟
        if len(cleaned) > 42 and any(sep in cleaned for sep in ("。", "；", "，", ",", "然後", "接著", "再來", "最後")):
            parts = re.split(
                r"[。；;]+|(?=(?:然後|接著|再來|最後))|[，,]\s*(?=(?:再放|再加|再下|再倒|再淋|再將|再把|再轉|丟|放入|加入|倒入|淋入|沿鍋邊|沿著鍋邊|轉中火|轉大火|轉小火|起鍋前))",
                cleaned,
            )
            for p in parts:
                p_clean = p.strip(" ，,、。")
                if len(p_clean) >= 4:
                    original_steps.append(p_clean + "。")
        else:
            if not cleaned.endswith(("。", "！", "!", "？")):
                cleaned += "。"
            original_steps.append(cleaned)

    if not original_steps:
        ing_preview = "、".join(_canonical_short_name(i["name"]) for i in ingredients[:4]) or "所有食材"
        original_steps = [
            f"將{ing_preview}洗淨瀝乾並切成適口大小備用。",
            "熱鍋下少許油爆香辛香料，放入主食材翻炒至熟透入味。",
            "加入調味料翻拌均勻，調整鹹淡後即可起鍋盛盤。",
        ]

    if not polish_steps:
        return original_steps, original_steps, ["已保留您的原始步驟寫法，並協助條列編號整理。"]

    polished: List[str] = []
    notes: List[str] = []

    # 檢查是否缺少「前置備料」步驟
    first_step = original_steps[0]
    has_prep = any(k in first_step for k in ("洗", "切", "備料", "醃", "汆燙", "退冰", "泡", "去皮", "拍碎", "打散"))
    if not has_prep and ingredients:
        prep_names = "、".join(_canonical_short_name(i["name"]) for i in ingredients[:5])
        polished.append(f"【前置備料】將「{prep_names}」洗淨瀝乾，依口感切成大小一致的適口塊狀或薄片備用。")
        notes.append("補齊前置備料步驟，讓實際下廚順序更流暢")

    for idx, st in enumerate(original_steps):
        text = st.strip()
        # 優化口語連接詞與標點
        text = re.sub(r"^(?:然後|再來|之後|接著再)[，,\s]*", "接著", text)
        text = re.sub(r"\s{2,}", " ", text)
        # 補上適當階段提示（只在未帶標記時柔和潤飾）
        if idx == len(original_steps) - 1 and not any(k in text for k in ("起鍋", "盛盤", "關火", "享用", "上桌")):
            text = text.rstrip("。") + "，確認熟度與鹹淡適中後即可關火起鍋盛盤。"
            notes.append("在結尾補上確認熟度與起鍋收尾提示")
        polished.append(text)

    if len(polished) != len(original_steps) or polished != original_steps:
        notes.insert(0, "已將流程修飾為清晰條列式下廚順序")
    else:
        notes.append("步驟結構已清晰完整，僅協助統一格式與標點")

    return polished, original_steps, notes


def _build_fire_tip(dish_type: str, raw_text: str, ingredients: List[Dict[str, str]]) -> str:
    combined = f"{raw_text} " + " ".join(i["name"] for i in ingredients)
    if dish_type == "soup":
        if "味噌" in combined:
            return "火候小撇步：味噌務必於關火或轉最小火時用湯杓化開拌入，不可大火久滾，才能保留濃醇豆香。"
        return "火候小撇步：煮湯先大火煮滾撈除浮沫，再轉中小火慢煨引出食材甘甜，起鍋前再調整鹽度最鮮美。"
    if any(k in combined for k in ("豆腐", "魚", "雞腿")):
        return "火候小撇步：煎主食材前先將表面水分擦乾，下鍋後保持中小火先靜置 1.5~2 分鐘定型再翻面，較不易沾鍋或碎裂。"
    if any(k in combined for k in ("蛋", "滑蛋")):
        return "火候小撇步：蛋液下鍋後維持中火輕推，炒至七、八分熟即可關火利用餘溫熟成，口感最滑嫩多汁。"
    if "麻油" in combined or "奶油" in combined:
        return "火候小撇步：麻油與奶油不耐高溫久煎，建議中後段轉中小火再下鍋拌香，香氣最濃郁且不易發苦。"
    return "火候小撇步：先爆香辛香料再依食材耐煮程度依序下鍋，醬油或米酒可沿熱鍋邊熗入提香，起鍋前大火快炒收汁更下飯！"


def _estimate_prep_time(dish_type: str, steps: List[str], raw_text: str) -> int:
    # 嘗試從文中抓出明確分鐘數
    mins = [int(m) for m in re.findall(r"(\d{1,3})\s*(?:分鐘|分)", raw_text or "")]
    if mins:
        total = min(120, max(10, sum(mins) + 5))
        return total
    if dish_type == "soup":
        return 25
    return min(45, max(12, len(steps) * 4 + 5))


def _parse_via_llm(
    raw_text: str,
    user_title: str,
    ingredients_text: str,
    servings: str,
    dish_type_hint: str,
    polish_steps: bool,
) -> Optional[Dict[str, Any]]:
    """使用設定的 LLM（Gemini / OpenAI）解析自訂食譜、自動判斷菜名並修飾流程。"""
    if not Config.has_valid_key(Config.LLM_API_KEY):
        return None

    title_instruction = (
        f"使用者已填寫菜名：「{user_title}」，請沿用此菜名，並於 suggested_titles 提供 2~3 個精煉或同義候補菜名。"
        if user_title
        else "使用者未填寫菜名，請務必依據食譜內容與食材，自動判斷一個最道地、清楚好記的台灣家常菜名作為 title，並於 suggested_titles 提供 3 個精選菜名選項（第 1 個與 title 相同）。"
    )
    polish_instruction = (
        "請幫使用者『修飾與優化』烹飪流程（polish_steps=true）：將零散筆記整理成邏輯順暢、條理分明的 4~6 個步驟（備料→爆香/處理主料→調味煨炒→起鍋），補齊合理的火候與時間建議，並在 polish_notes 列出 1~3 條你優化了什麼。"
        if polish_steps
        else "使用者選擇保留原始做法（polish_steps=false）：請忠實保留使用者的原意與做法語氣，僅做清晰分點條列整理，不要過度改寫，並在 polish_notes 簡述整理結果。"
    )
    hint_map = {
        "soup": "使用者指定為「湯品」(dish_type='soup', category='家常湯品')。",
        "veg": "使用者指定為「時蔬料理」(dish_type='veg', category='季節時蔬')。",
        "dish": "使用者指定為「家常菜」(dish_type='dish')。",
    }
    type_instruction = hint_map.get(dish_type_hint, "請自動判斷 dish_type（'dish' | 'veg' | 'soup'）與 category（如：豬肉料理、雞肉料理、海鮮料理、豆腐/蛋料理、季節時蔬、家常湯品）。")

    prompt = (
        "請將以下使用者自行輸入的食譜資料，整理成標準結構化食譜 JSON 物件（只回傳純 JSON Object，不要任何其他文字）：\n\n"
        f"【使用者額外填寫的食材】：\n{ingredients_text or '（未另填，請直接從食譜內文萃取）'}\n\n"
        f"【使用者填寫的食譜內容】：\n{raw_text}\n\n"
        f"【份量】：{servings}\n"
        f"1. {title_instruction}\n"
        f"2. {type_instruction}\n"
        f"3. {polish_instruction}\n"
        "4. 請務必精準萃取出本道料理所有需要的『ingredients（主要食材與辛香料）』與『seasonings（調味料）』，每個項目含 name 與 amount（若原稿未寫份量，依份量合理推估克數/匙數或標示適量），以利一鍵加入採買清單。\n\n"
        "回傳 JSON 欄位格式：\n"
        "{\n"
        '  "title": "菜名",\n'
        '  "suggested_titles": ["菜名1", "菜名2", "菜名3"],\n'
        '  "subtitle": "一句話料理亮點描述",\n'
        '  "category": "分類名稱",\n'
        '  "dish_type": "dish | veg | soup",\n'
        '  "tags": ["自訂食譜", "標籤2", "標籤3"],\n'
        '  "prep_time_min": 20,\n'
        f'  "servings": "{servings}",\n'
        '  "calories_per_serving": "340 kcal",\n'
        '  "difficulty": "簡單 | 適中",\n'
        '  "ingredients": [{"name": "食材名", "amount": "份量"}],\n'
        '  "seasonings": [{"name": "調味料名", "amount": "份量"}],\n'
        '  "steps": ["步驟1", "步驟2"],\n'
        '  "fire_tips": "主廚火候與成功小撇步",\n'
        '  "polish_notes": ["優化摘要1", "優化摘要2"]\n'
        "}"
    )

    try:
        parsed = call_llm_json(
            prompt,
            system_instruction="你是專業的台灣家常料理主廚與食譜編輯，擅長從隨手筆記中判斷道地菜名、萃取精確食材清單並修飾烹飪流程。請只回傳合法 JSON Object。",
            thinking_level=Config.LLM_THINKING_LEVEL,
            timeout=35.0,
        )
        if isinstance(parsed, dict) and str(parsed.get("title") or "").strip():
            return parsed
    except Exception:
        return None
    return None


def parse_and_polish_custom_recipe(
    *,
    raw_text: str,
    user_title: str = "",
    ingredients_text: str = "",
    servings: str = "2 人份",
    dish_type_hint: str = "auto",
    polish_steps: bool = True,
    normalize_recipe_fn: Callable[[Dict[str, Any], str], Dict[str, Any]],
) -> Dict[str, Any]:
    """
    解析使用者自訂輸入的食譜內容：
    - 自動判斷菜名（含候補菜名）
    - 自動萃取食材與調味料清單（供加入採買清單）
    - 依 polish_steps 決定是否修飾優化流程
    """
    cleaned_raw = (raw_text or "").strip()
    cleaned_ings = (ingredients_text or "").strip()
    cleaned_title = (user_title or "").strip()
    servings_clean = (servings or "2 人份").strip() or "2 人份"
    hint_clean = (dish_type_hint or "auto").strip().lower()
    if hint_clean not in ("auto", "dish", "veg", "soup"):
        hint_clean = "auto"

    if not cleaned_raw and not cleaned_ings:
        return {"ok": False, "error": "請輸入食譜做法或食材內容"}

    combined_raw = cleaned_raw or f"使用以下食材製作家常料理：{cleaned_ings}"

    # 1. 優先嘗試 LLM 解析（若有設定 API Key）
    llm_result = _parse_via_llm(
        raw_text=combined_raw,
        user_title=cleaned_title,
        ingredients_text=cleaned_ings,
        servings=servings_clean,
        dish_type_hint=hint_clean,
        polish_steps=polish_steps,
    )

    if llm_result:
        if cleaned_title:
            llm_result["title"] = cleaned_title
        if hint_clean in ("dish", "veg", "soup"):
            llm_result["dish_type"] = hint_clean
        tags = llm_result.get("tags") if isinstance(llm_result.get("tags"), list) else []
        if "自訂食譜" not in tags:
            tags = ["自訂食譜"] + tags
        llm_result["tags"] = tags[:4]
        llm_result["is_custom"] = True

        normalized = normalize_recipe_fn(llm_result, servings_clean)
        normalized["is_custom"] = True
        suggested_titles = [
            str(t).strip()
            for t in (llm_result.get("suggested_titles") or [])
            if str(t).strip()
        ]
        if normalized["title"] not in suggested_titles:
            suggested_titles.insert(0, normalized["title"])
        polish_notes = [
            str(n).strip()
            for n in (llm_result.get("polish_notes") or [])
            if str(n).strip()
        ]
        level = normalize_thinking_level(Config.LLM_THINKING_LEVEL)
        return {
            "ok": True,
            "recipe": normalized,
            "auto_named": not bool(cleaned_title),
            "suggested_titles": suggested_titles[:4],
            "polished": bool(polish_steps),
            "polish_notes": polish_notes or (["已透過 AI 自動整理食譜結構並修飾烹飪流程"] if polish_steps else ["已透過 AI 協助結構化整理並保留原稿步驟"]),
            "source": f"AI 食譜整理 ({Config.LLM_MODEL} · {level})",
        }

    # 2. 本地智慧食譜解析與修飾引擎（零延遲、離線可用）
    detected_title, ingredients, seasonings, raw_steps = _extract_sections_and_items(
        combined_raw,
        cleaned_ings,
    )

    auto_title, suggested_titles = _auto_generate_titles(
        combined_raw,
        ingredients,
        seasonings,
        dish_type_hint=hint_clean,
    )

    final_title = cleaned_title or detected_title or auto_title
    auto_named = not bool(cleaned_title)

    if final_title not in suggested_titles:
        suggested_titles.insert(0, final_title)
    if detected_title and detected_title not in suggested_titles:
        suggested_titles.append(detected_title)

    dish_type = _infer_dish_type(final_title, combined_raw, ingredients, hint=hint_clean)
    category = _infer_category(dish_type, final_title, ingredients)
    steps, original_steps, polish_notes = _split_and_polish_steps(
        raw_steps,
        combined_raw,
        ingredients,
        polish_steps=polish_steps,
    )
    fire_tips = _build_fire_tip(dish_type, combined_raw, ingredients)
    prep_time = _estimate_prep_time(dish_type, steps, combined_raw)

    # 若未抽出任何食材，從標題保底提供一項，避免空白
    if not ingredients:
        ingredients = [{"name": _canonical_short_name(final_title), "amount": "1 份"}]

    ing_summary = "、".join(_canonical_short_name(i["name"]) for i in ingredients[:3])
    subtitle = (
        f"私房自訂{('暖胃湯品' if dish_type == 'soup' else '家常好菜')}，運用{ing_summary}香氣十足"
        if ing_summary
        else "私房自訂家常食譜，簡單好上手"
    )

    raw_recipe = {
        "id": f"my-{uuid.uuid4().hex[:8]}",
        "title": final_title,
        "subtitle": subtitle,
        "category": category,
        "dish_type": dish_type,
        "tags": ["自訂食譜", "私房料理", "暖胃湯品" if dish_type == "soup" else "家常下飯"],
        "prep_time_min": prep_time,
        "servings": servings_clean,
        "calories_per_serving": "210 kcal" if dish_type == "soup" else "345 kcal",
        "difficulty": "簡單" if len(steps) <= 5 else "適中",
        "ingredients": ingredients,
        "seasonings": seasonings,
        "steps": steps,
        "fire_tips": fire_tips,
        "is_custom": True,
    }
    normalized = normalize_recipe_fn(raw_recipe, servings_clean)
    normalized["is_custom"] = True

    if auto_named:
        polish_notes.insert(0, f"已自動判斷菜名為「{final_title}」（可點選下方候補或自由修改）")
    polish_notes.append(f"已萃取 {len(normalized['ingredients'])} 項食材與 {len(normalized['seasonings'])} 項調味料，可直接勾選加入採買清單")

    return {
        "ok": True,
        "recipe": normalized,
        "auto_named": auto_named,
        "suggested_titles": suggested_titles[:4],
        "polished": bool(polish_steps),
        "polish_notes": polish_notes,
        "original_steps": original_steps,
        "source": "本地智慧食譜解析與修飾引擎",
    }
