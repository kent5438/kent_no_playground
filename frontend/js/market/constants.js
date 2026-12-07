/**
 * 今日買菜行情與比價 - 設定常數、市場列表、台灣俗名對照表、當季盛產表與辛香料排除清單
 * constants.js
 */

/**
 * 雙模式資料源設定：
 * - 預設為 null：直接呼叫農業部開放資料平臺 API
 * - 若未來部署自家後端定時產生的靜態 JSON 網址（例如 "https://cdn.example.com/market/latest.json"），
 *   請填入此變數，apiService.js 將優先讀取該靜態 JSON 以避開清晨 7:00~8:30 政府伺服器尖峰負載。
 */
export const CUSTOM_JSON_URL = null;

/** 農業部開放資料平臺「農產品交易行情」API Endpoint */
export const MOA_API_ENDPOINT = "https://data.moa.gov.tw/api/v1/AgriProductsTransType/";

/** 本機後端備援代理（僅於瀏覽器直連農業部遭遇 CORS 或網路異常時自動備援） */
export const LOCAL_MOA_PROXY_ENDPOINT = "/api/modules/market/moa-proxy";

/** 抓取區間天數（今日往前推 10 天，確保涵蓋至少 7 個有效交易日與休市遞補） */
export const FETCH_LOOKBACK_DAYS = 10;

/** 休市擴大回溯上限天數（遇連續假期如春節休市時自動再往前補抓） */
export const EXTENDED_LOOKBACK_DAYS = 16;

/** 基準均價計算交易日數 */
export const BASELINE_TRADING_DAYS = 7;

/** 公斤轉台斤係數 (1 台斤 = 0.6 公斤) */
export const KG_TO_CATTY_FACTOR = 0.6;

/** 傳統市場合理零售價倍數區間 [下限, 上限] */
export const RETAIL_MULTIPLIER_MIN = 1.5;
export const RETAIL_MULTIPLIER_MAX = 2.0;

/** 貴／便宜燈號閾值（百分比） */
export const PRICE_STATUS_THRESHOLDS = {
  CHEAP_DROP_PERCENT: -10,      // <= -10% 視為便宜
  EXPENSIVE_RISE_PERCENT: 15,   // >= +15% 視為偏貴
};

/** localStorage Key 定義 */
export const STORAGE_KEYS = {
  SELECTED_MARKET: "market_price_selected_market_v1",
  CACHE_PREFIX: "market_price_cache_v2_",
  SHOPPING_LIST: "market_price_shopping_list_v1",
  CART_EXPANDED: "market_price_cart_expanded_v1",
};

/** 批發早市拍賣基準與降級提示文案常數（符合農業部 ID: 037 拍賣規格） */
export const AUCTION_PRICE_BASIS_LABEL = "資料基準：批發市場早市拍賣價";
export const VARIETY_FALLBACK_NOTICE =
  "目前無該單一品種獨立拍賣數據，以上為該水果大類批發參考價（可參考上價作為頂級品種指標）";

/**
 * 農業部農產品交易行情 API（ID: 037）獨立品種代碼對照表
 * 針對具備獨立「作物代號 (CropCode)」或「作物名稱 (CropName)」之熱門品種精準比對；
 * 若該市場當日查無該單一品種成交，則自動依 fallbackCropNames / fallbackMainName 降級顯示水果大類參考價。
 */
