"""
三菜一湯（每日精選 & 從我的最愛組合）核心運算引擎
- 支援 Gemini 4 Hydrogen (thinkingLevel: medium/high) 智慧設計與備菜動線規劃
- 具備完整零延遲本地智慧引擎備援（自動均衡 1 主菜 + 1 配菜 + 1 時蔬 + 1 湯品、統合備料與平行開火時間軸）
"""
import copy
import re
import random
import uuid
from typing import Any, Dict, List, Optional, Tuple

from backend.core.config import Config
from backend.core.llm import call_llm_json, normalize_thinking_level


SOUP_KEYWORDS = ("湯", "羹", "鍋", "煲湯", "燉湯", "雞湯", "排骨湯", "魚湯", "蛋花湯", "味噌湯")
VEG_ONLY_KEYWORDS = ("高麗菜", "地瓜葉", "水蓮", "青江菜", "菠菜", "空心菜", "小白菜", "花椰菜", "時蔬", "清炒", "炒青菜", "蔬食")
MEAT_OR_SEAFOOD_KEYWORDS = ("豬", "牛", "雞", "鴨", "羊", "排骨", "五花", "松阪", "里肌", "肉", "蝦", "魚", "鱸魚", "鯛魚", "鮭魚", "魷魚", "蛤蜊", "大腸")
SIDE_KEYWORDS = ("豆腐", "蛋", "苦瓜", "茄子", "豆干", "麻婆", "紅燒", "金沙", "番茄滑蛋")

ROLE_ORDER = {"主菜": 0, "配菜": 1, "時蔬": 2, "湯品": 3}


def is_soup_recipe(recipe: Optional[Dict[str, Any]]) -> bool:
    if not isinstance(recipe, dict):
        return False
    if str(recipe.get("dish_type") or "").lower() == "soup":
        return True
    cat = str(recipe.get("category") or "")
    title = str(recipe.get("title") or "")
    tags = " ".join(str(t) for t in (recipe.get("tags") or []))
    if "湯" in cat or "湯品" in tags or "暖胃湯品" in tags:
        return True
    if title.endswith("湯") or title.endswith("羹") or "湯煲" in title:
        return True
    return False


def is_veg_recipe(recipe: Optional[Dict[str, Any]]) -> bool:
    if not isinstance(recipe, dict) or is_soup_recipe(recipe):
        return False
    if str(recipe.get("dish_type") or "").lower() == "veg":
        return True
    cat = str(recipe.get("category") or "")
    title = str(recipe.get("title") or "")
    if "時蔬" in cat or "蔬食" in cat:
        return True
    if any(k in title for k in VEG_ONLY_KEYWORDS) and not any(m in title for m in MEAT_OR_SEAFOOD_KEYWORDS):
        return True
    return False


def classify_dish_role(recipe: Dict[str, Any]) -> str:
    if is_soup_recipe(recipe):
        return "湯品"
    if is_veg_recipe(recipe):
        return "時蔬"
    title = str(recipe.get("title") or "")
    cat = str(recipe.get("category") or "")
    if any(k in title or k in cat for k in SIDE_KEYWORDS) and not any(k in title for k in ("雞腿", "松阪豬", "豬排", "骰子牛", "鱸魚", "沙茶牛肉", "三杯", "打拋豬")):
        return "配菜"
    return "主菜"


def make_meal_set_key(meal_set: Dict[str, Any]) -> str:
    dishes = meal_set.get("dishes") or []
    titles = sorted(str(d.get("title") or "").strip() for d in dishes if isinstance(d, dict) and d.get("title"))
    if titles:
        return " + ".join(titles)
    return str(meal_set.get("title") or "").strip()


def _clean_ingredient_base_name(raw_name: str) -> str:
    name = re.sub(r"[（(][^）)]*[）)]", "", str(raw_name or "")).strip()
    return name or str(raw_name or "").strip()


