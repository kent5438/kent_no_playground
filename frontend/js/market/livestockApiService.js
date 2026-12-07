/**
 * 肉類、家禽與雞蛋行情查詢 - 農業部 API 串接、休市自動回溯、localStorage 快取與離線預覽
 * livestockApiService.js
 *
 * 串接資料源：
 * 1. 毛豬交易行情（批發活體）：https://data.moa.gov.tw/api/v1/PorkTransType/
 * 2. 家禽與雞蛋交易行情（產地/批發）：
 *    - https://data.moa.gov.tw/api/v1/PoultryTransType_BoiledChicken_Eggs/（白肉雞與雞蛋）
 *    - https://data.moa.gov.tw/api/v1/PoultryTransType_RedFeather/（紅羽土雞）
 *    - https://data.moa.gov.tw/api/v1/PoultryTransType_BlackFeather/（黑羽土雞）
 * 3. 畜產都市零售價格（資料集 ID 615）：UnitId=615
 */
import { toRocDate } from "./apiService.js";
import {
  DEFAULT_PORK_MARKET,
  LIVESTOCK_LOOKBACK_DAYS,
  LIVESTOCK_RETAIL_615_ENDPOINT,
  LIVESTOCK_STORAGE_KEYS,
  LOCAL_LIVESTOCK_RETAIL_PROXY_ENDPOINT,
  LOCAL_PORK_PROXY_ENDPOINT,
  LOCAL_POULTRY_PROXY_ENDPOINT,
  PORK_API_ENDPOINT,
  PORK_MARKETS,
  POULTRY_BLACK_FEATHER_API_ENDPOINT,
  POULTRY_EGGS_API_ENDPOINT,
  POULTRY_RED_FEATHER_API_ENDPOINT,
} from "./livestockConstants.js";

const REQUEST_TIMEOUT_MS = 12000;