export const VARIETY_CODE_REGISTRY = [
  {
    id: "pineapple_jinzuan",
    keywords: ["金鑽鳳梨", "鳳梨-金鑽", "金鑽", "台農17號", "台農17號鳳梨", "b2"],
    cropCodes: ["B2"],
    cropNamePatterns: ["鳳梨-金鑽", "金鑽"],
    mainName: "鳳梨",
    displayName: "鳳梨-金鑽（金鑽鳳梨）",
    fallbackCropNames: ["鳳梨-其他", "鳳梨-進口", "鳳梨"],
    fallbackMainName: "鳳梨",
    isFruit: true,
  },
  {
    id: "pineapple_milk",
    keywords: ["牛奶鳳梨", "鳳梨-牛奶", "台農20號", "b6"],
    cropCodes: ["B6"],
    cropNamePatterns: ["鳳梨-牛奶", "牛奶鳳梨"],
    mainName: "鳳梨",
    displayName: "鳳梨-牛奶（牛奶鳳梨）",
    fallbackCropNames: ["鳳梨-其他", "鳳梨-進口", "鳳梨"],
    fallbackMainName: "鳳梨",
    isFruit: true,
  },
  {
    id: "pineapple_honey",
    keywords: ["甜蜜蜜鳳梨", "鳳梨-甜蜜蜜", "台農16號", "b5"],
    cropCodes: ["B5"],
    cropNamePatterns: ["鳳梨-甜蜜蜜", "甜蜜蜜"],
    mainName: "鳳梨",
    displayName: "鳳梨-甜蜜蜜",
    fallbackCropNames: ["鳳梨-其他", "鳳梨-進口", "鳳梨"],
    fallbackMainName: "鳳梨",
    isFruit: true,
  },
  {
    id: "melon_kamila",
    keywords: ["哈密瓜-卡蜜拉", "卡蜜拉", "卡蜜拉哈密瓜", "嘉義極光", "極光哈密瓜", "洋香瓜-卡蜜拉"],
    cropCodes: ["W1", "W5"],
    cropNamePatterns: ["洋香瓜-卡蜜拉", "哈密瓜-卡蜜拉", "卡蜜拉"],
    mainName: "洋香瓜",
    displayName: "哈密瓜-卡蜜拉",
    fallbackCropNames: ["洋香瓜-網狀紅肉", "洋香瓜-其他", "洋香瓜"],
    fallbackMainName: "洋香瓜",
    isFruit: true,
  },
  {
    id: "mango_irwin",
    keywords: ["愛文芒果", "芒果-愛文", "愛文", "r1"],
    cropCodes: ["R1"],
    cropNamePatterns: ["芒果-愛文", "愛文"],
    mainName: "芒果",
    displayName: "芒果-愛文（愛文芒果）",
    fallbackCropNames: ["芒果-其他", "芒果-改良種", "芒果"],
    fallbackMainName: "芒果",
    isFruit: true,
  },
  {
    id: "mango_jinhuang",
    keywords: ["金煌芒果", "芒果-金煌", "金煌", "r2"],
    cropCodes: ["R2"],
    cropNamePatterns: ["芒果-金煌", "金煌"],
    mainName: "芒果",
    displayName: "芒果-金煌（金煌芒果）",
    fallbackCropNames: ["芒果-其他", "芒果-改良種", "芒果"],
    fallbackMainName: "芒果",
    isFruit: true,
  },
  {
    id: "mango_yuwen",
    keywords: ["玉文芒果", "芒果-玉文", "玉文", "r5"],
    cropCodes: ["R5"],
    cropNamePatterns: ["芒果-玉文", "玉文"],
    mainName: "芒果",
    displayName: "芒果-玉文（玉文芒果）",
    fallbackCropNames: ["芒果-其他", "芒果-改良種", "芒果"],
    fallbackMainName: "芒果",
    isFruit: true,
  },
  {
    id: "waxapple_blackpearl",
    keywords: ["黑珍珠蓮霧", "蓮霧-黑珍珠", "黑珍珠", "q1"],
    cropCodes: ["Q1"],
    cropNamePatterns: ["蓮霧-黑珍珠", "黑珍珠"],
    mainName: "蓮霧",
    displayName: "蓮霧-黑珍珠",
    fallbackCropNames: ["蓮霧-其他", "蓮霧"],
    fallbackMainName: "蓮霧",
    isFruit: true,
  },
  {
    id: "guava_pearl",
    keywords: ["珍珠芭樂", "番石榴-珍珠芭", "珍珠芭", "p1"],
    cropCodes: ["P1"],
    cropNamePatterns: ["番石榴-珍珠芭", "珍珠芭"],
    mainName: "番石榴",
    displayName: "番石榴-珍珠芭（珍珠芭樂）",
    fallbackCropNames: ["番石榴-其他", "番石榴"],
    fallbackMainName: "番石榴",
    isFruit: true,
  },
  {
    id: "guava_emperor",
    keywords: ["帝王芭樂", "番石榴-帝王芭", "帝王芭", "p3"],
    cropCodes: ["P3"],
    cropNamePatterns: ["番石榴-帝王芭", "帝王芭"],
    mainName: "番石榴",
    displayName: "番石榴-帝王芭（帝王芭樂）",
    fallbackCropNames: ["番石榴-其他", "番石榴"],
    fallbackMainName: "番石榴",
    isFruit: true,
  },
  {
    id: "grape_kyoho",
    keywords: ["巨峰葡萄", "葡萄-巨峰", "巨峰", "s1"],
    cropCodes: ["S1"],
    cropNamePatterns: ["葡萄-巨峰", "巨峰"],
    mainName: "葡萄",
    displayName: "葡萄-巨峰",
    fallbackCropNames: ["葡萄-進口", "葡萄-其他", "葡萄"],
    fallbackMainName: "葡萄",
    isFruit: true,
  },
  {
    id: "custardapple_pineapple",
    keywords: ["鳳梨釋迦", "釋迦-鳳梨釋迦", "番荔枝-鳳梨", "m2"],
    cropCodes: ["M2"],
    cropNamePatterns: ["釋迦-鳳梨", "番荔枝-鳳梨", "鳳梨釋迦"],
    mainName: "釋迦",
    displayName: "釋迦-鳳梨釋迦",
    fallbackCropNames: ["釋迦-其他", "釋迦", "番荔枝"],
    fallbackMainName: "釋迦",
    isFruit: true,
  },
  {
    id: "apple_fuji",
    keywords: ["富士蘋果", "蘋果-富士", "x69"],
    cropCodes: ["X69"],
    cropNamePatterns: ["蘋果-富士", "富士"],
    mainName: "蘋果",
    displayName: "蘋果-富士",
    fallbackCropNames: ["蘋果-進口", "蘋果-其他", "蘋果"],
    fallbackMainName: "蘋果",
    isFruit: true,
  },
];

