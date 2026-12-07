/**
 * 今日買菜行情與比價 - 政府 API 串接、民國年轉換、休市自動遞補、快取與雙模式資料源
 * apiService.js
 */
import {
  CUSTOM_JSON_URL,
  DEFAULT_MARKET,
  EXTENDED_LOOKBACK_DAYS,
  FETCH_LOOKBACK_DAYS,
  LOCAL_MOA_PROXY_ENDPOINT,
  MARKETS,
  MOA_API_ENDPOINT,
  STORAGE_KEYS,
} from "./constants.js";
import { aggregateRawRecordsByDateAndCrop } from "./priceCalculator.js";

const REQUEST_TIMEOUT_MS = 12000;
const MAX_MOA_PAGES = 12;

/**
 * 將西元 Date 轉為農業部 API 要求的民國日期字串「YYY.MM.DD」（例：2026-12-03 -> 115.12.03）
 */
export function toRocDate(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  const rocYear = d.getFullYear() - 1911;
  const month = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${rocYear}.${month}.${day}`;
}

/**
 * 計算「今日往前推 N 天」的民國日期查詢區間
 */
export function getRocDateRange(lookbackDays = FETCH_LOOKBACK_DAYS, baseDate = new Date()) {
  const endDate = new Date(baseDate.getTime());
  const startDate = new Date(baseDate.getTime());
  startDate.setDate(startDate.getDate() - lookbackDays);
  return {
    startRoc: toRocDate(startDate),
    endRoc: toRocDate(endDate),
    todayRoc: toRocDate(endDate),
  };
}

/** 取得目前生效的 CUSTOM_JSON_URL（允許執行期由 window.__MARKET_CUSTOM_JSON_URL__ 覆寫） */
export function getEffectiveCustomJsonUrl() {
  if (typeof window !== "undefined" && window.__MARKET_CUSTOM_JSON_URL__) {
    return window.__MARKET_CUSTOM_JSON_URL__;
  }
  return CUSTOM_JSON_URL;
}

/** 讀取使用者上次選擇的批發市場 */
export function getSavedMarket() {
  try {
    const saved = localStorage.getItem(STORAGE_KEYS.SELECTED_MARKET);
    if (saved && MARKETS.some((m) => m.value === saved)) {
      return saved;
    }
  } catch {
    // 忽略隱私模式錯誤
  }
  return DEFAULT_MARKET;
}

/** 儲存使用者選擇的批發市場 */
export function saveSelectedMarket(marketName) {
  try {
    localStorage.setItem(STORAGE_KEYS.SELECTED_MARKET, marketName);
  } catch {
    // 忽略儲存錯誤
  }
}

/**
 * 標準化單筆農業部 API 資料（同時相容英文欄位與中文欄位）
 * 並過濾花卉 (N06) 與休市無效資料
 */
export function normalizeMoaRecord(raw) {
  if (!raw || typeof raw !== "object") return null;

  const tcType = String(raw.TcType ?? raw.作物種類 ?? "").trim();
  // 排除花卉類 (N06 / 花卉)
  if (tcType === "N06" || tcType.includes("花卉")) return null;

  const date = String(raw.TransDate ?? raw.交易日期 ?? "").trim();
  const cropCode = String(raw.CropCode ?? raw.作物代號 ?? "").trim().toUpperCase();
  const cropName = String(raw.CropName ?? raw.作物名稱 ?? "").trim();
  const marketName = String(raw.MarketName ?? raw.市場名稱 ?? "").trim();

  if (!date || !cropName || cropName === "休市" || cropName.includes("休市")) {
    return null;
  }

  const avgPrice = Number(raw.Avg_Price ?? raw.平均價);
  const volume = Number(raw.Trans_Quantity ?? raw.交易量);
  if (!Number.isFinite(avgPrice) || avgPrice <= 0) return null;
  if (!Number.isFinite(volume) || volume <= 0) return null;

  return {
    date,
    cropCode,
    cropName,
    marketName,
    upperPrice: Number(raw.Upper_Price ?? raw.上價) || avgPrice,
    middlePrice: Number(raw.Middle_Price ?? raw.中價) || avgPrice,
    lowerPrice: Number(raw.Lower_Price ?? raw.下價) || avgPrice,
    avgPrice,
    volume,
  };
}

/** 附帶逾時保護的 fetch JSON */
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

/** 從 API 回傳值抽取陣列與是否有下一頁 */
function extractMoaPagePayload(payload) {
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

/**
 * 透過指定端點（直連政府 API 或本機代理）分頁抓取單一市場之日期區間資料
 */
async function fetchMoaMarketPages(endpointBase, { marketQuery, startRoc, endRoc }) {
  const allRows = [];
  let page = 1;

  while (page <= MAX_MOA_PAGES) {
    const params = new URLSearchParams({
      Start_time: startRoc,
      End_time: endRoc,
      MarketName: marketQuery,
    });
    if (page > 1) {
      params.set("Page", String(page));
    }

    const sep = endpointBase.includes("?") ? "&" : "?";
    const url = `${endpointBase}${sep}${params.toString()}`;
    const payload = await fetchJsonWithTimeout(url);
    const { rows, hasNext } = extractMoaPagePayload(payload);

    if (rows.length > 0) {
      allRows.push(...rows);
    }

    if (!hasNext || rows.length === 0) {
      break;
    }
    page += 1;
  }

  return allRows;
}

/**
 * 模式 1：從自家後端靜態 JSON（CUSTOM_JSON_URL）載入資料
 * 支援三種常見靜態格式：
 * - { markets: { "台北一": { dates, latestTradeDate, dailyByCrop } } }（已預清洗格式）
 * - { markets: { "台北一": [...rawRows] } }
 * - [...rawRows] 或 { Data: [...rawRows] }（將自動依市場名稱過濾）
 */
async function fetchFromCustomJson(customUrl, marketName, todayRoc) {
  const sep = customUrl.includes("?") ? "&" : "?";
  const url = `${customUrl}${sep}market=${encodeURIComponent(marketName)}`;
  const payload = await fetchJsonWithTimeout(url);

  // 若為已預聚合格式
  if (payload?.markets?.[marketName]?.dailyByCrop) {
    const preAgg = payload.markets[marketName];
    const latestTradeDate = preAgg.latestTradeDate || preAgg.dates?.[0] || null;
    return {
      marketName,
      queriedMarketName: marketName,
      todayRoc,
      latestTradeDate,
      isFallbackDate: Boolean(latestTradeDate && latestTradeDate !== todayRoc),
      source: "custom_json",
      sourceLabel: "自訂靜態 JSON",
      fetchedAt: payload.fetchedAt || new Date().toISOString(),
      aggregated: preAgg,
    };
  }

  let rawRows = [];
  if (Array.isArray(payload?.markets?.[marketName])) {
    rawRows = payload.markets[marketName];
  } else {
    const extracted = extractMoaPagePayload(payload);
    rawRows = extracted.rows;
  }

  const marketMeta = MARKETS.find((m) => m.value === marketName);
  const candidates = marketMeta ? marketMeta.apiCandidates : [marketName];

  const normalized = rawRows
    .map(normalizeMoaRecord)
    .filter(
      (r) =>
        r &&
        (!r.marketName ||
          candidates.some((c) => r.marketName.includes(c) || c.includes(r.marketName)))
    );

  const aggregated = aggregateRawRecordsByDateAndCrop(normalized);
  if (!aggregated.latestTradeDate) {
    throw new Error("自訂靜態 JSON 中無此市場之有效交易資料");
  }

  return {
    marketName,
    queriedMarketName: marketName,
    todayRoc,
    latestTradeDate: aggregated.latestTradeDate,
    isFallbackDate: aggregated.latestTradeDate !== todayRoc,
    source: "custom_json",
    sourceLabel: "自訂靜態 JSON",
    fetchedAt: new Date().toISOString(),
    aggregated,
  };
}

/**
 * 模式 2：呼叫農業部開放資料平臺 API（若瀏覽器遇 CORS 失敗自動切換至本機代理轉發）
 */
async function fetchFromMoaApi(marketName, lookbackDays = FETCH_LOOKBACK_DAYS) {
  const { startRoc, endRoc, todayRoc } = getRocDateRange(lookbackDays);
  const marketMeta = MARKETS.find((m) => m.value === marketName);
  const candidates = marketMeta ? marketMeta.apiCandidates : [marketName];

  let usedSource = "moa_direct";
  let lastError = null;

  for (const marketQuery of candidates) {
    let rawRows = null;

    // 1. 優先直連農業部 API
    try {
      rawRows = await fetchMoaMarketPages(MOA_API_ENDPOINT, {
        marketQuery,
        startRoc,
        endRoc,
      });
      usedSource = "moa_direct";
    } catch (directErr) {
      lastError = directErr;
      // 2. 若瀏覽器直連發生 CORS 或網路中斷，自動嘗試由本機伺服器轉發請求
      try {
        rawRows = await fetchMoaMarketPages(LOCAL_MOA_PROXY_ENDPOINT, {
          marketQuery,
          startRoc,
          endRoc,
        });
        usedSource = "moa_proxy";
      } catch (proxyErr) {
        lastError = proxyErr;
        continue;
      }
    }

    const normalized = (rawRows || []).map(normalizeMoaRecord).filter(Boolean);
    const aggregated = aggregateRawRecordsByDateAndCrop(normalized);

    if (aggregated.latestTradeDate) {
      return {
        marketName,
        queriedMarketName: marketQuery,
        todayRoc,
        latestTradeDate: aggregated.latestTradeDate,
        isFallbackDate: aggregated.latestTradeDate !== todayRoc,
        source: usedSource,
        sourceLabel: usedSource === "moa_direct" ? "農業部即時行情" : "農業部行情（代理轉發）",
        fetchedAt: new Date().toISOString(),
        aggregated,
      };
    }
  }

  // 若 10 天內遇連假（如春節）全部休市，自動擴大至 16 天回溯
  if (lookbackDays < EXTENDED_LOOKBACK_DAYS) {
    return fetchFromMoaApi(marketName, EXTENDED_LOOKBACK_DAYS);
  }

  throw lastError || new Error(`近 ${lookbackDays} 日查無「${marketName}」之交易行情`);
}

/** 組合每日+市場之 localStorage 快取鍵名 */
function buildCacheKey(todayRoc, marketName) {
  return `${STORAGE_KEYS.CACHE_PREFIX}${todayRoc}_${marketName}`;
}

/** 讀取當日同市場快取 */
function readTodayCache(todayRoc, marketName) {
  try {
    const raw = localStorage.getItem(buildCacheKey(todayRoc, marketName));
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed?.aggregated?.latestTradeDate) return null;
    return {
      ...parsed,
      fromCache: true,
    };
  } catch {
    return null;
  }
}

/** 尋找該市場過去留存的舊快取（網路斷線時的備援） */
function readStaleCacheForMarket(marketName) {
  try {
    const suffix = `_${marketName}`;
    let latestKey = null;
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(STORAGE_KEYS.CACHE_PREFIX) && k.endsWith(suffix)) {
        if (!latestKey || k > latestKey) {
          latestKey = k;
        }
      }
    }
    if (!latestKey) return null;
    const parsed = JSON.parse(localStorage.getItem(latestKey));
    if (!parsed?.aggregated?.latestTradeDate) return null;
    return {
      ...parsed,
      fromCache: true,
      isStaleFallback: true,
      sourceLabel: "離線快取備援",
    };
  } catch {
    return null;
  }
}

/** 清理非今日的舊行情快取，避免佔用 localStorage 空間 */
function cleanupExpiredCaches(todayRoc) {
  try {
    const todayPrefix = `${STORAGE_KEYS.CACHE_PREFIX}${todayRoc}_`;
    const keysToRemove = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(STORAGE_KEYS.CACHE_PREFIX) && !k.startsWith(todayPrefix)) {
        keysToRemove.push(k);
      }
    }
    keysToRemove.forEach((k) => localStorage.removeItem(k));
  } catch {
    // 忽略錯誤
  }
}

/** 寫入當日快取 */
function writeTodayCache(todayRoc, marketName, data) {
  try {
    cleanupExpiredCaches(todayRoc);
    localStorage.setItem(buildCacheKey(todayRoc, marketName), JSON.stringify(data));
  } catch {
    // 若配額已滿，嘗試先清空所有行情快取後再寫一次
    try {
      const keysToRemove = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.startsWith(STORAGE_KEYS.CACHE_PREFIX)) keysToRemove.push(k);
      }
      keysToRemove.forEach((k) => localStorage.removeItem(k));
      localStorage.setItem(buildCacheKey(todayRoc, marketName), JSON.stringify(data));
    } catch {
      // 放棄快取但不影響主流程
    }
  }
}

/**
 * 主要對外入口：取得指定批發市場的清洗後行情資料
 * 1. 優先讀取同日同市場 localStorage 快取（除非 forceRefresh = true）
 * 2. 若設定 CUSTOM_JSON_URL 則優先抓取靜態 JSON
 * 3. 否則呼叫農業部 API（含休市自動遞補與多品種合併）
 * 4. 失敗時嘗試回退該市場舊快取並附帶警示
 */
export async function fetchMarketPriceDataset(marketName, { forceRefresh = false } = {}) {
  const { todayRoc } = getRocDateRange(FETCH_LOOKBACK_DAYS);

  if (!forceRefresh) {
    const cached = readTodayCache(todayRoc, marketName);
    if (cached) {
      return cached;
    }
  }

  const customUrl = getEffectiveCustomJsonUrl();

  try {
    let dataset;
    if (customUrl) {
      try {
        dataset = await fetchFromCustomJson(customUrl, marketName, todayRoc);
      } catch (customErr) {
        console.warn("[market] CUSTOM_JSON_URL 讀取失敗，自動降級呼叫農業部 API:", customErr);
        dataset = await fetchFromMoaApi(marketName, FETCH_LOOKBACK_DAYS);
      }
    } else {
      dataset = await fetchFromMoaApi(marketName, FETCH_LOOKBACK_DAYS);
    }

    writeTodayCache(todayRoc, marketName, dataset);
    return {
      ...dataset,
      fromCache: false,
    };
  } catch (err) {
    // 若有舊日期快取可先提供降級瀏覽
    const stale = readStaleCacheForMarket(marketName);
    if (stale) {
      return {
        ...stale,
        warningMessage: `無法即時連線農業部伺服器（${err.message || "連線逾時"}），目前顯示先前快取資料。`,
      };
    }
    throw err;
  }
}

/**
 * 離線示範預覽資料產生器（僅於農業部伺服器離線且使用者主動點擊「示範預覽」時使用）
 * 使用符合真實台灣批發市場行情的擬真紀錄，完整通過相同清洗與換算管線。
 */
export function buildOfflinePreviewDataset(marketName = DEFAULT_MARKET) {
  const now = new Date();
  const todayRoc = toRocDate(now);
  // 模擬若今天是週一休市則自動遞補至昨天
  const isMonday = now.getDay() === 1;
  const latestDateObj = new Date(now.getTime());
  if (isMonday) {
    latestDateObj.setDate(latestDateObj.getDate() - 1);
  }

  const tradeDates = [];
  const cursor = new Date(latestDateObj.getTime());
  while (tradeDates.length < 7) {
    if (cursor.getDay() !== 1) {
      tradeDates.push(toRocDate(cursor));
    }
    cursor.setDate(cursor.getDate() - 1);
  }

  // [作物全名, 最新均價(元/公斤), 7日基準均價(元/公斤), 基準交易量(公斤), 作物代號]
  const sampleSpecs = [
    ["甘藍-初秋", 18.5, 25.0, 148200, "LA1"],
    ["甘藍-改良種", 21.0, 26.5, 42500, "LA2"],
    ["萵苣菜-大陸妹", 26.0, 35.0, 38600, "LF2"],
    ["萵苣菜-本地A菜", 29.5, 34.0, 18400, "LF1"],
    ["花椰菜-白梗", 30.0, 38.0, 34200, "FB1"],
    ["青花苔-青花菜", 42.0, 52.0, 29500, "FB2"],
    ["蘿蔔-矸仔", 14.0, 18.5, 62000, "SA1"],
    ["菠菜-圓葉", 34.0, 44.0, 24800, "LD1"],
    ["茼蒿-大葉", 38.0, 46.0, 19200, "LE1"],
    ["包心白菜-包白", 17.5, 19.0, 71000, "LC1"],
    ["青江白菜-小梗", 27.0, 28.5, 26400, "LD2"],
    ["不結球白菜-小白菜", 24.0, 25.0, 31500, "LB1"],
    ["甘薯葉-地瓜葉", 32.0, 33.5, 22300, "LM2"],
    ["蕹菜-小葉", 36.0, 30.0, 16800, "LH1"],
    ["胡瓜-黑刺", 48.0, 38.5, 28900, "FC1"],
    ["越瓜-青皮", 26.0, 25.0, 12500, "FE1"],
    ["敏豆-白仁", 68.0, 55.0, 17400, "FN1"],
    ["玉米-甜玉米", 28.0, 31.0, 41200, "FM2"],
    ["玉米筍-帶殼", 56.0, 54.0, 9800, "FM4"],
    ["番茄-黑柿", 45.0, 54.0, 39600, "FJ1"],
    ["胡蘿蔔-清洗", 22.0, 22.5, 48000, "SB2"],
    ["番石榴-珍珠芭", 34.0, 41.0, 52000, "P1"],
    ["蓮霧-黑珍珠", 92.0, 98.0, 21400, "Q1"],
    ["鳳梨-金鑽", 31.5, 34.0, 44500, "B2"],
    ["鳳梨-其他", 27.0, 29.0, 12800, "B8"],
    ["蘋果-進口", 96.0, 102.0, 36500, "X69"],
    ["洋香瓜-卡蜜拉", 118.0, 125.0, 8600, "W1"],
    ["洋香瓜-其他", 85.0, 90.0, 9400, "W9"],
    ["芒果-愛文", 108.0, 115.0, 14200, "R1"],
    ["椪柑-青皮", 28.0, 35.0, 58200, "C1"],
    ["青蔥-日蔥", 78.0, 110.0, 24000, "SE2"], // 辛香料：測試 Top 5 自動排除
    ["老薑-本土", 95.0, 125.0, 15000, "SG2"], // 辛香料：測試 Top 5 自動排除
    ["蒜頭-硬骨", 120.0, 145.0, 11000, "SF1"], // 辛香料：測試 Top 5 自動排除
    ["辣椒-朝天椒", 88.0, 115.0, 6200, "FI2"], // 辛香料：測試 Top 5 自動排除
    ["香菜-芫荽", 65.0, 95.0, 5400, "LP1"], // 辛香料：測試 Top 5 自動排除
  ];

  const rawRows = [];
  tradeDates.forEach((d, dayIdx) => {
    sampleSpecs.forEach(([cropName, latestPrice, basePrice, baseVol, cropCode], idx) => {
      const price =
        dayIdx === 0
          ? latestPrice
          : Math.max(8, basePrice * (1 + (((idx + dayIdx) % 5) - 2) * 0.025));
      const vol = Math.round(baseVol * (0.9 + ((idx + dayIdx) % 3) * 0.1));
      rawRows.push({
        TransDate: d,
        CropCode: cropCode || "",
        CropName: cropName,
        MarketName: marketName,
        Upper_Price: Number((price * 1.25).toFixed(1)),
        Middle_Price: Number(price.toFixed(1)),
        Lower_Price: Number((price * 0.78).toFixed(1)),
        Avg_Price: Number(price.toFixed(1)),
        Trans_Quantity: vol,
      });
    });
  });

  const normalized = rawRows.map(normalizeMoaRecord).filter(Boolean);
  const aggregated = aggregateRawRecordsByDateAndCrop(normalized);

  return {
    marketName,
    queriedMarketName: marketName,
    todayRoc,
    latestTradeDate: aggregated.latestTradeDate,
    isFallbackDate: aggregated.latestTradeDate !== todayRoc,
    source: "offline_preview",
    sourceLabel: "離線示範行情（非即時）",
    fetchedAt: new Date().toISOString(),
    fromCache: false,
    isDemoPreview: true,
    aggregated,
  };
}