/** 轉西元日期 YYYY-MM-DD（部分農業部家禽 API 採用西元格式） */
export function toIsoDate(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/** 將多種日期字串（115-12-07 / 115.12.07 / 115/12/07 / 2026-12-07 / 2026/12/07）統一標準化為民國 YYY.MM.DD 與排序鍵 */
export function normalizeTradeDate(rawDate = "") {
  const cleaned = String(rawDate || "").trim().split(" ")[0].split("T")[0];
  if (!cleaned) return { rocDate: "", sortKey: 0 };

  const sepMatch = cleaned.match(/^(\d{2,4})[.\-/](\d{1,2})[.\-/](\d{1,2})$/);
  if (sepMatch) {
    let year = parseInt(sepMatch[1], 10);
    const month = parseInt(sepMatch[2], 10);
    const day = parseInt(sepMatch[3], 10);
    if (year > 1911) {
      year = year - 1911;
    }
    const mm = String(month).padStart(2, "0");
    const dd = String(day).padStart(2, "0");
    return {
      rocDate: `${year}.${mm}.${dd}`,
      sortKey: year * 10000 + month * 100 + day,
    };
  }

  // 純數字民國日期例如 1151207
  const compactMatch = cleaned.match(/^(\d{3})(\d{2})(\d{2})$/);
  if (compactMatch) {
    const y = parseInt(compactMatch[1], 10);
    const m = parseInt(compactMatch[2], 10);
    const d = parseInt(compactMatch[3], 10);
    return {
      rocDate: `${y}.${compactMatch[2]}.${compactMatch[3]}`,
      sortKey: y * 10000 + m * 100 + d,
    };
  }

  return { rocDate: cleaned, sortKey: 0 };
}

/** 附帶逾時保護的 JSON 抓取 */
async function fetchJsonWithTimeout(url, timeoutMs = REQUEST_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

/** 抽取農業部 API 回傳資料陣列 */
function extractMoaRows(payload) {
  if (Array.isArray(payload)) {
    return { rows: payload, hasNext: false };
  }
  if (payload && typeof payload === "object") {
    const rows = Array.isArray(payload.Data)
      ? payload.Data
      : Array.isArray(payload.data)
      ? payload.data
      : [];
    const hasNext = payload.Next === true || String(payload.Next).toLowerCase() === "true";
    return { rows, hasNext };
  }
  return { rows: [], hasNext: false };
}

/** 直連農業部 API，若遇 CORS 或網路錯誤自動改走本機備援代理 */
async function fetchWithProxyFallback(directUrl, proxyUrl) {
  try {
    const payload = await fetchJsonWithTimeout(directUrl);
    return { payload, via: "moa_direct" };
  } catch {
    const payload = await fetchJsonWithTimeout(proxyUrl);
    return { payload, via: "moa_proxy" };
  }
}

/** 安全解析數字（相容「-」、「休市」、空字串、逗號） */
function toSafeNumber(val) {
  if (val === null || val === undefined) return null;
  const cleaned = String(val).replace(/,/g, "").trim();
  if (!cleaned || cleaned === "-" || cleaned === "休市" || cleaned === "無交易") return null;
  const num = Number(cleaned);
  return Number.isFinite(num) && num > 0 ? num : null;
}

/** 儲存／讀取使用者偏好之肉品市場與毛豬計價單位模式 */
export function getSavedPorkMarket() {
  try {
    const saved = localStorage.getItem(LIVESTOCK_STORAGE_KEYS.SELECTED_PORK_MARKET);
    if (saved && PORK_MARKETS.some((m) => m.value === saved)) return saved;
  } catch {
    // ignore
  }
  return DEFAULT_PORK_MARKET;
}

export function saveSelectedPorkMarket(marketName) {
  try {
    localStorage.setItem(LIVESTOCK_STORAGE_KEYS.SELECTED_PORK_MARKET, marketName);
  } catch {
    // ignore
  }
}

export function getSavedPorkUnitMode() {
  try {
    const saved = localStorage.getItem(LIVESTOCK_STORAGE_KEYS.PORK_UNIT_MODE);
    if (saved === "both" || saved === "kg" || saved === "catty") return saved;
  } catch {
    // ignore
  }
  return "both";
}

export function savePorkUnitMode(mode) {
  try {
    localStorage.setItem(LIVESTOCK_STORAGE_KEYS.PORK_UNIT_MODE, mode);
  } catch {
    // ignore
  }
}

/** 將 API 回傳的市場名稱對應至標準肉品市場顯示名稱 */
export function resolveStandardPorkMarketName(rawMarketName = "") {
  const cleaned = String(rawMarketName || "").trim();
  if (!cleaned) return "";
  for (const m of PORK_MARKETS) {
    if (m.apiCandidates.some((c) => cleaned === c || cleaned.includes(c) || c.includes(cleaned))) {
      return m.value;
    }
  }
  return cleaned.includes("肉品市場") ? cleaned : `${cleaned}肉品市場`;
}

/** 標準化單筆毛豬交易紀錄（原始計價單位：元／公斤・活體毛重） */
export function normalizePorkRecord(raw) {
  if (!raw || typeof raw !== "object") return null;
  const { rocDate, sortKey } = normalizeTradeDate(raw.TransDate ?? raw.交易日期);
  const rawMarket = String(raw.MarketName ?? raw.市場名稱 ?? "").trim();
  if (!rocDate || !rawMarket) return null;

  const headCount = toSafeNumber(
    raw.TransNum_Total ??
      raw["成交頭數-總數"] ??
      raw.SpecPig_Num ??
      raw.Num_Total_ExFreeze
  );
  const avgWeightKg = toSafeNumber(
    raw.TransNum_AvgWgt ??
      raw["成交頭數-平均重量"] ??
      raw.SpecPig_AvgWgt ??
      raw.AvgWgt_Total_ExFreeze
  );
  const avgPricePerKg = toSafeNumber(
    raw.TransNum_AvgPrice ??
      raw["總平均價格"] ??
      raw["成交頭數-平均價格"] ??
      raw.SpecPig_AvgPrice ??
      raw.AvgPrice_Total_ExFreeze
  );

  if (!avgPricePerKg) return null;

  return {
    date: rocDate,
    sortKey,
    rawMarketName: rawMarket,
    marketName: resolveStandardPorkMarketName(rawMarket),
    headCount: headCount ? Math.round(headCount) : 0,
    avgWeightKg: avgWeightKg ? Math.round(avgWeightKg * 10) / 10 : 0,
    avgPricePerKg: Math.round(avgPricePerKg * 100) / 100,
    specPigAvgPricePerKg: toSafeNumber(raw.SpecPig_AvgPrice ?? raw.AvgPrice_95in_115in),
  };
}

/** 標準化單筆白肉雞與雞蛋紀錄（原始單位：元／台斤） */
export function normalizeBoiledChickenEggsRecord(raw) {
  if (!raw || typeof raw !== "object") return null;
  const { rocDate, sortKey } = normalizeTradeDate(raw.TransDate ?? raw.交易日期);
  if (!rocDate) return null;

  const broiler2kgUp = toSafeNumber(raw.TaijinPrice_2_0kgup ?? raw["TaijinPrice_2.0kgup"]);
  const broiler175 = toSafeNumber(raw.TaijinPrice_1_75kg_1_95kg ?? raw["TaijinPrice_1.75kg_1.95kg"]);
  const broilerStoreKp = toSafeNumber(raw.Store_KP_TaijinPrice);
  const eggWholesale = toSafeNumber(raw.egg_Price ?? raw.Egg_Price);
  const eggProducer = toSafeNumber(raw.egg_Producer_Price ?? raw.Egg_Producer_Price);

  if (!broiler2kgUp && !broiler175 && !broilerStoreKp && !eggWholesale && !eggProducer) {
    return null;
  }

  return {
    date: rocDate,
    sortKey,
    broiler2kgUp,
    broiler175,
    broilerStoreKp,
    eggWholesale,
    eggProducer,
  };
}

/** 標準化紅羽土雞紀錄（原始單位：元／台斤） */
export function normalizeRedFeatherRecord(raw) {
  if (!raw || typeof raw !== "object") return null;
  const { rocDate, sortKey } = normalizeTradeDate(raw.TransDate ?? raw.交易日期);
  if (!rocDate) return null;

  const vals = [
    toSafeNumber(raw.RedFeather_N_M),
    toSafeNumber(raw.RedFeather_N_F),
    toSafeNumber(raw.RedFeather_C_M),
    toSafeNumber(raw.RedFeather_C_F),
    toSafeNumber(raw.RedFeather_S_M),
    toSafeNumber(raw.RedFeather_S_F),
  ].filter((v) => v !== null);

  if (vals.length === 0) return null;
  const avg = Math.round((vals.reduce((a, b) => a + b, 0) / vals.length) * 10) / 10;

  return {
    date: rocDate,
    sortKey,
    avgPricePerCatty: avg,
    northMale: toSafeNumber(raw.RedFeather_N_M),
    northFemale: toSafeNumber(raw.RedFeather_N_F),
    centralMale: toSafeNumber(raw.RedFeather_C_M),
    centralFemale: toSafeNumber(raw.RedFeather_C_F),
    southMale: toSafeNumber(raw.RedFeather_S_M),
    southFemale: toSafeNumber(raw.RedFeather_S_F),
  };
}

/** 標準化黑羽土雞紀錄（原始單位：元／台斤） */
export function normalizeBlackFeatherRecord(raw) {
  if (!raw || typeof raw !== "object") return null;
  const { rocDate, sortKey } = normalizeTradeDate(raw.TransDate ?? raw.交易日期);
  if (!rocDate) return null;

  const vals = [
    toSafeNumber(raw.BlackFeather_S_M),
    toSafeNumber(raw.BlackFeather_S_F),
    toSafeNumber(raw.BlackFeather_N_M),
    toSafeNumber(raw.BlackFeather_N_F),
    toSafeNumber(raw.BlackFeather_C_M),
    toSafeNumber(raw.BlackFeather_C_F),
  ].filter((v) => v !== null);

  if (vals.length === 0) return null;
  const avg = Math.round((vals.reduce((a, b) => a + b, 0) / vals.length) * 10) / 10;

  return {
    date: rocDate,
    sortKey,
    avgPricePerCatty: avg,
    southMale: toSafeNumber(raw.BlackFeather_S_M),
    southFemale: toSafeNumber(raw.BlackFeather_S_F),
  };
}

/** 標準化農業部資料集 ID 615（畜產都市零售價格） */
export function normalizeRetail615Record(raw) {
  if (!raw || typeof raw !== "object") return null;
  const itemName = String(raw["畜產別"] ?? raw.ItemName ?? raw.item_name ?? "").trim();
  const period = String(raw["年月份"] ?? raw.YearMonth ?? raw.period ?? "").trim();
  const value = toSafeNumber(raw["數值"] ?? raw.Value ?? raw.price);
  const unit = String(raw["單位"] ?? raw.Unit ?? "元/公斤").trim();
  if (!itemName || !value) return null;
  return {
    itemName,
    period,
    value,
    unit,
    periodSortKey: parseInt(period.replace(/\D/g, ""), 10) || 0,
  };
}

/** 轉精簡 7 碼民國日期 YYYMMDD（農業部 PorkTransType API 專用格式，如 1151207） */
export function toCompactRocDate(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  const rocYear = d.getFullYear() - 1911;
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${rocYear}${m}${day}`;
}

/**
 * 抓取毛豬近期交易紀錄（自動往前回溯最近交易日並涵蓋近 7～14 日均價計算）
 * 農業部 PorkTransType API 實測僅接受單日 7 碼民國日期參數 TransDate=YYYMMDD，
 * 因此以並行分批方式回溯最近 12 天（跳過休市空日），即可極速取得全臺 15+ 處肉品市場多日交易資料。
 */
async function fetchPorkRecords(lookbackDays = 12) {
  const daysToQuery = Math.min(14, Math.max(8, lookbackDays));
  const now = new Date();
  const dateTokens = [];
  for (let i = 0; i < daysToQuery; i += 1) {
    const d = new Date(now.getTime());
    d.setDate(d.getDate() - i);
    dateTokens.push(toCompactRocDate(d));
  }

  let via = "moa_direct";
  const settled = await Promise.allSettled(
    dateTokens.map(async (td) => {
      const qs = new URLSearchParams({ TransDate: td }).toString();
      const directUrl = `${PORK_API_ENDPOINT}?${qs}`;
      const proxyUrl = `${LOCAL_PORK_PROXY_ENDPOINT}?${qs}`;
      const res = await fetchWithProxyFallback(directUrl, proxyUrl);
      via = res.via;
      const { rows } = extractMoaRows(res.payload);
      return rows.map(normalizePorkRecord).filter(Boolean);
    })
  );

  const allRows = [];
  for (const item of settled) {
    if (item.status === "fulfilled" && Array.isArray(item.value)) {
      allRows.push(...item.value);
    }
  }

  // 依「日期 + 市場」去重並依日期由新到舊排序
  const dedup = new Map();
  for (const r of allRows) {
    const key = `${r.date}__${r.marketName}`;
    if (!dedup.has(key)) {
      dedup.set(key, r);
    } else if (r.headCount > dedup.get(key).headCount) {
      // 同縣市若有多個分場（如臺南市/臺南安南），優先保留交易頭數較大者
      dedup.set(key, r);
    }
  }
  const records = Array.from(dedup.values()).sort((a, b) => b.sortKey - a.sortKey);
  return { records, via };
}

/** 抓取單一家禽／雞蛋端點 */
async function fetchSinglePoultryEndpoint(directBase, proxyType, normalizer, lookbackDays) {
  const endDate = new Date();
  const startDate = new Date(endDate.getTime());
  startDate.setDate(startDate.getDate() - lookbackDays);

  const attempts = [
    new URLSearchParams({ Start_time: toIsoDate(startDate), End_time: toIsoDate(endDate) }),
    new URLSearchParams({
      Start_time: toRocDate(startDate).replace(/\./g, "-"),
      End_time: toRocDate(endDate).replace(/\./g, "-"),
    }),
    new URLSearchParams(),
  ];

  for (const params of attempts) {
    try {
      const qs = params.toString();
      const directUrl = directBase + (qs ? `?${qs}` : "");
      const proxyParams = new URLSearchParams(params);
      proxyParams.set("type", proxyType);
      const proxyUrl = `${LOCAL_POULTRY_PROXY_ENDPOINT}?${proxyParams.toString()}`;
      const res = await fetchWithProxyFallback(directUrl, proxyUrl);
      const { rows } = extractMoaRows(res.payload);
      const normalized = rows.map(normalizer).filter(Boolean).sort((a, b) => b.sortKey - a.sortKey);
      if (normalized.length > 0) {
        return { records: normalized, via: res.via };
      }
    } catch {
      // try next format
    }
  }
  return { records: [], via: "none" };
}

/** 抓取農業部資料集 ID 615（畜產都市零售價格） */
async function fetchRetail615Records() {
  try {
    const res = await fetchWithProxyFallback(
      LIVESTOCK_RETAIL_615_ENDPOINT,
      `${LOCAL_LIVESTOCK_RETAIL_PROXY_ENDPOINT}?top=500&skip=0`
    );
    const { rows } = extractMoaRows(res.payload);
    const normalized = rows
      .map(normalizeRetail615Record)
      .filter(Boolean)
      .sort((a, b) => b.periodSortKey - a.periodSortKey);
    return { records: normalized, via: res.via };
  } catch {
    return { records: [], via: "reserved_fallback" };
  }
}

/** localStorage 當日快取操作（沿用既有蔬果模組機制） */
function buildCacheKey(todayRoc) {
  return `${LIVESTOCK_STORAGE_KEYS.CACHE_PREFIX}${todayRoc}`;
}

function readTodayCache(todayRoc) {
  try {
    const raw = localStorage.getItem(buildCacheKey(todayRoc));
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || (!parsed.porkRecords?.length && !parsed.boiledEggsRecords?.length)) return null;
    return { ...parsed, fromCache: true };
  } catch {
    return null;
  }
}

function readStaleCache() {
  try {
    let latestKey = null;
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(LIVESTOCK_STORAGE_KEYS.CACHE_PREFIX)) {
        if (!latestKey || k > latestKey) latestKey = k;
      }
    }
    if (!latestKey) return null;
    const parsed = JSON.parse(localStorage.getItem(latestKey));
    if (!parsed) return null;
    return { ...parsed, fromCache: true, isStaleFallback: true };
  } catch {
    return null;
  }
}

function writeTodayCache(todayRoc, data) {
  try {
    const todayKey = buildCacheKey(todayRoc);
    const keysToRemove = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(LIVESTOCK_STORAGE_KEYS.CACHE_PREFIX) && k !== todayKey) {
        keysToRemove.push(k);
      }
    }
    keysToRemove.forEach((k) => localStorage.removeItem(k));
    localStorage.setItem(todayKey, JSON.stringify(data));
  } catch {
    // 忽略配額限制
  }
}

/**
 * 主要入口：抓取肉類、家禽與雞蛋完整資料集（含 localStorage 當日快取與自動休市回溯）
 */
export async function fetchLivestockDataset({ forceRefresh = false } = {}) {
  const todayRoc = toRocDate(new Date());

  if (!forceRefresh) {
    const cached = readTodayCache(todayRoc);
    if (cached) {
      return cached;
    }
  }

  try {
    const [porkRes, boiledRes, redRes, blackRes, retailRes] = await Promise.allSettled([
      fetchPorkRecords(12),
      fetchSinglePoultryEndpoint(
        POULTRY_EGGS_API_ENDPOINT,
        "boiled_eggs",
        normalizeBoiledChickenEggsRecord,
        LIVESTOCK_LOOKBACK_DAYS
      ),
      fetchSinglePoultryEndpoint(
        POULTRY_RED_FEATHER_API_ENDPOINT,
        "red_feather",
        normalizeRedFeatherRecord,
        LIVESTOCK_LOOKBACK_DAYS
      ),
      fetchSinglePoultryEndpoint(
        POULTRY_BLACK_FEATHER_API_ENDPOINT,
        "black_feather",
        normalizeBlackFeatherRecord,
        LIVESTOCK_LOOKBACK_DAYS
      ),
      fetchRetail615Records(),
    ]);

    const porkRecords = porkRes.status === "fulfilled" ? porkRes.value.records : [];
    const boiledEggsRecords = boiledRes.status === "fulfilled" ? boiledRes.value.records : [];
    const redFeatherRecords = redRes.status === "fulfilled" ? redRes.value.records : [];
    const blackFeatherRecords = blackRes.status === "fulfilled" ? blackRes.value.records : [];
    const retail615Records = retailRes.status === "fulfilled" ? retailRes.value.records : [];

    if (porkRecords.length === 0 && boiledEggsRecords.length === 0) {
      throw new Error("目前無法自農業部取得毛豬或家禽交易紀錄（可能正逢例行維護或無網路連線）");
    }

    const latestPorkDate = porkRecords[0]?.date || null;
    const latestPoultryDate =
      boiledEggsRecords[0]?.date || redFeatherRecords[0]?.date || blackFeatherRecords[0]?.date || null;

    const latestTradeDate =
      latestPorkDate && latestPoultryDate
        ? normalizeTradeDate(latestPorkDate).sortKey >= normalizeTradeDate(latestPoultryDate).sortKey
          ? latestPorkDate
          : latestPoultryDate
        : latestPorkDate || latestPoultryDate;

    const payload = {
      todayRoc,
      latestTradeDate,
      latestPorkDate,
      latestPoultryDate,
      isFallbackDate: Boolean(latestTradeDate && latestTradeDate !== todayRoc),
      source: "moa_livestock",
      sourceLabel: "農業部開放資料平臺（毛豬・家禽・雞蛋・ID 615）",
      fetchedAt: new Date().toISOString(),
      fromCache: false,
      isDemoPreview: false,
      porkRecords,
      boiledEggsRecords,
      redFeatherRecords,
      blackFeatherRecords,
      retail615Records,
    };

    writeTodayCache(todayRoc, payload);
    return payload;
  } catch (err) {
    const stale = readStaleCache();
    if (stale) {
      return {
        ...stale,
        warningMessage: `無法即時連線農業部畜產行情 API（${err.message || "連線逾時"}），目前顯示先前快取資料。`,
      };
    }
    throw err;
  }
}

/**
 * 離線示範預覽資料產生器（網路斷線或伺服器離線時供介面與單位防呆驗證使用）
 * 嚴格遵守單位分離：毛豬為元/公斤（活體），家禽與雞蛋為元/台斤。
 */
export function buildOfflineLivestockPreviewDataset() {
  const now = new Date();
  const todayRoc = toRocDate(now);
  const tradeDates = [];
  const cursor = new Date(now.getTime());
  // 模擬週一休市自動回溯至前一交易日
  if (cursor.getDay() === 1) {
    cursor.setDate(cursor.getDate() - 1);
  }
  while (tradeDates.length < 14) {
    if (cursor.getDay() !== 1) {
      const roc = toRocDate(cursor);
      tradeDates.push({ roc, sortKey: normalizeTradeDate(roc).sortKey });
    }
    cursor.setDate(cursor.getDate() - 1);
  }

  const marketSpecs = [
    ["新竹縣肉品市場", "新竹縣", 1185, 126.4, 93.8, 96.5],
    ["新北市肉品市場", "新北市", 2420, 125.8, 96.2, 95.8],
    ["桃園市肉品市場", "桃園市", 1860, 124.9, 94.5, 95.0],
    ["台中市肉品市場", "台中市", 2150, 127.2, 95.1, 95.4],
    ["彰化縣肉品市場", "彰化縣", 2680, 126.0, 92.6, 94.8],
    ["雲林縣肉品市場", "雲林縣", 2540, 125.5, 91.9, 93.2],
    ["台南市肉品市場", "台南市", 1790, 126.8, 94.0, 94.2],
    ["高雄市肉品市場", "高雄市", 1980, 125.1, 97.4, 93.5],
  ];

  const porkRecords = [];
  tradeDates.forEach(({ roc, sortKey }, dayIdx) => {
    marketSpecs.forEach(([marketName, rawMarketName, baseHeads, baseWgt, latestPx, basePx], idx) => {
      const px = dayIdx === 0 ? latestPx : Number((basePx + (((idx + dayIdx) % 5) - 2) * 0.85).toFixed(2));
      porkRecords.push({
        date: roc,
        sortKey,
        rawMarketName,
        marketName,
        headCount: Math.round(baseHeads * (0.94 + ((idx + dayIdx) % 3) * 0.05)),
        avgWeightKg: Number((baseWgt + (((idx + dayIdx) % 3) - 1) * 0.6).toFixed(1)),
        avgPricePerKg: px,
        specPigAvgPricePerKg: Number((px + 1.1).toFixed(2)),
      });
    });
  });

  const boiledEggsRecords = tradeDates.map(({ roc, sortKey }, dayIdx) => ({
    date: roc,
    sortKey,
    broiler2kgUp: dayIdx === 0 ? 34.8 : Number((36.2 + ((dayIdx % 3) - 1) * 0.4).toFixed(1)),
    broiler175: dayIdx === 0 ? 35.5 : Number((36.8 + ((dayIdx % 3) - 1) * 0.4).toFixed(1)),
    broilerStoreKp: dayIdx === 0 ? 41.0 : Number((42.0 + ((dayIdx % 3) - 1) * 0.5).toFixed(1)),
    eggWholesale: dayIdx === 0 ? 42.0 : Number((45.5 + ((dayIdx % 4) - 1.5) * 0.6).toFixed(1)),
    eggProducer: dayIdx === 0 ? 32.5 : Number((35.5 + ((dayIdx % 4) - 1.5) * 0.5).toFixed(1)),
  }));

  const redFeatherRecords = tradeDates.map(({ roc, sortKey }, dayIdx) => ({
    date: roc,
    sortKey,
    avgPricePerCatty: dayIdx === 0 ? 54.0 : Number((53.2 + ((dayIdx % 3) - 1) * 0.7).toFixed(1)),
    northMale: dayIdx === 0 ? 53.0 : 52.5,
    northFemale: dayIdx === 0 ? 55.0 : 54.0,
    centralMale: dayIdx === 0 ? 53.5 : 53.0,
    centralFemale: dayIdx === 0 ? 55.0 : 54.2,
    southMale: dayIdx === 0 ? 52.8 : 52.2,
    southFemale: dayIdx === 0 ? 54.7 : 53.8,
  }));

  const blackFeatherRecords = tradeDates.map(({ roc, sortKey }, dayIdx) => ({
    date: roc,
    sortKey,
    avgPricePerCatty: dayIdx === 0 ? 57.5 : Number((54.0 + ((dayIdx % 3) - 1) * 0.6).toFixed(1)),
    southMale: dayIdx === 0 ? 56.5 : 53.5,
    southFemale: dayIdx === 0 ? 58.5 : 54.5,
  }));

  const latestDate = tradeDates[0]?.roc || todayRoc;
  return {
    todayRoc,
    latestTradeDate: latestDate,
    latestPorkDate: latestDate,
    latestPoultryDate: latestDate,
    isFallbackDate: latestDate !== todayRoc,
    source: "offline_preview",
    sourceLabel: "離線畜產示範行情（非即時）",
    fetchedAt: new Date().toISOString(),
    fromCache: false,
    isDemoPreview: true,
    porkRecords,
    boiledEggsRecords,
    redFeatherRecords,
    blackFeatherRecords,
    retail615Records: [],
  };
}