/**
 * 水果大類降級對照規則：
 * 當使用者搜尋新興品種（如：青森蘋果、晴王麝香葡萄、淡雪白草莓、芒果鳳梨、夕張哈密瓜）
 * 或輸入「新品種水果 / 進口水果」等無獨立代碼品項時，自動降級抓該水果大類的通用資料（如「鳳梨-其他」、「蘋果-進口」）。
 */
export const FRUIT_CATEGORY_FALLBACK_RULES = [
  {
    categoryLabel: "鳳梨大類",
    triggers: ["鳳梨", "芒果鳳梨", "甘蔗鳳梨", "蘋果鳳梨", "釋迦鳳梨", "金桂花鳳梨", "西瓜鳳梨", "冬蜜鳳梨"],
    preferredGenericNames: ["鳳梨-其他", "鳳梨-進口"],
    mainNames: ["鳳梨"],
  },
  {
    categoryLabel: "蘋果大類",
    triggers: ["蘋果", "青森", "土岐", "秋映", "蜜蘋果", "青龍", "王林", "世界一", "華盛頓", "紐西蘭蘋果", "紅顏蘋果"],
    preferredGenericNames: ["蘋果-進口", "蘋果-其他"],
    mainNames: ["蘋果"],
  },
  {
    categoryLabel: "洋香瓜／哈密瓜大類",
    triggers: ["哈密瓜", "洋香瓜", "卡蜜拉", "阿露斯", "夕張", "靜岡", "極光", "網紋瓜", "蜜世界"],
    preferredGenericNames: ["洋香瓜-其他", "洋香瓜-網狀紅肉", "洋香瓜-進口"],
    mainNames: ["洋香瓜", "甜瓜"],
  },
  {
    categoryLabel: "芒果大類",
    triggers: ["芒果", "蜜雪", "夏雪", "烏香", "西施", "水蜜桃芒果", "紅龍芒果", "杉林一號"],
    preferredGenericNames: ["芒果-其他", "芒果-改良種"],
    mainNames: ["芒果"],
  },
  {
    categoryLabel: "葡萄大類",
    triggers: ["葡萄", "麝香", "晴王", "貓眼", "無籽葡萄", "秋脆", "綠葡萄", "黑葡萄"],
    preferredGenericNames: ["葡萄-進口", "葡萄-其他"],
    mainNames: ["葡萄"],
  },
  {
    categoryLabel: "草莓大類",
    triggers: ["草莓", "白草莓", "淡雪", "甘王", "豐香", "香水草莓", "美姬草莓", "熊本草莓"],
    preferredGenericNames: ["草莓-其他", "草莓-進口"],
    mainNames: ["草莓"],
  },
  {
    categoryLabel: "水梨大類",
    triggers: ["梨", "甘露梨", "雪梨", "寶島甘露", "豐水梨", "新興梨", "水梨", "西洋梨"],
    preferredGenericNames: ["梨-其他", "梨-進口"],
    mainNames: ["梨"],
  },
  {
    categoryLabel: "蓮霧大類",
    triggers: ["蓮霧", "黑金剛", "黑糖芭比", "巴掌蓮霧", "子彈蓮霧", "白蓮霧"],
    preferredGenericNames: ["蓮霧-其他"],
    mainNames: ["蓮霧"],
  },
  {
    categoryLabel: "芭樂大類",
    triggers: ["芭樂", "番石榴", "紅心芭樂", "彩虹芭樂", "脆芭樂", "香水芭樂"],
    preferredGenericNames: ["番石榴-其他"],
    mainNames: ["番石榴"],
  },
  {
    categoryLabel: "柑橘大類",
    triggers: ["橘子", "柑", "茂谷", "砂糖橘", "不知火", "凸頂柑", "佛利蒙", "美人柑", "蜜柑", "柳丁", "柳橙", "臍橙"],
    preferredGenericNames: ["椪柑-其他", "柳橙-其他", "桶柑-其他"],
    mainNames: ["椪柑", "桶柑", "茂谷柑", "柳橙"],
  },
  {
    categoryLabel: "奇異果／進口水果大類",
    triggers: ["奇異果", "黃金奇異果", "寶石紅奇異果", "櫻桃", "藍莓", "水蜜桃", "進口桃"],
    preferredGenericNames: ["奇異果-進口", "蘋果-進口", "葡萄-進口"],
    mainNames: ["奇異果", "櫻桃", "桃", "蘋果"],
  },
  {
    categoryLabel: "通用水果大類",
    triggers: ["新品種水果", "新品種", "新興品種", "進口水果", "進口細分", "頂級水果", "特殊水果", "水果"],
    preferredGenericNames: ["鳳梨-其他", "蘋果-進口", "番石榴-其他", "蓮霧-其他"],
    mainNames: ["鳳梨", "蘋果", "番石榴", "蓮霧", "洋香瓜", "椪柑"],
  },
];

