/**
 * 肉類、家禽與雞蛋行情查詢 - API 端點、全臺肉品市場清單、單位防呆常數與資料集 ID 615 分切對照
 * livestockConstants.js
 */

/** 農業部資料開放平臺 API Endpoints */
export const PORK_API_ENDPOINT = "https://data.moa.gov.tw/api/v1/PorkTransType/";
export const POULTRY_EGGS_API_ENDPOINT =
  "https://data.moa.gov.tw/api/v1/PoultryTransType_BoiledChicken_Eggs/";
export const POULTRY_RED_FEATHER_API_ENDPOINT =
  "https://data.moa.gov.tw/api/v1/PoultryTransType_RedFeather/";
export const POULTRY_BLACK_FEATHER_API_ENDPOINT =
  "https://data.moa.gov.tw/api/v1/PoultryTransType_BlackFeather/";
/** 農業部開放平臺資料集 ID 615（畜產都市零售價格） */
export const LIVESTOCK_RETAIL_615_ENDPOINT =
  "https://data.moa.gov.tw/Service/OpenData/DataFileService.aspx?UnitId=615&$top=500&$skip=0";

/** 本機後端 CORS 備援代理端點 */
export const LOCAL_PORK_PROXY_ENDPOINT = "/api/modules/market/pork-proxy";
export const LOCAL_POULTRY_PROXY_ENDPOINT = "/api/modules/market/poultry-proxy";
export const LOCAL_LIVESTOCK_RETAIL_PROXY_ENDPOINT =
  "/api/modules/market/livestock-retail-proxy";

/** 公斤轉台斤換算係數（僅適用於原始單位為「元/公斤」的毛豬與零售公斤資料，絕不重複套用於家禽/雞蛋台斤價） */
export const KG_TO_CATTY_FACTOR = 0.6;

/** 回溯區間設定（涵蓋 30 日均價計算與週一／連假休市回溯） */
export const LIVESTOCK_LOOKBACK_DAYS = 35;
export const LIVESTOCK_EXTENDED_LOOKBACK_DAYS = 45;

/** 價位燈號閾值（相較近 7 日或近 30 日平均價） */
export const LIVESTOCK_LIGHT_THRESHOLDS = {
  LOW_DROP_PERCENT: -4,   // <= -4%：綠燈（低於均價）
  HIGH_RISE_PERCENT: 5,   // >= +5%：紅燈（偏高）
};

/** localStorage 快取與偏好鍵值 */
export const LIVESTOCK_STORAGE_KEYS = {
  CACHE_PREFIX: "market_livestock_cache_v2_",
  SELECTED_PORK_MARKET: "market_livestock_pork_market_v1",
  PORK_UNIT_MODE: "market_livestock_pork_unit_v1", // 'both' | 'kg' | 'catty'
};

/** 預設優先篩選肉品市場 */
export const PRIORITY_PORK_MARKETS = ["新竹縣肉品市場", "新北市肉品市場"];
export const DEFAULT_PORK_MARKET = "新竹縣肉品市場";

/**
 * 全臺縣市肉品市場清單（預設優先呈現新竹縣、新北市，保留全臺切換）
 * - apiCandidates：相容農業部 API 回傳之縣市簡稱與完整市場名稱
 */