def _classify_ing_group(name: str) -> str:
    if any(k in name for k in ("蒜", "蔥", "薑", "辣椒", "九層塔", "香菜", "芹菜", "枸杞")):
        return "辛香料與提味"
    if any(k in name for k in ("豬", "牛", "雞", "肉", "排骨", "蝦", "魚", "魷魚", "蛤蜊", "貢丸", "大腸")):
        return "肉類與海鮮"
    if any(k in name for k in ("蛋", "豆腐", "豆干", "豆皮", "鹹蛋", "鹹鴨蛋")):
        return "蛋豆製品"
    if any(k in name for k in ("菜", "蘿蔔", "菇", "番茄", "洋蔥", "苦瓜", "茄子", "絲瓜", "冬瓜", "玉米", "水蓮", "酸菜", "筍", "海帶", "昆布", "鳳梨", "剝皮辣椒")):
        return "蔬菜鮮菇與乾貨"
    return "其他主食材"


def build_consolidated_ingredients(dishes: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """將四道料理的食材整合分組，列出每項食材總用量與對應使用料理，方便一次採買與備料。"""
    group_order = ["肉類與海鮮", "蛋豆製品", "蔬菜鮮菇與乾貨", "辛香料與提味", "其他主食材"]
    grouped: Dict[str, Dict[str, Dict[str, Any]]] = {g: {} for g in group_order}

    for dish in dishes:
        dish_title = str(dish.get("title") or "料理")
        for ing in dish.get("ingredients") or []:
            if not isinstance(ing, dict):
                continue
            raw_name = str(ing.get("name") or "").strip()
            amount = str(ing.get("amount") or "適量").strip()
            if not raw_name:
                continue
            base = _clean_ingredient_base_name(raw_name)
            grp = _classify_ing_group(base)
            bucket = grouped[grp]
            if base in bucket:
                if amount and amount not in bucket[base]["amounts"]:
                    bucket[base]["amounts"].append(amount)
                if dish_title not in bucket[base]["used_in"]:
                    bucket[base]["used_in"].append(dish_title)
            else:
                bucket[base] = {
                    "name": base,
                    "detail_name": raw_name,
                    "amounts": [amount] if amount else ["適量"],
                    "used_in": [dish_title],
                }

    result = []
    for grp in group_order:
        items = []
        for entry in grouped[grp].values():
            items.append({
                "name": entry["name"],
                "amount": " ＋ ".join(entry["amounts"]),
                "used_in": entry["used_in"],
            })
        if items:
            result.append({"group": grp, "items": items})
    return result


def build_local_prep_order(dishes: List[Dict[str, Any]]) -> Tuple[List[Dict[str, Any]], int, str]:
    """依據實際四道料理的特性與耗時，動態編排省時平行備菜與烹飪順序。"""
    by_role: Dict[str, List[Dict[str, Any]]] = {"主菜": [], "配菜": [], "時蔬": [], "湯品": []}
    for d in dishes:
        role = d.get("role") or classify_dish_role(d)
        by_role.setdefault(role, []).append(d)

    soup = by_role["湯品"][0] if by_role["湯品"] else (dishes[-1] if dishes else None)
    veg = by_role["時蔬"][0] if by_role["時蔬"] else None
    non_soup = [d for d in dishes if d is not soup]
    mains_and_sides = [d for d in non_soup if d is not veg]
    if not veg and len(non_soup) >= 3:
        # 選最短烹飪時間者當最後快炒菜
        veg = min(non_soup, key=lambda x: int(x.get("prep_time_min") or 15))
        mains_and_sides = [d for d in non_soup if d is not veg]

    main1 = mains_and_sides[0] if len(mains_and_sides) >= 1 else None
    side1 = mains_and_sides[1] if len(mains_and_sides) >= 2 else None
    all_titles = [d["title"] for d in dishes]

    soup_time = int((soup or {}).get("prep_time_min") or 20)
    is_slow_soup = soup_time >= 20

    steps: List[Dict[str, Any]] = []

    # Step 1: 統一清洗與切配（先素後葷，減少洗砧板次數）
    steps.append({
        "step": 1,
        "phase": "統一清洗與切配（先素後葷）",
        "time_range": "0–8 分鐘",
        "target_dishes": all_titles,
        "detail": (
            f"先統一洗淨並切好所有辛香料（蔥、薑、蒜）與蔬菜"
            + (f"（含「{veg['title']}」青菜切段瀝乾" if veg else "（切好所有配菜蔬菜")
            + (f"、「{soup['title']}」湯料切塊）" if soup else "）")
            + "，最後同一塊砧板處理生肉或海鮮，一次洗淨最省事。"
        ),
        "tip": "所有菜所需的蒜末、薑絲、蔥花一次切齊分小碟，開火後零手忙腳亂。",
    })

    # Step 2: 醃漬前置與湯鍋先啟動
    if is_slow_soup and soup:
        steps.append({
            "step": 2,
            "phase": "湯品優先下鍋慢燉 ＋ 主菜醃漬",
            "time_range": "8–13 分鐘",
            "target_dishes": [t for t in [soup["title"], main1["title"] if main1 else ""] if t],
            "detail": (
                f"先將耗時較長的「{soup['title']}」主料汆燙後入湯鍋（或交給電鍋），轉小火加蓋慢燉 {max(15, soup_time - 8)} 分鐘。"
                + (f"趁燉湯空檔，將「{main1['title']}」的肉品/主料抓醃或調好醬汁備用。" if main1 else "")
            ),
            "tip": "雙爐平行作業：後爐小火顧湯，前爐炒鍋接力出三道菜，總時間省一半！",
        })
    else:
        steps.append({
            "step": 2,
            "phase": "前置醃漬與調好醬汁",
            "time_range": "8–11 分鐘",
            "target_dishes": [d["title"] for d in mains_and_sides] or all_titles[:2],
            "detail": (
                f"先將「{'」、「'.join(d['title'] for d in mains_and_sides)}」需要的醃料與調味料在碗中預先調勻，"
                + (f"同時湯鍋裝好「{soup['title']}」所需清水備用（這道快湯留到最後 8 分鐘再煮最鮮嫩）。" if soup else "將炒鍋與盤子排在爐邊。")
            ),
            "tip": "先調好綜合醬汁，開大火快炒時才不會手忙腳亂把菜炒老。",
        })

    # Step 3: 烹調第一道菜（耐放/需煎燒或清爽先炒免洗鍋）
    if side1:
        steps.append({
            "step": 3,
            "phase": "前爐先做配菜（保留鍋香）",
            "time_range": "13–21 分鐘" if is_slow_soup else "11–19 分鐘",
            "target_dishes": [side1["title"]],
            "detail": f"前爐炒鍋先烹調「{side1['title']}」（約 {side1.get('prep_time_min', 15)} 分鐘），起鍋盛盤覆蓋保溫。",
            "tip": "若此道偏清爽，起鍋後用紙巾擦拭炒鍋即可直接續炒下一道，少洗一次鍋！",
        })

    # Step 4: 烹調核心主菜
    if main1:
        t_start = 21 if (is_slow_soup and side1) else 16
        t_end = t_start + min(12, max(6, int(main1.get("prep_time_min") or 15) - 4))
        steps.append({
            "step": len(steps) + 1,
            "phase": "主菜大火烹調與收汁",
            "time_range": f"{t_start}–{t_end} 分鐘",
            "target_dishes": [main1["title"]],
            "detail": f"接著製作香氣最足的主菜「{main1['title']}」，依食譜火候煎香收汁盛盤。",
            "tip": "重口味醬燒或勾芡類主菜排在偏後段，能避免前面每道菜都要大力刷鍋。",
        })
    else:
        t_end = 22

    # Step 5: 最後快炒時蔬 + 快湯收尾，熱騰騰同時上桌
    final_targets = [t for t in [veg["title"] if veg else "", soup["title"] if soup else ""] if t]
    final_end = t_end + 6
    if is_slow_soup and soup and veg:
        final_detail = (
            f"洗淨炒鍋轉大火快炒「{veg['title']}」（3~4 分鐘迅速起鍋保翠綠），"
            f"同時為後爐燉好的「{soup['title']}」下鹽、胡椒粉與香菜/蔥花做最後調味，四道熱騰騰一次上桌！"
        )
    elif soup and veg:
        final_detail = (
            f"後爐點火煮滾快湯「{soup['title']}」（約 6~8 分鐘），同時前爐大火快炒「{veg['title']}」3 分鐘起鍋，"
            "青菜翠綠不出水、熱湯滾燙剛好一起開飯！"
        )
    elif soup:
        final_detail = f"完成「{soup['title']}」最後調味與撒上蔥花提香，四道熱騰騰同步上桌開飯！"
    else:
        final_detail = "最後大火收尾上菜，熱騰騰一次端上餐桌！"

    steps.append({
        "step": len(steps) + 1,
        "phase": "爽口時蔬快炒 ＋ 湯品調味同步上桌",
        "time_range": f"{t_end}–{final_end} 分鐘",
        "target_dishes": final_targets or all_titles,
        "detail": final_detail,
        "tip": "青菜永遠排最後 3 分鐘大火快炒，才不會久放變黃出水！",
    })

    total_time = max(25, min(50, final_end))
    coord_tips = (
        f"省時免洗鍋秘訣：採「先素後葷」切菜順序，並善用雙爐（或電鍋）同步燉湯與炒菜；"
        + (f"「{veg['title']}」留在最後 3 分鐘大火快炒，確保端上桌時四道料理都維持最佳溫度與色澤！" if veg else "主菜與湯品交錯收尾，確保端上桌時熱騰騰最美味！")
    )
    return steps, total_time, coord_tips


def normalize_meal_set(
    raw: Dict[str, Any],
    normalize_recipe_fn,
    *,
    servings: str = "2-3 人份",
    source_mode: str = "daily",
    source_label: str = "",
) -> Dict[str, Any]:
    """確保三菜一湯物件具備一致且完整的欄位結構。"""
    raw = raw if isinstance(raw, dict) else {}
    raw_dishes = raw.get("dishes") or []
    dishes: List[Dict[str, Any]] = []

    assigned_roles = []
    for idx, d in enumerate(raw_dishes[:4]):
        if not isinstance(d, dict):
            continue
        norm_d = normalize_recipe_fn(d, fallback_servings=servings)
        role = str(d.get("role") or "").strip()
        if role not in ("主菜", "配菜", "時蔬", "湯品"):
            role = classify_dish_role(norm_d)
        norm_d["role"] = role
        norm_d["from_favorite"] = bool(d.get("from_favorite", False))
        if role == "湯品":
            norm_d["dish_type"] = "soup"
        elif role == "時蔬":
            norm_d["dish_type"] = "veg"
        dishes.append(norm_d)
        assigned_roles.append(role)

    # 確保角色標籤乾淨（若有重複主菜則依序調整為 主菜 / 配菜 / 時蔬 / 湯品）
    non_soup_dishes = [d for d in dishes if d.get("role") != "湯品"]
    soup_dishes = [d for d in dishes if d.get("role") == "湯品"]
    if soup_dishes:
        soup_dishes[0]["role"] = "湯品"
    if len(non_soup_dishes) == 3:
        # 保留既有時蔬角色，其餘標為主菜與配菜
        veg_candidates = [d for d in non_soup_dishes if d.get("role") == "時蔬" or is_veg_recipe(d)]
        if veg_candidates:
            veg_d = veg_candidates[0]
            veg_d["role"] = "時蔬"
            others = [d for d in non_soup_dishes if d is not veg_d]
            others[0]["role"] = "主菜"
            others[1]["role"] = "配菜"
        else:
            non_soup_dishes[0]["role"] = "主菜"
            non_soup_dishes[1]["role"] = "配菜"
            non_soup_dishes[2]["role"] = "時蔬"

    dishes.sort(key=lambda x: ROLE_ORDER.get(x.get("role", "配菜"), 1))

    consolidated = raw.get("consolidated_ingredients")
    if not isinstance(consolidated, list) or not consolidated:
        consolidated = build_consolidated_ingredients(dishes)

    prep_order = raw.get("prep_order")
    local_steps, local_total_min, local_coord = build_local_prep_order(dishes)
    if not isinstance(prep_order, list) or len(prep_order) < 2:
        prep_order = local_steps
    else:
        cleaned_steps = []
        for idx, s in enumerate(prep_order):
            if isinstance(s, dict):
                cleaned_steps.append({
                    "step": int(s.get("step") or (idx + 1)),
                    "phase": str(s.get("phase") or f"步驟 {idx + 1}").strip(),
                    "time_range": str(s.get("time_range") or "").strip(),
                    "target_dishes": [str(x).strip() for x in (s.get("target_dishes") or []) if str(x).strip()],
                    "detail": str(s.get("detail") or "").strip(),
                    "tip": str(s.get("tip") or "").strip(),
                })
        prep_order = cleaned_steps or local_steps

    try:
        total_time = int(raw.get("total_time_min") or local_total_min)
    except Exception:
        total_time = local_total_min

    dish_titles = [d["title"] for d in dishes]
    default_title = (
        f"家常三菜一湯：{dish_titles[0][:10]} × {dish_titles[-1][:10]}"
        if len(dish_titles) >= 2
        else "家常暖心三菜一湯"
    )
    title = str(raw.get("title") or default_title).strip()
    subtitle = str(raw.get("subtitle") or "營養均衡的一桌四味：主菜下飯、配菜互補、爽口時蔬與暖胃熱湯").strip()

    normalized = {
        "id": str(raw.get("id") or f"ms-{uuid.uuid4().hex[:8]}"),
        "title": title,
        "subtitle": subtitle,
        "theme": str(raw.get("theme") or ("最愛客製套餐" if source_mode == "from_favorites" else "每日家常精選")).strip(),
        "servings": str(raw.get("servings") or servings).strip(),
        "total_time_min": max(15, min(120, total_time)),
        "difficulty": str(raw.get("difficulty") or "簡單").strip(),
        "total_calories_per_serving": str(raw.get("total_calories_per_serving") or "560 kcal").strip(),
        "source_mode": source_mode,
        "source": str(raw.get("source") or source_label or "").strip(),
        "favorite_dishes_used": [d["title"] for d in dishes if d.get("from_favorite")],
        "dishes": dishes,
        "consolidated_ingredients": consolidated,
        "prep_order": prep_order,
        "chef_coordination_tips": str(raw.get("chef_coordination_tips") or local_coord).strip(),
    }
    normalized["set_key"] = str(raw.get("set_key") or make_meal_set_key(normalized)).strip()
    return normalized


def generate_daily_meal_set_via_llm(
    servings: str = "2-3 人份",
    exclude_titles: Optional[set] = None,
    normalize_recipe_fn=None,
) -> Optional[Dict[str, Any]]:
    """使用 Gemini 4 Hydrogen (thinkingLevel=medium/high) 設計每日三菜一湯整體食譜與平行備菜動線。"""
    exclude_str = "、".join(list(exclude_titles)[:12]) if exclude_titles else "無"
    level = normalize_thinking_level(Config.LLM_THINKING_LEVEL)
    prompt = (
        f"請為台灣家庭設計一套「每日三菜一湯」晚餐家常套餐（份量：{servings}）。\n"
        "必須符合以下原則：\n"
        "1. 包含剛好 4 道料理，角色依序為：role='主菜'（肉或海鮮，下飯主角）、role='配菜'（蛋/豆腐/副菜，口感與主菜互補）、role='時蔬'（爽口快炒青菜，解膩翠綠）、role='湯品'（暖胃家常湯）。\n"
        "2. 四道菜的風味（醬燒/清炒/酸甜/清湯）、烹調方式（煎/炒/蒸/燉）與主要食材盡量不重複，營養均衡且全聯或傳統市場容易買齊。\n"
        f"3. 請盡量避免與近期重複（避開：{exclude_str}）。\n"
        "4. 請規劃極具實用性的「平行備菜與烹飪動線順序 (prep_order)」，考量「先素後葷切菜」「慢燉湯品先開火」「少洗鍋順序」「青菜最後 3 分鐘快炒」，讓四道菜熱騰騰同步上桌。\n"
        "請只回傳純 JSON Object（不要 markdown 說明），格式如下：\n"
        "{\n"
        '  "title": "精練有溫度的套餐標題（12-18字）",\n'
        '  "subtitle": "一句話介紹這桌三菜一湯的風味平衡亮點",\n'
        '  "theme": "例如：下飯台味 / 清爽低脂 / 客家家常",\n'
        f'  "servings": "{servings}",\n'
        '  "total_time_min": 35,\n'
        '  "difficulty": "簡單",\n'
        '  "total_calories_per_serving": "580 kcal",\n'
        '  "dishes": [\n'
        "    {\n"
        '      "id": "ms-d1", "role": "主菜|配菜|時蔬|湯品", "dish_type": "main|side|veg|soup",\n'
        '      "title": "菜名", "subtitle": "簡短賣點", "category": "分類", "tags": ["標籤1", "標籤2"],\n'
        f'      "prep_time_min": 15, "servings": "{servings}", "calories_per_serving": "320 kcal", "difficulty": "簡單",\n'
        '      "ingredients": [{"name": "食材含處理方式", "amount": "精確克數/顆數"}],\n'
        '      "seasonings": [{"name": "調味料", "amount": "精確匙數/ml"}],\n'
        '      "steps": ["步驟1", "步驟2", "步驟3", "步驟4"],\n'
        '      "fire_tips": "火候小撇步"\n'
        "    }\n"
        "  ],\n"
        '  "prep_order": [\n'
        '    {"step": 1, "phase": "階段標題", "time_range": "0–8 分鐘", "target_dishes": ["菜名1"], "detail": "具體操作細節", "tip": "省時或免洗鍋技巧"}\n'
        "  ],\n"
        '  "chef_coordination_tips": "整桌三菜一湯的雙爐/洗鍋與出菜節奏總建議"\n'
        "}"
    )

    parsed = call_llm_json(
        prompt,
        system_instruction="你是專業台灣家常料理主廚與廚房動線規劃師，只回傳合法 JSON Object。",
        thinking_level=level,
        timeout=45.0,
    )
    if not isinstance(parsed, dict):
        return None
    dishes = parsed.get("dishes")
    if not isinstance(dishes, list) or len(dishes) < 4:
        return None
    source_label = f"AI 每日三菜一湯 ({Config.LLM_MODEL} · {level})"
    return normalize_meal_set(
        parsed,
        normalize_recipe_fn,
        servings=servings,
        source_mode="daily",
        source_label=source_label,
    )


def build_from_favorites_via_llm(
    selected_favorites: List[Dict[str, Any]],
    servings: str = "2-3 人份",
    auto_fill: bool = True,
    normalize_recipe_fn=None,
) -> Optional[Dict[str, Any]]:
    """
    依據使用者從「我的最愛」挑選的料理，由 AI 補齊缺項（如缺青菜或湯品）並規劃整桌三菜一湯食譜與平行備菜動線。
    已選的最愛食譜內容會完整保留，不會被改寫流失！
    """
    fav_dishes = [copy.deepcopy(r) for r in selected_favorites if not is_soup_recipe(r)][:3]
    fav_soups = [copy.deepcopy(r) for r in selected_favorites if is_soup_recipe(r)][:1]
    need_dishes = max(0, 3 - len(fav_dishes))
    need_soups = max(0, 1 - len(fav_soups))

    kept_summary = []
    for r in fav_dishes:
        ings = "、".join(_clean_ingredient_base_name(i.get("name", "")) for i in (r.get("ingredients") or [])[:5])
        kept_summary.append(f"【最愛菜】{r['title']}（約 {r.get('prep_time_min', 15)} 分；主食材：{ings}）")
    for s in fav_soups:
        ings = "、".join(_clean_ingredient_base_name(i.get("name", "")) for i in (s.get("ingredients") or [])[:5])
        kept_summary.append(f"【最愛湯】{s['title']}（約 {s.get('prep_time_min', 20)} 分；主食材：{ings}）")

    level = normalize_thinking_level(Config.LLM_THINKING_LEVEL)
    fill_clause = ""
    if auto_fill and (need_dishes > 0 or need_soups > 0):
        parts = []
        if need_dishes > 0:
            parts.append(f"{need_dishes} 道互補家常菜（若尚未有爽口青菜，務必包含 1 道清炒時蔬平衡油膩）")
        if need_soups > 0:
            parts.append("1 道與上述菜色風味契合的台灣家常暖胃湯品")
        fill_clause = f"使用者已挑選的最愛尚缺：{' 與 '.join(parts)}。請在 complement_dishes 陣列中完整產出這些補齊料理的食譜（含精確克數 ingredients、seasonings、steps、fire_tips、role）。\n"
    else:
        fill_clause = "使用者已選齊全部料理，complement_dishes 請回傳空陣列 []。\n"

    prompt = (
        f"使用者想用以下「我的最愛」食譜組合成一桌「三菜一湯」（份量：{servings}）：\n"
        + "\n".join(kept_summary)
        + "\n\n"
        + fill_clause
        + "請規劃整桌四道料理的：\n"
        "1. 套餐標題 title、副標 subtitle、主題 theme、預估平行總時間 total_time_min、預估熱量 total_calories_per_serving。\n"
        "2. 針對這四道實際料理的「平行備菜與烹飪順序 prep_order」（4-6 步，明確指出哪幾道菜先切、先燉、先炒、最後起鍋）。\n"
        "3. chef_coordination_tips（針對這幾道菜的免洗鍋順序與雙爐節奏建議）。\n"
        "請只回傳純 JSON Object：\n"
        "{\n"
        '  "title": "套餐標題", "subtitle": "風味搭配說明", "theme": "最愛特調三菜一湯",\n'
        '  "total_time_min": 35, "difficulty": "簡單", "total_calories_per_serving": "580 kcal",\n'
        '  "complement_dishes": [ /* 僅放需補齊的料理完整食譜物件，含 role("主菜"|"配菜"|"時蔬"|"湯品")、dish_type、title、subtitle、category、tags、prep_time_min、servings、calories_per_serving、difficulty、ingredients、seasonings、steps、fire_tips */ ],\n'
        '  "prep_order": [{"step": 1, "phase": "...", "time_range": "0–8 分鐘", "target_dishes": ["..."], "detail": "...", "tip": "..."}],\n'
        '  "chef_coordination_tips": "..."\n'
        "}"
    )

    parsed = call_llm_json(
        prompt,
        system_instruction="你是專業台灣家常料理主廚與廚房動線規劃師，只回傳合法 JSON Object。",
        thinking_level=level,
        timeout=45.0,
    )
    if not isinstance(parsed, dict):
        return None

    combined: List[Dict[str, Any]] = []
    for d in fav_dishes:
        d["from_favorite"] = True
        d["role"] = classify_dish_role(d)
        combined.append(d)
    for s in fav_soups:
        s["from_favorite"] = True
        s["role"] = "湯品"
        s["dish_type"] = "soup"
        combined.append(s)

    complements = parsed.get("complement_dishes") or []
    if auto_fill and isinstance(complements, list):
        existing_titles = {x["title"] for x in combined}
        added_dishes = 0
        added_soups = 0
        for comp in complements:
            if not isinstance(comp, dict) or not comp.get("title"):
                continue
            if comp["title"] in existing_titles:
                continue
            comp_is_soup = is_soup_recipe(comp) or str(comp.get("role") or "") == "湯品"
            if comp_is_soup and added_soups < need_soups:
                comp["from_favorite"] = False
                comp["role"] = "湯品"
                comp["dish_type"] = "soup"
                combined.append(comp)
                existing_titles.add(comp["title"])
                added_soups += 1
            elif not comp_is_soup and added_dishes < need_dishes:
                comp["from_favorite"] = False
                combined.append(comp)
                existing_titles.add(comp["title"])
                added_dishes += 1

    # 若 AI 補齊數量不足，交由呼叫端本地補齊
    if auto_fill and (len([d for d in combined if is_soup_recipe(d)]) < 1 or len([d for d in combined if not is_soup_recipe(d)]) < 3):
        return None

    parsed["dishes"] = combined
    source_label = f"我的最愛 AI 三菜一湯組合 ({Config.LLM_MODEL} · {level})"
    return normalize_meal_set(
        parsed,
        normalize_recipe_fn,
        servings=servings,
        source_mode="from_favorites",
        source_label=source_label,
    )


def generate_meal_set_local(
    *,
    main_bank: List[Dict[str, Any]],
    veg_bank: List[Dict[str, Any]],
    soup_bank: List[Dict[str, Any]],
    normalize_recipe_fn,
    servings: str = "2-3 人份",
    source_mode: str = "daily",
    selected_favorites: Optional[List[Dict[str, Any]]] = None,
    exclude_titles: Optional[set] = None,
    auto_fill: bool = True,
) -> Dict[str, Any]:
    """本地智慧三菜一湯引擎：自動平衡主菜/配菜/時蔬/湯品，並生成統合備料與平行開火時間軸。"""
    exclude_titles = exclude_titles or set()
    chosen_dishes: List[Dict[str, Any]] = []
    chosen_soup: Optional[Dict[str, Any]] = None
    used_titles = set()

    if selected_favorites:
        for fav in selected_favorites:
            cloned = copy.deepcopy(fav)
            cloned["from_favorite"] = True
            cloned["servings"] = servings
            if is_soup_recipe(cloned):
                if chosen_soup is None:
                    cloned["role"] = "湯品"
                    cloned["dish_type"] = "soup"
                    chosen_soup = cloned
                    used_titles.add(cloned["title"])
            else:
                if len(chosen_dishes) < 3:
                    cloned["role"] = classify_dish_role(cloned)
                    chosen_dishes.append(cloned)
                    used_titles.add(cloned["title"])

    def _pick_one(pool: List[Dict[str, Any]], prefer_not_excluded: bool = True) -> Optional[Dict[str, Any]]:
        avail = [r for r in pool if r["title"] not in used_titles]
        if prefer_not_excluded:
            fresh = [r for r in avail if r["title"] not in exclude_titles]
            if fresh:
                avail = fresh
        if not avail:
            avail = list(pool)
        if not avail:
            return None
        pick = copy.deepcopy(random.choice(avail))
        pick["from_favorite"] = False
        pick["servings"] = servings
        used_titles.add(pick["title"])
        return pick

    if auto_fill or not selected_favorites:
        # 補齊時蔬（如果目前沒有時蔬且菜數 < 3）
        has_veg = any(is_veg_recipe(d) for d in chosen_dishes)
        if not has_veg and len(chosen_dishes) < 3:
            veg_pick = _pick_one(veg_bank)
            if veg_pick:
                veg_pick["role"] = "時蔬"
                veg_pick["dish_type"] = "veg"
                chosen_dishes.append(veg_pick)

        # 補齊主菜 / 配菜
        side_pool = [r for r in main_bank if classify_dish_role(r) == "配菜"]
        main_pool = [r for r in main_bank if classify_dish_role(r) == "主菜"]
        while len(chosen_dishes) < 3:
            has_main = any(classify_dish_role(d) == "主菜" for d in chosen_dishes)
            target_pool = main_pool if not has_main else (side_pool or main_bank)
            pick = _pick_one(target_pool)
            if not pick:
                break
            pick["role"] = "主菜" if not has_main else "配菜"
            chosen_dishes.append(pick)

        # 補齊湯品
        if chosen_soup is None:
            soup_pick = _pick_one(soup_bank)
            if soup_pick:
                soup_pick["role"] = "湯品"
                soup_pick["dish_type"] = "soup"
                chosen_soup = soup_pick

    all_four = list(chosen_dishes)
    if chosen_soup:
        all_four.append(chosen_soup)
    all_four.sort(key=lambda x: ROLE_ORDER.get(x.get("role", "配菜"), 1))

    prep_order, total_min, coord_tips = build_local_prep_order(all_four)
    fav_count = sum(1 for d in all_four if d.get("from_favorite"))

    if source_mode == "from_favorites":
        title = (
            f"最愛精選三菜一湯：{all_four[0]['title'][:8]} × {all_four[-1]['title'][:8]}"
            if len(all_four) >= 2
            else "我的最愛三菜一湯"
        )
        subtitle = (
            f"以您收藏的 {fav_count} 道最愛為核心"
            + (f"，智慧補齊 {len(all_four) - fav_count} 道平衡菜色與熱湯" if fav_count < len(all_four) else "，完美規劃整桌平行備菜與開火順序")
        )
        theme = "我的最愛客製"
        source = "智慧三菜一湯引擎（從我的最愛組合）"
    else:
        main_name = all_four[0]["title"][:9] if all_four else "家常主菜"
        soup_name = (chosen_soup["title"][:9] if chosen_soup else "暖胃熱湯")
        title = f"今日暖心三菜一湯：{main_name} × {soup_name}"
        subtitle = "嚴選 1 主菜 + 1 配菜 + 1 爽口時蔬 + 1 暖胃熱湯，兼顧營養與廚房省時動線"
        theme = "每日均衡家常"
        source = "智慧家常三菜一湯引擎"

    raw_set = {
        "title": title,
        "subtitle": subtitle,
        "theme": theme,
        "servings": servings,
        "total_time_min": total_min,
        "difficulty": "簡單",
        "total_calories_per_serving": "560 kcal",
        "dishes": all_four,
        "prep_order": prep_order,
        "chef_coordination_tips": coord_tips,
        "source": source,
    }
    return normalize_meal_set(
        raw_set,
        normalize_recipe_fn,
        servings=servings,
        source_mode=source_mode,
        source_label=source,
    )