/**
 * 預設批發市場下拉選單
 * - value：UI 顯示與儲存之市場名稱（符合規格）
 * - apiCandidates：查詢農業部 API 時依序嘗試的 MarketName（若簡稱無資料自動補試含市/區官方全稱）
 */
export const MARKETS = [
  { value: "台北一", label: "台北一（第一果菜）", region: "北部", apiCandidates: ["台北一"] },
  { value: "新竹", label: "新竹（新竹果菜）", region: "北部", apiCandidates: ["新竹", "新竹市"] },
  { value: "台北二", label: "台北二（濱江果菜）", region: "北部", apiCandidates: ["台北二"] },
  { value: "三重", label: "三重（三重果菜）", region: "北部", apiCandidates: ["三重", "三重區"] },
  { value: "台中", label: "台中（台中果菜）", region: "中部", apiCandidates: ["台中", "台中市"] },
  { value: "高雄", label: "高雄（高雄果菜）", region: "南部", apiCandidates: ["高雄", "高雄市"] },
];

export const DEFAULT_MARKET = "台北一";

/**
 * 台灣常見俗名 → 政府農業部正式作物名稱對照表
 * 支援單一字串或字串陣列（例如玉米筍對應玉米筍/玉米/嫩莖萵苣）
 */
export const ALIAS_TO_OFFICIAL_MAP = {
  // 規格必備對照
  高麗菜: ["甘藍"],
  大陸妹: ["萵苣菜"],
  地瓜葉: ["甘薯葉"],
  青江菜: ["青江白菜"],
  小白菜: ["不結球白菜"],
  空心菜: ["蕹菜"],
  花椰菜: ["花椰菜", "青花苔"],
  小黃瓜: ["胡瓜", "花胡瓜"],
  大黃瓜: ["越瓜", "胡瓜"],
  四季豆: ["敏豆"],
  玉米筍: ["玉米筍", "嫩莖萵苣", "玉米"],
  芭樂: ["番石榴"],
  蓮霧: ["蓮霧"],
  鳳梨: ["鳳梨"],

  // 台灣傳統市場延伸常見俗名
  福山萵苣: ["萵苣菜"],
  A菜: ["萵苣菜"],
  a菜: ["萵苣菜"],
  妹仔菜: ["萵苣菜"],
  青花菜: ["青花苔", "花椰菜"],
  綠花椰: ["青花苔"],
  綠花椰菜: ["青花苔"],
  白花椰: ["花椰菜"],
  白花椰菜: ["花椰菜"],
  湯匙菜: ["青江白菜"],
  大白菜: ["包心白菜"],
  結球白菜: ["包心白菜"],
  山東大白菜: ["包心白菜"],
  娃娃菜: ["包心白菜", "小白菜"],
  紅蘿蔔: ["胡蘿蔔"],
  紅菜頭: ["胡蘿蔔"],
  白蘿蔔: ["蘿蔔"],
  菜頭: ["蘿蔔"],
  小番茄: ["番茄"],
  牛番茄: ["番茄"],
  聖女番茄: ["番茄"],
  玉米: ["玉米"],
  甜玉米: ["玉米"],
  地瓜: ["甘薯"],
  番薯: ["甘薯"],
  馬鈴薯: ["馬鈴薯"],
  洋芋: ["馬鈴薯"],
  洋蔥: ["洋蔥"],
  青椒: ["甜椒"],
  彩椒: ["甜椒"],
  甜椒: ["甜椒"],
  絲瓜: ["絲瓜"],
  菜瓜: ["絲瓜"],
  苦瓜: ["苦瓜"],
  冬瓜: ["冬瓜"],
  南瓜: ["南瓜"],
  金瓜: ["南瓜"],
  瓠瓜: ["扁蒲", "蒲瓜"],
  蒲仔: ["扁蒲", "蒲瓜"],
  茄子: ["茄子"],
  秋葵: ["黃秋葵", "秋葵"],
  菠菜: ["菠菜"],
  茼蒿: ["茼蒿"],
  山茼蒿: ["茼蒿"],
  油菜: ["油菜"],
  芥菜: ["芥菜"],
  刈菜: ["芥菜"],
  長年菜: ["芥菜"],
  芥藍: ["芥藍菜"],
  芥藍菜: ["芥藍菜"],
  芹菜: ["芹菜"],
  韭菜: ["韭菜"],
  韭黃: ["韭菜"],
  水蓮: ["野蓮", "水蓮"],
  龍鬚菜: ["龍鬚菜"],
  皇宮菜: ["落葵"],
  紅鳳菜: ["紅鳳菜"],
  過貓: ["過溝菜蕨", "過貓"],
  杏鮑菇: ["杏鮑菇"],
  金針菇: ["金針菇"],
  香菇: ["香菇"],
  鴻喜菇: ["鴻喜菇"],
  秀珍菇: ["秀珍菇"],
  木耳: ["木耳"],
  竹筍: ["筍"],
  綠竹筍: ["筍"],
  麻竹筍: ["筍"],
  筊白筍: ["茭白筍"],
  美人腿: ["茭白筍"],
  蘆筍: ["蘆筍"],
  甜豆: ["豌豆"],
  荷蘭豆: ["豌豆"],
  豌豆: ["豌豆"],
  毛豆: ["毛豆"],
  長豆: ["豇豆"],
  菜豆: ["豇豆", "敏豆"],
  芋頭: ["芋"],
  山藥: ["山藥"],
  蓮藕: ["蓮藕"],
  牛蒡: ["牛蒡"],
  豆芽菜: ["芽菜", "豆芽"],
  高麗菜嬰: ["甘藍"],

  // 常見水果俗名
  木瓜: ["木瓜"],
  香蕉: ["香蕉"],
  橘子: ["椪柑", "桶柑", "茂谷柑"],
  柳丁: ["柳橙"],
  柳橙: ["柳橙"],
  茂谷柑: ["茂谷柑"],
  葡萄柚: ["葡萄柚"],
  柚子: ["文旦柚", "白柚"],
  文旦: ["文旦柚"],
  蘋果: ["蘋果"],
  水梨: ["梨"],
  梨子: ["梨"],
  芒果: ["芒果", "愛文"],
  西瓜: ["西瓜"],
  哈密瓜: ["洋香瓜"],
  香瓜: ["甜瓜"],
  美濃瓜: ["甜瓜"],
  火龍果: ["火龍果"],
  紅龍果: ["火龍果"],
  百香果: ["百香果"],
  葡萄: ["葡萄"],
  草莓: ["草莓"],
  棗子: ["棗子", "印度棗"],
  蜜棗: ["棗子", "印度棗"],
  釋迦: ["釋迦", "番荔枝"],
  柿子: ["甜柿", "柿"],
  甜柿: ["甜柿"],
  奇異果: ["奇異果"],
  酪梨: ["酪梨"],
  龍眼: ["龍眼"],
  荔枝: ["荔枝"],
  楊桃: ["楊桃"],
  檸檬: ["檸檬"],
};