export const PORK_MARKETS = [
  {
    value: "新竹縣肉品市場",
    label: "新竹縣肉品市場（優先）",
    region: "北部",
    priority: true,
    apiCandidates: ["新竹縣", "新竹縣肉品市場", "新竹"],
  },
  {
    value: "新北市肉品市場",
    label: "新北市肉品市場（優先）",
    region: "北部",
    priority: true,
    apiCandidates: ["新北市", "新北市肉品市場", "台北縣"],
  },
  {
    value: "桃園市肉品市場",
    label: "桃園市肉品市場",
    region: "北部",
    apiCandidates: ["桃園市", "桃園市肉品市場", "桃園"],
  },
  {
    value: "苗栗縣肉品市場",
    label: "苗栗縣肉品市場",
    region: "北部",
    apiCandidates: ["苗栗縣", "苗栗縣肉品市場", "苗栗"],
  },
  {
    value: "台中市肉品市場",
    label: "台中市肉品市場（大安）",
    region: "中部",
    apiCandidates: ["台中市", "臺中市", "台中市肉品市場", "台中大安", "大安區"],
  },
  {
    value: "彰化縣肉品市場",
    label: "彰化縣肉品市場",
    region: "中部",
    apiCandidates: ["彰化縣", "彰化縣肉品市場", "彰化"],
  },
  {
    value: "南投縣肉品市場",
    label: "南投縣肉品市場",
    region: "中部",
    apiCandidates: ["南投縣", "南投縣肉品市場", "南投"],
  },
  {
    value: "雲林縣肉品市場",
    label: "雲林縣肉品市場",
    region: "中部",
    apiCandidates: ["雲林縣", "雲林縣肉品市場", "雲林"],
  },
  {
    value: "嘉義縣肉品市場",
    label: "嘉義肉品市場（縣／市）",
    region: "南部",
    apiCandidates: ["嘉義縣", "嘉義市", "嘉義縣肉品市場", "嘉義"],
  },
  {
    value: "台南市肉品市場",
    label: "台南市肉品市場（善化／安南）",
    region: "南部",
    apiCandidates: ["台南市", "臺南市", "臺南安南", "台南市肉品市場", "善化"],
  },
  {
    value: "高雄市肉品市場",
    label: "高雄市肉品市場",
    region: "南部",
    apiCandidates: ["高雄市", "高雄市肉品市場", "鳳山", "岡山"],
  },
  {
    value: "屏東縣肉品市場",
    label: "屏東縣肉品市場",
    region: "南部",
    apiCandidates: ["屏東縣", "屏東縣肉品市場", "屏東"],
  },
  {
    value: "宜蘭縣肉品市場",
    label: "宜蘭縣肉品市場",
    region: "東部",
    apiCandidates: ["宜蘭縣", "宜蘭縣肉品市場", "宜蘭"],
  },
  {
    value: "花蓮縣肉品市場",
    label: "花蓮縣肉品市場",
    region: "東部",
    apiCandidates: ["花蓮縣", "花蓮縣肉品市場", "花蓮"],
  },
  {
    value: "台東縣肉品市場",
    label: "台東縣肉品市場",
    region: "東部",
    apiCandidates: ["台東縣", "臺東縣", "台東縣肉品市場", "台東"],
  },
];

/** 肉類・家禽・雞蛋 常用搜尋快選標籤（Chips） */
export const LIVESTOCK_QUICK_SEARCH_CHIPS = [
  "梅花排骨",
  "豬五花",
  "梅花肉",
  "里肌肉",
  "松阪豬",
  "子排",
  "豬絞肉",
  "雞腿",
  "雞胸",
  "紅羽土雞",
  "雞蛋",
  "牛肉",
];

/** 肉攤細分部位無獨立政府報價時的提示文案 */
export const LIVESTOCK_CUT_ESTIMATE_NOTICE =
  "農業部公開 API 無單一分切部位每日獨立拍賣價，以上依今日毛豬／家禽批發活體行情與傳統市場分切係數估算參考零售區間。";

/**
 * 農業部資料集 ID 615（畜產都市零售價格）與台灣傳統市場常見分切部位對照表
 * - 若資料集 615 即時回傳該部位價格則優先顯示官方零售價
 * - 若資料集 615 為年度統計或無細分部位（如梅花排骨、松阪豬、子排），則依據當日毛豬活體／家禽行情動態推估合理零售區間並明確標註
 */