/**
 * 政府正式主作物名稱 → 台灣常用俗名（用於卡片同時顯示俗名與正式名稱）
 */
export const OFFICIAL_TO_COMMON_MAP = {
  甘藍: "高麗菜",
  萵苣菜: "大陸妹 / A菜",
  甘薯葉: "地瓜葉",
  青江白菜: "青江菜",
  不結球白菜: "小白菜",
  蕹菜: "空心菜",
  青花苔: "綠花椰菜",
  花椰菜: "白花椰菜",
  胡瓜: "小黃瓜",
  花胡瓜: "小黃瓜",
  越瓜: "大黃瓜",
  敏豆: "四季豆",
  嫩莖萵苣: "A菜心 / 菜心",
  番石榴: "芭樂",
  包心白菜: "大白菜",
  胡蘿蔔: "紅蘿蔔",
  蘿蔔: "白蘿蔔",
  甘薯: "地瓜",
  甜椒: "彩椒 / 青椒",
  扁蒲: "瓠瓜",
  黃秋葵: "秋葵",
  落葵: "皇宮菜",
  野蓮: "水蓮",
  豇豆: "長豆",
  芋: "芋頭",
  椪柑: "橘子（椪柑）",
  桶柑: "橘子（桶柑）",
  柳橙: "柳丁",
  洋香瓜: "哈密瓜",
  甜瓜: "香瓜",
  番荔枝: "釋迦",
  梨: "水梨",
  筍: "竹筍",
  豌豆: "甜豆 / 荷蘭豆",
};

/** 區塊 B 常用蔬果快選標籤（Chips） */
export const QUICK_SEARCH_CHIPS = [
  "高麗菜",
  "大陸妹",
  "地瓜葉",
  "青江菜",
  "小白菜",
  "空心菜",
  "花椰菜",
  "小黃瓜",
  "大黃瓜",
  "四季豆",
  "玉米筍",
  "白蘿蔔",
  "番茄",
  "芭樂",
  "蓮霧",
  "鳳梨",
];

/**
 * 辛香料與非主菜配料排除清單（Top 5 當季推薦時強制排除）
 * 比對主作物名稱（完全符合或前綴/包含特定辛香料關鍵字）
 */
export const SPICE_EXCLUSION_KEYWORDS = [
  "蔥",
  "青蔥",
  "紅蔥頭",
  "珠蔥",
  "分蔥",
  "洋蔥苗",
  "薑",
  "老薑",
  "嫩薑",
  "生薑",
  "薑母",
  "薑黃",
  "蒜",
  "蒜頭",
  "蒜苗",
  "青蒜",
  "蒜苔",
  "蒜仁",
  "大蒜",
  "辣椒",
  "朝天椒",
  "糯米椒",
  "青龍椒",
  "紅辣椒",
  "青辣椒",
  "香菜",
  "芫荽",
  "九層塔",
  "羅勒",
  "紫蘇",
  "迷迭香",
  "薄荷",
  "香茅",
  "山葵",
  "胡椒",
  "花椒",
  "八角",
  "茴香",
  "肉桂",
  "月桂",
  "蒔蘿",
  "歐芹",
  "巴西里",
  "百里香",
  "蝦夷蔥",
];

/**
 * 台灣 1～12 月當季盛產蔬果對照表（使用農業部正式主作物名稱）
 * 涵蓋葉菜類、根莖花果菜類與當季盛產水果
 */