export const RETAIL_CUT_SPECS = [
  {
    id: "pork_belly",
    name: "豬五花肉（三層肉）",
    category: "豬肉分切",
    featured: true,
    matchKeywords: ["五花", "三層", "腹脇"],
    searchAliases: ["豬五花", "五花肉", "三層肉", "五花", "控肉", "焢肉", "東坡肉", "五花條"],
    porkLiveToCattyRange: [1.65, 1.95],
    fallbackCattyRange: [155, 185],
    note: "適合紅燒、滷肉、客家小炒",
  },
  {
    id: "pork_shoulder",
    name: "豬梅花肉（胛心／上肉）",
    category: "豬肉分切",
    featured: true,
    matchKeywords: ["梅花", "胛心", "肩胛"],
    searchAliases: ["梅花肉", "梅花豬", "豬梅花", "胛心肉", "上肉", "火鍋豬肉片", "叉燒肉"],
    porkLiveToCattyRange: [1.6, 1.9],
    fallbackCattyRange: [150, 180],
    note: "油花均勻，適合火鍋片、炒肉片、叉燒",
  },
  {
    id: "pork_plum_ribs",
    name: "豬梅花排（梅花排骨／胛心排）",
    category: "豬肉分切",
    featured: true,
    matchKeywords: ["梅花排", "胛心排"],
    searchAliases: ["梅花排", "梅花排骨", "胛心排", "上排", "排骨", "排骨湯", "燉排骨", "豬排骨"],
    porkLiveToCattyRange: [1.58, 1.88],
    fallbackCattyRange: [150, 180],
    note: "帶軟骨與梅花肉油花，燉湯、藥燉、紅燒不易柴",
  },
  {
    id: "pork_spare_ribs",
    name: "豬子排／肋排（小排／軟骨排）",
    category: "豬肉分切",
    featured: false,
    matchKeywords: ["子排", "肋排", "小排", "軟骨排"],
    searchAliases: ["子排", "肋排", "豬小排", "小排", "軟骨排", "糖醋排骨", "排骨", "腩排", "排骨酥"],
    porkLiveToCattyRange: [1.68, 2.02],
    fallbackCattyRange: [160, 195],
    note: "肉厚骨細，適合糖醋排骨、椒鹽排骨、炸排骨酥",
  },
  {
    id: "pork_soup_bones",
    name: "豬大骨／龍骨（熬湯排骨）",
    category: "豬肉分切",
    featured: false,
    matchKeywords: ["大骨", "龍骨", "賓仔骨"],
    searchAliases: ["大骨", "豬大骨", "龍骨", "賓仔骨", "熬湯排骨", "排骨頭", "骨頭", "排骨"],
    porkLiveToCattyRange: [0.85, 1.15],
    fallbackCattyRange: [80, 110],
    note: "熬高湯、煮蘿蔔湯／玉米湯高 CP 值選擇",
  },
  {
    id: "pork_loin",
    name: "豬里肌肉（大里肌／小里肌）",
    category: "豬肉分切",
    featured: true,
    matchKeywords: ["里肌", "腰內"],
    searchAliases: ["里肌肉", "豬里肌", "大里肌", "小里肌", "腰內肉", "豬排", "肉絲", "蒜泥白肉"],
    porkLiveToCattyRange: [1.55, 1.85],
    fallbackCattyRange: [145, 175],
    note: "瘦肉細嫩，適合炸豬排、蒜泥白肉、炒肉絲",
  },
  {
    id: "pork_hind_leg",
    name: "豬後腿肉／絞肉",
    category: "豬肉分切",
    featured: true,
    matchKeywords: ["後腿", "絞肉", "腿肉"],
    searchAliases: ["後腿肉", "豬絞肉", "絞肉", "細絞肉", "粗絞肉", "肉燥", "瘦肉", "瓜仔肉"],
    porkLiveToCattyRange: [1.35, 1.6],
    fallbackCattyRange: [125, 150],
    note: "日常包水餃、肉燥、打拋豬、漢堡排最常用",
  },
  {
    id: "pork_jowl_matsusaka",
    name: "松阪豬（豬頸肉／黃金六兩）",
    category: "豬肉分切",
    featured: false,
    matchKeywords: ["松阪", "豬頸肉"],
    searchAliases: ["松阪豬", "豬頸肉", "黃金六兩", "雪紋肉", "霜降豬", "二層肉"],
    porkLiveToCattyRange: [2.7, 3.3],
    fallbackCattyRange: [255, 315],
    note: "一頭豬僅兩片，口感脆彈，適合乾煎、蔥爆、氣炸",
  },
  {
    id: "pork_knuckle_shank",
    name: "豬腳／腿庫（蹄膀／豬腱）",
    category: "豬肉分切",
    featured: false,
    matchKeywords: ["豬腳", "蹄膀", "腿庫", "豬腱"],
    searchAliases: ["豬腳", "腿庫", "蹄膀", "豬腱", "腱子肉", "老鼠肉", "中段豬腳", "滷豬腳"],
    porkLiveToCattyRange: [1.25, 1.55],
    fallbackCattyRange: [120, 150],
    note: "膠質豐富，適合滷豬腳、筍絲蹄膀、花生豬腳湯",
  },
  {
    id: "chicken_cuts",
    name: "土雞／仿土雞切塊（傳統市場）",
    category: "家禽分切",
    featured: true,
    matchKeywords: ["雞肉", "土雞", "肉雞"],
    searchAliases: ["土雞", "仿土雞", "雞肉", "切塊雞", "放山雞", "黑羽土雞", "紅羽土雞", "全雞", "半雞"],
    poultryCattyMultiplier: [2.15, 2.75],
    fallbackCattyRange: [125, 165],
    note: "去骨雞腿或全雞切塊零售參考（元/台斤）",
  },
  {
    id: "chicken_thigh",
    name: "去骨雞腿排／仿土雞腿",
    category: "家禽分切",
    featured: false,
    matchKeywords: ["雞腿", "棒棒腿"],
    searchAliases: ["雞腿", "雞腿肉", "去骨雞腿", "雞腿排", "大雞腿", "棒棒腿", "骨腿", "雞腿切塊"],
    poultryCattyMultiplier: [2.5, 3.1],
    fallbackCattyRange: [130, 175],
    note: "適合照燒雞腿排、三杯雞、麻油雞、香菇雞湯",
  },
  {
    id: "chicken_breast",
    name: "雞胸肉／雞柳條（清胸）",
    category: "家禽分切",
    featured: false,
    matchKeywords: ["雞胸", "雞柳"],
    searchAliases: ["雞胸", "雞胸肉", "清胸", "雞柳", "雞里肌", "舒肥雞", "雞絲", "高蛋白"],
    poultryCattyMultiplier: [2.1, 2.65],
    fallbackCattyRange: [95, 130],
    note: "低脂高蛋白，適合舒肥、宮保雞丁、涼拌雞絲",
  },
  {
    id: "beef_cuts",
    name: "台灣／進口牛肉（牛腩／牛腱參考）",
    category: "牛肉參考",
    featured: true,
    matchKeywords: ["牛肉", "牛腩", "牛腱"],
    searchAliases: ["牛肉", "牛腩", "牛腱", "牛肋條", "牛肉片", "牛五花", "台灣牛", "進口牛肉", "牛肉湯"],
    fallbackCattyRange: [260, 340],
    note: "進口牛肉部位價差大，建議搭配下方中央畜產會入口查詢",
  },
];

/** 外部權威畜產行情備用入口（週一休市或特殊部位如進口牛肉查詢用） */
export const EXTERNAL_LIVESTOCK_LINKS = [
  {
    name: "中央畜產會－畜產行情資訊網",
    url: "https://ppg.naif.org.tw",
    domain: "ppg.naif.org.tw",
    description: "全臺肉品市場毛豬拍賣、家禽產地與零售部位最完整官方查詢（含休市公告與進口肉品資訊）",
  },
  {
    name: "台北畜產運銷公司",
    url: "https://www.tplivestock.com.tw",
    domain: "tplivestock.com.tw",
    description: "北部家禽批發市場交易行情、屠宰公告與每日畜產快訊備用入口",
  },
];