export const SEASONAL_CROPS_BY_MONTH = {
  1: [
    "甘藍", "包心白菜", "花椰菜", "青花苔", "菠菜", "茼蒿", "蘿蔔", "胡蘿蔔",
    "萵苣菜", "芥菜", "油菜", "芥藍菜", "青江白菜", "不結球白菜", "番茄",
    "豌豆", "敏豆", "甜椒", "芹菜", "甘薯", "馬鈴薯", "草莓", "棗子",
    "蓮霧", "桶柑", "茂谷柑", "椪柑", "柳橙", "番石榴", "木瓜", "釋迦",
  ],
  2: [
    "甘藍", "包心白菜", "花椰菜", "青花苔", "菠菜", "茼蒿", "蘿蔔", "胡蘿蔔",
    "萵苣菜", "芥菜", "油菜", "芥藍菜", "青江白菜", "不結球白菜", "番茄",
    "豌豆", "敏豆", "甜椒", "芹菜", "甘薯", "馬鈴薯", "洋蔥", "草莓",
    "棗子", "蓮霧", "桶柑", "茂谷柑", "番石榴", "木瓜", "鳳梨",
  ],
  3: [
    "甘藍", "包心白菜", "花椰菜", "青花苔", "菠菜", "蘿蔔", "胡蘿蔔",
    "萵苣菜", "油菜", "青江白菜", "不結球白菜", "番茄", "敏豆", "豌豆",
    "甜椒", "洋蔥", "馬鈴薯", "胡瓜", "花胡瓜", "玉米", "蘆筍", "芹菜",
    "草莓", "蓮霧", "鳳梨", "番石榴", "木瓜", "香蕉", "茂谷柑",
  ],
  4: [
    "甘藍", "萵苣菜", "青江白菜", "不結球白菜", "蕹菜", "甘薯葉", "洋蔥",
    "胡蘿蔔", "番茄", "胡瓜", "花胡瓜", "絲瓜", "苦瓜", "扁蒲", "敏豆",
    "玉米", "蘆筍", "筍", "茄子", "南瓜", "甜椒", "鳳梨", "蓮霧",
    "西瓜", "番石榴", "木瓜", "香蕉", "洋香瓜", "梅",
  ],
  5: [
    "蕹菜", "甘薯葉", "萵苣菜", "不結球白菜", "青江白菜", "絲瓜", "苦瓜",
    "胡瓜", "花胡瓜", "越瓜", "扁蒲", "茄子", "南瓜", "冬瓜", "筍",
    "茭白筍", "敏豆", "豇豆", "黃秋葵", "玉米", "洋蔥", "鳳梨", "西瓜",
    "芒果", "荔枝", "蓮霧", "木瓜", "香蕉", "番石榴", "桃", "李",
  ],
  6: [
    "蕹菜", "甘薯葉", "絲瓜", "苦瓜", "胡瓜", "花胡瓜", "越瓜", "冬瓜",
    "南瓜", "扁蒲", "茄子", "筍", "茭白筍", "豇豆", "黃秋葵", "玉米",
    "不結球白菜", "青江白菜", "落葵", "野蓮", "龍鬚菜", "芒果", "西瓜",
    "荔枝", "鳳梨", "火龍果", "百香果", "香蕉", "木瓜", "葡萄", "番石榴",
  ],
  7: [
    "蕹菜", "甘薯葉", "絲瓜", "苦瓜", "胡瓜", "花胡瓜", "越瓜", "冬瓜",
    "南瓜", "茄子", "筍", "茭白筍", "豇豆", "黃秋葵", "玉米", "落葵",
    "野蓮", "龍鬚菜", "不結球白菜", "青江白菜", "芒果", "西瓜", "火龍果",
    "龍眼", "百香果", "梨", "葡萄", "香蕉", "木瓜", "鳳梨", "番石榴", "酪梨",
  ],
  8: [
    "蕹菜", "甘薯葉", "絲瓜", "苦瓜", "胡瓜", "花胡瓜", "越瓜", "冬瓜",
    "南瓜", "茄子", "筍", "茭白筍", "豇豆", "黃秋葵", "落葵", "野蓮",
    "龍鬚菜", "芋", "不結球白菜", "青江白菜", "火龍果", "龍眼", "文旦柚",
    "百香果", "梨", "西瓜", "芒果", "木瓜", "香蕉", "番石榴", "酪梨",
  ],
  9: [
    "甘藍", "蕹菜", "甘薯葉", "青江白菜", "不結球白菜", "絲瓜", "苦瓜",
    "胡瓜", "花胡瓜", "冬瓜", "南瓜", "茄子", "茭白筍", "黃秋葵", "敏豆",
    "芋", "山藥", "甘薯", "野蓮", "龍鬚菜", "文旦柚", "火龍果", "百香果",
    "梨", "甜柿", "木瓜", "香蕉", "番石榴", "釋迦", "葡萄",
  ],
  10: [
    "甘藍", "包心白菜", "萵苣菜", "青江白菜", "不結球白菜", "甘薯葉",
    "蕹菜", "花椰菜", "青花苔", "胡瓜", "花胡瓜", "絲瓜", "苦瓜", "茄子",
    "敏豆", "茭白筍", "芋", "山藥", "甘薯", "蘿蔔", "甜椒", "番茄",
    "甜柿", "火龍果", "椪柑", "番石榴", "木瓜", "香蕉", "葡萄", "釋迦", "柳橙",
  ],
  11: [
    "甘藍", "包心白菜", "花椰菜", "青花苔", "萵苣菜", "菠菜", "茼蒿",
    "青江白菜", "不結球白菜", "油菜", "芥藍菜", "甘薯葉", "蘿蔔", "胡蘿蔔",
    "番茄", "敏豆", "甜椒", "茄子", "胡瓜", "甘薯", "芋", "山藥", "芹菜",
    "椪柑", "柳橙", "甜柿", "番石榴", "木瓜", "蓮霧", "釋迦", "香蕉",
  ],
  12: [
    "甘藍", "包心白菜", "花椰菜", "青花苔", "萵苣菜", "菠菜", "茼蒿",
    "青江白菜", "不結球白菜", "油菜", "芥菜", "芥藍菜", "蘿蔔", "胡蘿蔔",
    "番茄", "豌豆", "敏豆", "甜椒", "芹菜", "甘薯", "芋", "洋蔥", "胡瓜",
    "椪柑", "柳橙", "茂谷柑", "草莓", "蓮霧", "棗子", "番石榴", "木瓜", "釋迦",
  ],
};

/**
 * 台灣批發市場常見水果正式主作物名稱集合（用於確保 Top 5 推薦至少包含 1 組水果）
 */
export const FRUIT_OFFICIAL_NAMES = new Set([
  "番石榴", "蓮霧", "鳳梨", "椪柑", "桶柑", "茂谷柑", "柳橙", "文旦柚",
  "白柚", "葡萄柚", "檸檬", "金桔", "金柑", "草莓", "棗子", "印度棗",
  "木瓜", "香蕉", "釋迦", "番荔枝", "蘋果", "梨", "芒果", "愛文",
  "西瓜", "洋香瓜", "甜瓜", "哈密瓜", "火龍果", "紅龍果", "百香果",
  "葡萄", "甜柿", "柿", "龍眼", "荔枝", "楊桃", "奇異果", "酪梨",
  "桃", "李", "梅", "櫻桃", "枇杷", "桑椹", "紅棗", "甘蔗", "水蜜桃",
  "藍莓", "黃金果", "人心果", "波羅蜜", "椰子", "百香果", "柑橘",
]);

/** 判斷某主作物是否為水果 */
export function isFruitCrop(cropName = "") {
  const normalized = String(cropName).trim();
  if (!normalized) return false;
  if (FRUIT_OFFICIAL_NAMES.has(normalized)) return true;
  return (
    normalized.includes("柑") ||
    normalized.includes("柚") ||
    normalized.includes("梨") ||
    normalized.includes("桃") ||
    normalized.includes("梅") ||
    normalized.includes("柿") ||
    normalized.includes("蕉") ||
    normalized.includes("瓜") && (normalized.includes("西瓜") || normalized.includes("香瓜") || normalized.includes("甜瓜") || normalized.includes("木瓜"))
  );
}

/** 判斷某主作物是否為辛香料（應從 Top 5 排除） */
export function isSpiceCrop(cropName = "") {
  const normalized = String(cropName).trim();
  if (!normalized) return true;
  // 特例保留：洋蔥屬於常見主食材根莖菜，不視為蔥類辛香料
  if (normalized === "洋蔥" || normalized.startsWith("洋蔥-")) {
    return false;
  }
  return SPICE_EXCLUSION_KEYWORDS.some(
    (kw) => normalized === kw || normalized.startsWith(kw) || normalized.includes(kw)
  );
}

/** 取得作物對應的台灣俗名（若無則回傳 null） */
export function getCommonNameForOfficial(officialBaseName) {
  return OFFICIAL_TO_COMMON_MAP[officialBaseName] || null;
}

/** 取得當月當季盛產作物集合 (Set) */
export function getSeasonalCropSet(month = new Date().getMonth() + 1) {
  const list = SEASONAL_CROPS_BY_MONTH[month] || SEASONAL_CROPS_BY_MONTH[12];
  return new Set(list);
}
