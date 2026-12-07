/**
 * 今日買菜行情與比價 - 價格運算引擎、多品種加權合併、7 日基準均價與燈號判定
 * priceCalculator.js
 */
import {
  ALIAS_TO_OFFICIAL_MAP,
  AUCTION_PRICE_BASIS_LABEL,
  BASELINE_TRADING_DAYS,
  FRUIT_CATEGORY_FALLBACK_RULES,
  KG_TO_CATTY_FACTOR,
  PRICE_STATUS_THRESHOLDS,
  RETAIL_MULTIPLIER_MAX,
  RETAIL_MULTIPLIER_MIN,
  VARIETY_CODE_REGISTRY,
  VARIETY_FALLBACK_NOTICE,
  getCommonNameForOfficial,
  getSeasonalCropSet,
  isFruitCrop,
  isSpiceCrop,
} from "./constants.js";

/**
 * 以 '-'（含全形 '－'、'—'）切分政府 API 的作物名稱，取出主作物名稱與品種後綴
 * 例：'甘藍-初秋' -> { mainName: '甘藍', variety: '初秋' }
 *     '萵苣菜-大陸妹' -> { mainName: '萵苣菜', variety: '大陸妹' }
 */
export function splitCropName(rawCropName = "") {
  const cleaned = String(rawCropName).trim();
  if (!cleaned) {
    return { mainName: "", variety: "" };
  }
  const parts = cleaned.split(/[-－—]/);
  const mainName = (parts[0] || "").trim();
  const variety = parts.slice(1).join("-").trim();
  return { mainName, variety };
}

/**
 * 將民國日期字串 (e.g. '115.12.03') 轉為可排序整數 (e.g. 1151203)
 */
export function rocDateToSortKey(rocDateStr = "") {
  const parts = String(rocDateStr).trim().split(".");
  if (parts.length !== 3) return 0;
  const y = parseInt(parts[0], 10) || 0;
  const m = parseInt(parts[1], 10) || 0;
  const d = parseInt(parts[2], 10) || 0;
  return y * 10000 + m * 100 + d;
}

/**
 * 公斤轉台斤與市場合理零售價區間換算
 * - 批發台斤價 = round(批發均價 * 0.6)
 * - 合理零售區間 = [round(批發台斤價 * 1.5), round(批發台斤價 * 2.0)]
 */
export function calculateCattyAndRetailRange(avgPricePerKg) {
  const safeKgPrice = Math.max(0, Number(avgPricePerKg) || 0);
  const wholesalePerCatty = Math.max(1, Math.round(safeKgPrice * KG_TO_CATTY_FACTOR));
  const retailMin = Math.max(1, Math.round(wholesalePerCatty * RETAIL_MULTIPLIER_MIN));
  const retailMax = Math.max(retailMin, Math.round(wholesalePerCatty * RETAIL_MULTIPLIER_MAX));
  return {
    avgPricePerKg: Math.round(safeKgPrice * 10) / 10,
    wholesalePerCatty,
    retailMin,
    retailMax,
  };
}

/**
 * 貴與便宜的顏色燈號判定（與近 7 日交易均價比對）
 * - <= -10%：便宜（綠色系）「便宜 X%・推薦買」
 * - >= +15%：偏貴（紅橘色系）「偏貴 X%・可觀望」
 * - -10% ~ +15%：平穩（藍灰色系）「行情平穩」
 */
export function evaluatePriceStatus(latestAvgPerKg, baseline7dPerKg) {
  if (!baseline7dPerKg || baseline7dPerKg <= 0) {
    return {
      status: "stable",
      diffPercent: 0,
      diffRounded: 0,
      badgeText: "行情平穩",
      shortTrendText: "持平",
    };
  }

  const diffPercent = ((latestAvgPerKg - baseline7dPerKg) / baseline7dPerKg) * 100;
  const diffRounded = Math.round(diffPercent);

  if (diffPercent <= PRICE_STATUS_THRESHOLDS.CHEAP_DROP_PERCENT) {
    const absPct = Math.abs(diffRounded);
    return {
      status: "cheap",
      diffPercent,
      diffRounded,
      badgeText: `便宜 ${absPct}%・推薦買`,
      shortTrendText: `-${absPct}%`,
    };
  }

  if (diffPercent >= PRICE_STATUS_THRESHOLDS.EXPENSIVE_RISE_PERCENT) {
    const absPct = Math.abs(diffRounded);
    return {
      status: "expensive",
      diffPercent,
      diffRounded,
      badgeText: `偏貴 ${absPct}%・可觀望`,
      shortTrendText: `+${absPct}%`,
    };
  }

  const sign = diffRounded > 0 ? "+" : "";
  return {
    status: "stable",
    diffPercent,
    diffRounded,
    badgeText: "行情平穩",
    shortTrendText: diffRounded === 0 ? "持平" : `${sign}${diffRounded}%`,
  };
}

/**
 * 區塊 B 核心互動：「攤商開價快算器」判定邏輯
 * - 低於合理區間下限：綠色提示「低於行情，超划算！可直接買」
 * - 落在合理區間內：藍色提示「價格合理，符合市場行情」
 * - 高於合理區間上限：紅色提示「高於合理價約 X%，建議多比一攤」
 */
export function evaluateVendorQuote(vendorPrice, retailMin, retailMax) {
  const quote = Number(vendorPrice);
  if (!Number.isFinite(quote) || quote <= 0) {
    return null;
  }

  if (quote < retailMin) {
    const savePct = Math.max(1, Math.round(((retailMin - quote) / retailMin) * 100));
    return {
      level: "bargain",
      title: "低於行情，超划算！可直接買",
      detail: `比合理區間下限（${retailMin} 元/台斤）便宜約 ${savePct}%`,
      percentDiff: -savePct,
    };
  }

  if (quote <= retailMax) {
    return {
      level: "fair",
      title: "價格合理，符合市場行情",
      detail: `落在建議市場零售區間（${retailMin} ~ ${retailMax} 元/台斤）內`,
      percentDiff: 0,
    };
  }

  const overPct = Math.max(1, Math.round(((quote - retailMax) / retailMax) * 100));
  return {
    level: "overpriced",
    title: `高於合理價約 ${overPct}%，建議多比一攤`,
    detail: `超出建議上限（${retailMax} 元/台斤）約 ${Math.round(quote - retailMax)} 元/台斤`,
    percentDiff: overPct,
  };
}

/**
 * 步驟 1：依「交易日期 + 主作物名稱」將多品種以交易量做加權平均合併，
 * 同時保留獨立「作物代號 / 作物名稱 (dailyByVariety)」以支援精準品種查詢（如鳳梨-金鑽 B2）與水果大類降級（如鳳梨-其他、蘋果-進口）。
 */
export function aggregateRawRecordsByDateAndCrop(normalizedRecords = []) {
  const dateSet = new Set();
  // Map key: `${date}__${mainName}`
  const bucketMap = new Map();
  // Map key: `${date}__${varietyKey}`
  const varietyBucketMap = new Map();

  for (const rec of normalizedRecords) {
    if (!rec || !rec.date || !rec.cropName) continue;
    const avgPrice = Number(rec.avgPrice);
    const volume = Number(rec.volume);
    if (!Number.isFinite(avgPrice) || avgPrice <= 0) continue;
    if (!Number.isFinite(volume) || volume <= 0) continue;

    const { mainName, variety } = splitCropName(rec.cropName);
    if (!mainName || mainName === "休市") continue;

    const cropCode = String(rec.cropCode || "").trim().toUpperCase();
    const upperPrice = Number(rec.upperPrice) || avgPrice;
    const middlePrice = Number(rec.middlePrice) || avgPrice;
    const lowerPrice = Number(rec.lowerPrice) || avgPrice;

    dateSet.add(rec.date);
    const key = `${rec.date}__${mainName}`;
    let bucket = bucketMap.get(key);
    if (!bucket) {
      bucket = {
        date: rec.date,
        mainName,
        weightedAvgSum: 0,
        weightedUpperSum: 0,
        weightedMiddleSum: 0,
        weightedLowerSum: 0,
        totalVolume: 0,
        varieties: new Set(),
        varietyDetails: [],
      };
      bucketMap.set(key, bucket);
    }

    bucket.weightedAvgSum += avgPrice * volume;
    bucket.weightedUpperSum += upperPrice * volume;
    bucket.weightedMiddleSum += middlePrice * volume;
    bucket.weightedLowerSum += lowerPrice * volume;
    bucket.totalVolume += volume;
    if (variety) {
      bucket.varieties.add(variety);
    }
    bucket.varietyDetails.push({
      cropCode,
      rawName: rec.cropName,
      variety: variety || "一般",
      avgPrice: Math.round(avgPrice * 10) / 10,
      volume: Math.round(volume),
    });

    // 同步記錄獨立品種（保留作物代號與上/中/下/平均價）
    const varietyKey = cropCode ? `${cropCode}::${rec.cropName}` : rec.cropName;
    const vDayKey = `${rec.date}__${varietyKey}`;
    let vBucket = varietyBucketMap.get(vDayKey);
    if (!vBucket) {
      vBucket = {
        date: rec.date,
        varietyKey,
        cropCode,
        rawName: rec.cropName,
        mainName,
        variety,
        weightedAvgSum: 0,
        weightedUpperSum: 0,
        weightedMiddleSum: 0,
        weightedLowerSum: 0,
        totalVolume: 0,
      };
      varietyBucketMap.set(vDayKey, vBucket);
    }
    vBucket.weightedAvgSum += avgPrice * volume;
    vBucket.weightedUpperSum += upperPrice * volume;
    vBucket.weightedMiddleSum += middlePrice * volume;
    vBucket.weightedLowerSum += lowerPrice * volume;
    vBucket.totalVolume += volume;
  }

  const dates = Array.from(dateSet).sort((a, b) => rocDateToSortKey(b) - rocDateToSortKey(a));
  const dailyByCrop = {};

  for (const bucket of bucketMap.values()) {
    const vol = bucket.totalVolume;
    const entry = {
      d: bucket.date,
      avg: Math.round((bucket.weightedAvgSum / vol) * 100) / 100,
      up: Math.round((bucket.weightedUpperSum / vol) * 100) / 100,
      mid: Math.round((bucket.weightedMiddleSum / vol) * 100) / 100,
      low: Math.round((bucket.weightedLowerSum / vol) * 100) / 100,
      vol: Math.round(vol * 10) / 10,
      vars: Array.from(bucket.varieties).slice(0, 8),
    };
    if (!dailyByCrop[bucket.mainName]) {
      dailyByCrop[bucket.mainName] = [];
    }
    dailyByCrop[bucket.mainName].push(entry);
  }

  for (const mainName of Object.keys(dailyByCrop)) {
    dailyByCrop[mainName].sort((a, b) => rocDateToSortKey(b.d) - rocDateToSortKey(a.d));
  }

  // 壓縮整理獨立品種日資料（每個品種最多保留近 7 個交易日，兼顧 localStorage 空間與 7 日均價計算）
  const dailyByVariety = {};
  for (const vb of varietyBucketMap.values()) {
    const vol = vb.totalVolume;
    const entry = {
      d: vb.date,
      code: vb.cropCode,
      raw: vb.rawName,
      main: vb.mainName,
      var: vb.variety,
      avg: Math.round((vb.weightedAvgSum / vol) * 100) / 100,
      up: Math.round((vb.weightedUpperSum / vol) * 100) / 100,
      mid: Math.round((vb.weightedMiddleSum / vol) * 100) / 100,
      low: Math.round((vb.weightedLowerSum / vol) * 100) / 100,
      vol: Math.round(vol * 10) / 10,
    };
    if (!dailyByVariety[vb.varietyKey]) {
      dailyByVariety[vb.varietyKey] = [];
    }
    dailyByVariety[vb.varietyKey].push(entry);
  }

  for (const vKey of Object.keys(dailyByVariety)) {
    dailyByVariety[vKey].sort((a, b) => rocDateToSortKey(b.d) - rocDateToSortKey(a.d));
    dailyByVariety[vKey] = dailyByVariety[vKey].slice(0, BASELINE_TRADING_DAYS);
  }

  return {
    dates,
    latestTradeDate: dates[0] || null,
    dailyByCrop,
    dailyByVariety,
  };
}

/**
 * 步驟 2：依據合併後的日資料，計算所有於「最新交易日」有交易的主作物完整行情分析
 * 包含：台斤換算、合理零售價區間、近 7 個交易日加權基準均價、燈號判定、俗名對應
 */
export function buildAnalyzedCrops(aggregatedData, currentMonth = new Date().getMonth() + 1) {
  const { latestTradeDate, dailyByCrop = {} } = aggregatedData || {};
  if (!latestTradeDate) return [];

  const seasonalSet = getSeasonalCropSet(currentMonth);
  const results = [];

  for (const [mainName, entries] of Object.entries(dailyByCrop)) {
    if (!entries || entries.length === 0) continue;

    // 必須在最新交易日有實際成交
    const latestEntry = entries.find((e) => e.d === latestTradeDate);
    if (!latestEntry) continue;

    // 取該作物在此市場最近 7 個有交易的交易日計算加權基準均價
    const recent7 = entries.slice(0, BASELINE_TRADING_DAYS);
    let sumWeightedPrice = 0;
    let sumVol = 0;
    for (const dayEntry of recent7) {
      sumWeightedPrice += dayEntry.avg * dayEntry.vol;
      sumVol += dayEntry.vol;
    }
    const baseline7dPerKg = sumVol > 0 ? sumWeightedPrice / sumVol : latestEntry.avg;
    const baseline7dPerCatty = Math.max(1, Math.round(baseline7dPerKg * KG_TO_CATTY_FACTOR));

    const pricing = calculateCattyAndRetailRange(latestEntry.avg);
    const statusInfo = evaluatePriceStatus(latestEntry.avg, baseline7dPerKg);
    const commonName = getCommonNameForOfficial(mainName);

    results.push({
      itemKey: mainName,
      cropCode: "",
      rawCropName: mainName,
      mainName,
      commonName,
      displayName: commonName ? `${commonName}` : mainName,
      officialName: mainName,
      latestDate: latestTradeDate,
      varieties: latestEntry.vars || [],
      varietyCount: Math.max(1, (latestEntry.vars || []).length),
      matchType: "main_crop",
      isFallbackCategory: false,
      priceBasisLabel: AUCTION_PRICE_BASIS_LABEL,
      // 公斤價格（批發市場早市拍賣價）
      avgPricePerKg: pricing.avgPricePerKg,
      upperPricePerKg: Math.round(latestEntry.up * 10) / 10,
      middlePricePerKg: Math.round(latestEntry.mid * 10) / 10,
      lowerPricePerKg: Math.round(latestEntry.low * 10) / 10,
      baseline7dPerKg: Math.round(baseline7dPerKg * 10) / 10,
      tradingDaysCount: recent7.length,
      // 台斤價格與合理零售區間
      wholesalePerCatty: pricing.wholesalePerCatty,
      upperPerCatty: Math.max(1, Math.round(latestEntry.up * KG_TO_CATTY_FACTOR)),
      middlePerCatty: Math.max(1, Math.round(latestEntry.mid * KG_TO_CATTY_FACTOR)),
      lowerPerCatty: Math.max(1, Math.round(latestEntry.low * KG_TO_CATTY_FACTOR)),
      baseline7dPerCatty,
      retailMin: pricing.retailMin,
      retailMax: pricing.retailMax,
      // 交易量（公斤）
      totalVolume: Math.round(latestEntry.vol),
      // 燈號與漲跌
      status: statusInfo.status, // 'cheap' | 'stable' | 'expensive'
      diffPercent: statusInfo.diffPercent,
      diffRounded: statusInfo.diffRounded,
      badgeText: statusInfo.badgeText,
      shortTrendText: statusInfo.shortTrendText,
      // 分類旗標
      isSeasonal: seasonalSet.has(mainName),
      isFruit: isFruitCrop(mainName),
      isSpice: isSpiceCrop(mainName),
      // 近期歷史走勢（供詳情參考）
      recentHistory: recent7.map((r) => ({
        date: r.d,
        avgPerKg: Math.round(r.avg * 10) / 10,
        catty: Math.max(1, Math.round(r.avg * KG_TO_CATTY_FACTOR)),
        vol: Math.round(r.vol),
      })),
    });
  }

  return results;
}

/**
 * 步驟 2B：依據獨立品種日資料（dailyByVariety），計算每個具備獨立作物代號／作物名稱品種的當日平均價與上／中／下價
 */
export function buildAnalyzedVarieties(aggregatedData, currentMonth = new Date().getMonth() + 1) {
  const { latestTradeDate, dailyByVariety = {} } = aggregatedData || {};
  if (!latestTradeDate) return [];

  const seasonalSet = getSeasonalCropSet(currentMonth);
  const results = [];

  for (const [varietyKey, entries] of Object.entries(dailyByVariety)) {
    if (!entries || entries.length === 0) continue;
    // 優先取最新交易日成交，若該特定品種僅在近 3 個交易日有成交也保留供精準比對
    const latestEntry = entries.find((e) => e.d === latestTradeDate) || entries[0];
    if (!latestEntry) continue;

    const recent7 = entries.slice(0, BASELINE_TRADING_DAYS);
    let sumWeightedPrice = 0;
    let sumVol = 0;
    for (const dayEntry of recent7) {
      sumWeightedPrice += dayEntry.avg * dayEntry.vol;
      sumVol += dayEntry.vol;
    }
    const baseline7dPerKg = sumVol > 0 ? sumWeightedPrice / sumVol : latestEntry.avg;
    const baseline7dPerCatty = Math.max(1, Math.round(baseline7dPerKg * KG_TO_CATTY_FACTOR));

    const pricing = calculateCattyAndRetailRange(latestEntry.avg);
    const statusInfo = evaluatePriceStatus(latestEntry.avg, baseline7dPerKg);
    const mainName = latestEntry.main || splitCropName(latestEntry.raw).mainName;
    const commonName = getCommonNameForOfficial(mainName);

    results.push({
      itemKey: `var:${varietyKey}`,
      cropCode: String(latestEntry.code || "").trim().toUpperCase(),
      rawCropName: latestEntry.raw,
      mainName,
      variety: latestEntry.var || "",
      commonName,
      displayName: latestEntry.raw,
      officialName: latestEntry.raw,
      latestDate: latestEntry.d,
      varieties: latestEntry.var ? [latestEntry.var] : [],
      varietyCount: 1,
      matchType: "exact_variety",
      isFallbackCategory: false,
      priceBasisLabel: AUCTION_PRICE_BASIS_LABEL,
      avgPricePerKg: pricing.avgPricePerKg,
      upperPricePerKg: Math.round(latestEntry.up * 10) / 10,
      middlePricePerKg: Math.round(latestEntry.mid * 10) / 10,
      lowerPricePerKg: Math.round(latestEntry.low * 10) / 10,
      baseline7dPerKg: Math.round(baseline7dPerKg * 10) / 10,
      tradingDaysCount: recent7.length,
      wholesalePerCatty: pricing.wholesalePerCatty,
      upperPerCatty: Math.max(1, Math.round(latestEntry.up * KG_TO_CATTY_FACTOR)),
      middlePerCatty: Math.max(1, Math.round(latestEntry.mid * KG_TO_CATTY_FACTOR)),
      lowerPerCatty: Math.max(1, Math.round(latestEntry.low * KG_TO_CATTY_FACTOR)),
      baseline7dPerCatty,
      retailMin: pricing.retailMin,
      retailMax: pricing.retailMax,
      totalVolume: Math.round(latestEntry.vol),
      status: statusInfo.status,
      diffPercent: statusInfo.diffPercent,
      diffRounded: statusInfo.diffRounded,
      badgeText: statusInfo.badgeText,
      shortTrendText: statusInfo.shortTrendText,
      isSeasonal: seasonalSet.has(mainName),
      isFruit: isFruitCrop(mainName),
      isSpice: isSpiceCrop(mainName),
    });
  }

  return results;
}

/**
 * 區塊 A：計算「當季前五名推薦蔬果（Top 5 Seasonal Picks）」
 * 1. 過濾當前月份當季盛產蔬果
 * 2. 排除蔥、薑、蒜、辣椒、香菜等辛香料
 * 3. 依「當日交易量大」＋「相較 7 日均價跌幅較深（CP 值最高）」綜合排序取前 5 名
 * 4. 強制保證 Top 5 至少包含 1 組水果（若前 5 名全為蔬菜，以 CP 值最高的當季水果替換第 5 名）
 */
export function selectTopSeasonalPicks(analyzedCrops = [], limit = 5) {
  const nonSpice = analyzedCrops.filter((c) => !c.isSpice && c.totalVolume >= 100);
  const seasonalCandidates = nonSpice.filter((c) => c.isSeasonal);

  // 若該市場當季清單匹配足夠，完全以當季清單排序；極端小市場不足 5 筆才以高量非辛香料遞補
  const primaryPool = seasonalCandidates.length >= limit ? seasonalCandidates : nonSpice;
  if (primaryPool.length === 0) return [];

  const maxLogVol = Math.max(
    1,
    ...nonSpice.map((c) => Math.log10(Math.max(10, c.totalVolume)))
  );

  const scoreCrop = (crop) => {
    const volScore = (Math.log10(Math.max(10, crop.totalVolume)) / maxLogVol) * 100;
    const clampedDiff = Math.max(-45, Math.min(45, crop.diffPercent));
    const discountScore = -clampedDiff;
    const statusBonus =
      crop.status === "cheap" ? 22 : crop.status === "expensive" ? -28 : 0;
    const seasonalBonus = crop.isSeasonal ? 15 : 0;
    const cpScore = discountScore * 2.1 + volScore * 0.55 + statusBonus + seasonalBonus;
    return {
      ...crop,
      cpScore: Math.round(cpScore * 10) / 10,
    };
  };

  const sortByCp = (a, b) => {
    if (b.cpScore !== a.cpScore) return b.cpScore - a.cpScore;
    return b.totalVolume - a.totalVolume;
  };

  const scoredPrimary = primaryPool.map(scoreCrop).sort(sortByCp);
  const topList = scoredPrimary.slice(0, limit);

  // 確保至少包含 1 組水果
  const hasFruit = topList.some((c) => c.isFruit);
  if (!hasFruit && limit >= 1) {
    // 優先從當季水果挑選 CP 值最高者，若當月市場無當季水果則從所有非辛香料水果挑選
    const seasonalFruits = seasonalCandidates.filter((c) => c.isFruit).map(scoreCrop).sort(sortByCp);
    const anyFruits = nonSpice.filter((c) => c.isFruit).map(scoreCrop).sort(sortByCp);
    const bestFruit = seasonalFruits[0] || anyFruits[0] || null;
    if (bestFruit) {
      if (topList.length < limit) {
        topList.push(bestFruit);
      } else {
        topList[topList.length - 1] = bestFruit;
      }
    }
  }

  return topList;
}

/** 建立水果大類降級替代結果項目，附上法定/規格提示文案與批發早市基準標註 */
function wrapAsFallbackCategoryItem(baseItem, requestedQuery, categoryLabel = "") {
  return {
    ...baseItem,
    itemKey: `fallback:${requestedQuery}:${baseItem.itemKey || baseItem.officialName}`,
    matchType: "fallback_category",
    isFallbackCategory: true,
    requestedQuery,
    fallbackCategoryLabel: categoryLabel || `${baseItem.mainName || baseItem.officialName}大類`,
    fallbackNotice: VARIETY_FALLBACK_NOTICE,
    priceBasisLabel: AUCTION_PRICE_BASIS_LABEL,
  };
}

/** 依照大類名稱清單優先尋找通用替代品種（如「鳳梨-其他」、「蘋果-進口」），無則降級至主作物大類 */
function resolveFruitFallbackCandidates({
  preferredGenericNames = [],
  mainNames = [],
  analyzedVarieties = [],
  analyzedCrops = [],
  requestedQuery = "",
  categoryLabel = "",
}) {
  const picked = [];
  const usedKeys = new Set();

  // 1. 優先精準抓取「鳳梨-其他」、「蘋果-進口」等通用大類細項
  for (const targetName of preferredGenericNames) {
    const found = analyzedVarieties.find(
      (v) =>
        v.rawCropName === targetName ||
        v.rawCropName.includes(targetName)
    );
    if (found && !usedKeys.has(found.rawCropName)) {
      usedKeys.add(found.rawCropName);
      picked.push(wrapAsFallbackCategoryItem(found, requestedQuery, categoryLabel));
    }
  }

  // 2. 若市場當日無「-其他 / -進口」獨立列，則改抓該水果主類別（如 鳳梨、蘋果、洋香瓜）
  if (picked.length === 0) {
    for (const mainName of mainNames) {
      const foundCrop = analyzedCrops.find((c) => c.officialName === mainName || c.mainName === mainName);
      if (foundCrop && !usedKeys.has(foundCrop.officialName)) {
        usedKeys.add(foundCrop.officialName);
        picked.push(wrapAsFallbackCategoryItem(foundCrop, requestedQuery, categoryLabel));
      }
    }
  }

  // 3. 若仍無（例如非產季水果或泛指「新品種水果」），從該市場現有水果中挑選最具代表性的大類通用資料（優先「其他/進口」，次優先交易量最高之當日水果）
  if (picked.length === 0) {
    const genericFruitVars = analyzedVarieties
      .filter((v) => v.isFruit && (v.rawCropName.includes("其他") || v.rawCropName.includes("進口")))
      .sort((a, b) => b.totalVolume - a.totalVolume);
    if (genericFruitVars.length > 0) {
      genericFruitVars.slice(0, 2).forEach((v) => {
        picked.push(wrapAsFallbackCategoryItem(v, requestedQuery, categoryLabel || `${v.mainName}大類`));
      });
    } else {
      const topFruits = analyzedCrops
        .filter((c) => c.isFruit)
        .sort((a, b) => b.totalVolume - a.totalVolume)
        .slice(0, 2);
      topFruits.forEach((c) => {
        picked.push(wrapAsFallbackCategoryItem(c, requestedQuery, categoryLabel || `${c.mainName}大類`));
      });
    }
  }

  return picked.slice(0, 3);
}

/**
 * 區塊 B：品種代碼精準比對 + 俗名自動轉換 + 查無品種自動降級水果大類
 * 回傳：{ query, matchedAlias, matchedVarietyRule, isFallbackMode, fallbackCategoryLabel, mappedOfficialNames, results }
 */
export function searchCropsWithAlias(analyzedCrops = [], rawQuery = "", analyzedVarieties = []) {
  const query = String(rawQuery || "").trim();
  if (!query) {
    return {
      query: "",
      matchedAlias: null,
      matchedVarietyRule: null,
      isFallbackMode: false,
      fallbackCategoryLabel: null,
      mappedOfficialNames: [],
      results: [],
    };
  }

  const lowerQuery = query.toLowerCase();
  const upperQuery = query.toUpperCase();

  // ========================================================
  // 階段 1：【品種代碼對照】先精準比對獨立作物代號 (CropCode) 或獨立品種名稱 (CropName)
  // ========================================================
  // 1A. 直接輸入作物代號（例如 "B2", "R1", "Q1", "P1"）
  const directCodeMatches = analyzedVarieties.filter(
    (v) => v.cropCode && v.cropCode === upperQuery
  );
  if (directCodeMatches.length > 0) {
    return {
      query,
      matchedAlias: null,
      matchedVarietyRule: {
        label: `作物代號 ${upperQuery}`,
        cropCode: upperQuery,
      },
      isFallbackMode: false,
      fallbackCategoryLabel: null,
      mappedOfficialNames: directCodeMatches.map((v) => v.rawCropName),
      results: directCodeMatches.slice(0, 6),
    };
  }

  // 1B. 比對 VARIETY_CODE_REGISTRY（例如「金鑽鳳梨」、「鳳梨-金鑽」、「哈密瓜-卡蜜拉」、「芒果-愛文」）
  const matchedRegistry = VARIETY_CODE_REGISTRY.find((rule) =>
    rule.keywords.some((kw) => {
      const kwLower = kw.toLowerCase();
      return lowerQuery === kwLower || lowerQuery.includes(kwLower) || (lowerQuery.length >= 2 && kwLower.includes(lowerQuery) && lowerQuery !== rule.mainName.toLowerCase());
    })
  );

  if (matchedRegistry) {
    const exactVarietyMatches = analyzedVarieties.filter((v) => {
      const codeHit =
        v.cropCode &&
        matchedRegistry.cropCodes.some((code) => v.cropCode === code.toUpperCase());
      const nameHit = matchedRegistry.cropNamePatterns.some((pat) =>
        v.rawCropName.includes(pat)
      );
      // 針對卡蜜拉等可能無專屬代碼的品種，優先要求名稱命中，避免誤配到其他 W1 品種
      if (matchedRegistry.id === "melon_kamila") {
        return nameHit;
      }
      return codeHit || nameHit;
    });

    if (exactVarietyMatches.length > 0) {
      // 優先排序：名稱＋代碼雙命中 > 代碼命中 > 名稱命中 > 交易量高
      const sortedExact = [...exactVarietyMatches]
        .map((v) => ({
          ...v,
          displayName: matchedRegistry.displayName || v.rawCropName,
          matchedByCode: Boolean(
            v.cropCode && matchedRegistry.cropCodes.includes(v.cropCode)
          ),
          matchType: "exact_variety",
          isFallbackCategory: false,
          priceBasisLabel: AUCTION_PRICE_BASIS_LABEL,
        }))
        .sort((a, b) => (b.matchedByCode ? 1 : 0) - (a.matchedByCode ? 1 : 0) || b.totalVolume - a.totalVolume);

      return {
        query,
        matchedAlias: null,
        matchedVarietyRule: {
          label: `${matchedRegistry.displayName}${sortedExact[0].cropCode ? `（代號 ${sortedExact[0].cropCode}）` : ""}`,
          cropCode: sortedExact[0].cropCode || matchedRegistry.cropCodes[0] || "",
        },
        isFallbackMode: false,
        fallbackCategoryLabel: null,
        mappedOfficialNames: sortedExact.map((v) => v.rawCropName),
        results: sortedExact.slice(0, 6),
      };
    }

    // 該獨立品種今日無成交（例如非產季或尚無獨立代碼）→ 立即降級抓取該水果大類通用資料
    const fallbackItems = resolveFruitFallbackCandidates({
      preferredGenericNames: matchedRegistry.fallbackCropNames,
      mainNames: [matchedRegistry.fallbackMainName || matchedRegistry.mainName],
      analyzedVarieties,
      analyzedCrops,
      requestedQuery: query,
      categoryLabel: `${matchedRegistry.mainName}大類`,
    });

    if (fallbackItems.length > 0) {
      return {
        query,
        matchedAlias: null,
        matchedVarietyRule: null,
        isFallbackMode: true,
        fallbackCategoryLabel: `${matchedRegistry.mainName}大類`,
        mappedOfficialNames: fallbackItems.map((i) => i.rawCropName || i.officialName),
        results: fallbackItems,
      };
    }
  }

  // 1C. 直接精準比對 API 回傳之完整「主作物-品種」名稱（例如使用者輸入「鳳梨-金鑽」、「鳳梨-其他」、「蘋果-進口」）
  if (query.includes("-") || query.includes("－")) {
    const normalizedDash = query.replace(/－/g, "-");
    const exactRawMatches = analyzedVarieties.filter(
      (v) => v.rawCropName === normalizedDash || v.rawCropName.includes(normalizedDash)
    );
    if (exactRawMatches.length > 0) {
      return {
        query,
        matchedAlias: null,
        matchedVarietyRule: {
          label: `${exactRawMatches[0].rawCropName}${exactRawMatches[0].cropCode ? `（代號 ${exactRawMatches[0].cropCode}）` : ""}`,
          cropCode: exactRawMatches[0].cropCode || "",
        },
        isFallbackMode: false,
        fallbackCategoryLabel: null,
        mappedOfficialNames: exactRawMatches.map((v) => v.rawCropName),
        results: exactRawMatches.slice(0, 6),
      };
    }
  }

  // ========================================================
  // 階段 2：既有台灣俗名轉換與主作物／品種比對
  // ========================================================
  let matchedAlias = null;
  let mappedOfficialNames = [];

  if (ALIAS_TO_OFFICIAL_MAP[query]) {
    matchedAlias = query;
    mappedOfficialNames = [...ALIAS_TO_OFFICIAL_MAP[query]];
  } else {
    for (const [alias, targets] of Object.entries(ALIAS_TO_OFFICIAL_MAP)) {
      if (alias.toLowerCase() === lowerQuery) {
        matchedAlias = alias;
        mappedOfficialNames = [...targets];
        break;
      }
    }
  }

  if (!matchedAlias && query.length >= 2) {
    const partialTargets = new Set();
    for (const [alias, targets] of Object.entries(ALIAS_TO_OFFICIAL_MAP)) {
      if (alias.toLowerCase().includes(lowerQuery)) {
        if (!matchedAlias) matchedAlias = alias;
        targets.forEach((t) => partialTargets.add(t));
      }
    }
    if (partialTargets.size > 0) {
      mappedOfficialNames = Array.from(partialTargets);
    }
  }

  // 先檢查是否精準命中單一品種名稱（例如直接輸入某個存在於市場的品種後綴）
  const matchedSpecificVarieties = analyzedVarieties.filter(
    (v) =>
      v.rawCropName.toLowerCase() === lowerQuery ||
      (v.variety && v.variety.toLowerCase() === lowerQuery)
  );
  if (matchedSpecificVarieties.length > 0 && !ALIAS_TO_OFFICIAL_MAP[query]) {
    const sortedVars = [...matchedSpecificVarieties].sort((a, b) => b.totalVolume - a.totalVolume);
    return {
      query,
      matchedAlias: null,
      matchedVarietyRule: {
        label: `${sortedVars[0].rawCropName}${sortedVars[0].cropCode ? `（代號 ${sortedVars[0].cropCode}）` : ""}`,
        cropCode: sortedVars[0].cropCode || "",
      },
      isFallbackMode: false,
      fallbackCategoryLabel: null,
      mappedOfficialNames: sortedVars.map((v) => v.rawCropName),
      results: sortedVars.slice(0, 6),
    };
  }

  // 評分篩選所有主作物
  const scoredMatches = [];
  for (const crop of analyzedCrops) {
    let score = 0;
    const officialLower = crop.officialName.toLowerCase();
    const commonLower = (crop.commonName || "").toLowerCase();
    const varietiesJoined = (crop.varieties || []).join(" ").toLowerCase();

    if (mappedOfficialNames.length > 0) {
      if (mappedOfficialNames.some((t) => crop.officialName === t)) {
        score += 120;
      } else if (
        mappedOfficialNames.some(
          (t) =>
            crop.officialName.includes(t) ||
            varietiesJoined.includes(t.toLowerCase())
        )
      ) {
        score += 85;
      }
    }

    if (officialLower === lowerQuery) {
      score += 130;
    } else if (officialLower.includes(lowerQuery)) {
      score += 90;
    }

    if (commonLower && commonLower.includes(lowerQuery)) {
      score += 80;
    }

    if (varietiesJoined && varietiesJoined.includes(lowerQuery)) {
      score += 75;
    }

    if (score > 0) {
      scoredMatches.push({ crop, score });
    }
  }

  scoredMatches.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return b.crop.totalVolume - a.crop.totalVolume;
  });

  if (scoredMatches.length > 0) {
    const effectiveAlias =
      matchedAlias &&
      mappedOfficialNames.some((official) => official !== matchedAlias)
        ? matchedAlias
        : null;

    return {
      query,
      matchedAlias: effectiveAlias,
      matchedVarietyRule: null,
      isFallbackMode: false,
      fallbackCategoryLabel: null,
      mappedOfficialNames,
      results: scoredMatches.map((m) => m.crop).slice(0, 12),
    };
  }

  // ========================================================
  // 階段 3：【查無品種的降級處理】
  // 搜尋新興品種、進口細分品種，或 API 中無獨立代號的品項（包含「新品種水果」）
  // → 自動降級抓取該水果大類的通用資料（如「鳳梨-其他」或「蘋果-進口」）
  // ========================================================
  const matchedFallbackRule = FRUIT_CATEGORY_FALLBACK_RULES.find((rule) =>
    rule.triggers.some((t) => lowerQuery.includes(t.toLowerCase()) || t.toLowerCase().includes(lowerQuery))
  );

  if (matchedFallbackRule) {
    const fallbackItems = resolveFruitFallbackCandidates({
      preferredGenericNames: matchedFallbackRule.preferredGenericNames,
      mainNames: matchedFallbackRule.mainNames,
      analyzedVarieties,
      analyzedCrops,
      requestedQuery: query,
      categoryLabel: matchedFallbackRule.categoryLabel,
    });

    if (fallbackItems.length > 0) {
      return {
        query,
        matchedAlias: null,
        matchedVarietyRule: null,
        isFallbackMode: true,
        fallbackCategoryLabel: matchedFallbackRule.categoryLabel,
        mappedOfficialNames: fallbackItems.map((i) => i.rawCropName || i.officialName),
        results: fallbackItems,
      };
    }
  }

  // 若輸入看起來像新品種/進口品種或包含水果關鍵字但不在上方列表，也自動提供水果大類通用批發參考
  const looksLikeEmergingVariety =
    query.includes("新品") ||
    query.includes("進口") ||
    query.includes("品種") ||
    query.includes("果") ||
    query.includes("莓") ||
    query.includes("瓜") ||
    query.includes("桃") ||
    query.includes("柑");

  if (looksLikeEmergingVariety) {
    const fallbackItems = resolveFruitFallbackCandidates({
      preferredGenericNames: ["鳳梨-其他", "蘋果-進口"],
      mainNames: ["鳳梨", "蘋果", "番石榴", "蓮霧"],
      analyzedVarieties,
      analyzedCrops,
      requestedQuery: query,
      categoryLabel: "水果大類通用參考",
    });
    if (fallbackItems.length > 0) {
      return {
        query,
        matchedAlias: null,
        matchedVarietyRule: null,
        isFallbackMode: true,
        fallbackCategoryLabel: "水果大類通用參考",
        mappedOfficialNames: fallbackItems.map((i) => i.rawCropName || i.officialName),
        results: fallbackItems,
      };
    }
  }

  return {
    query,
    matchedAlias: null,
    matchedVarietyRule: null,
    isFallbackMode: false,
    fallbackCategoryLabel: null,
    mappedOfficialNames,
    results: [],
  };
}

/**
 * 區塊 C：計算今日採買清單的預估市場總花費區間（支援全部與未買統計）
 */
export function calculateShoppingListTotals(items = []) {
  let totalMin = 0;
  let totalMax = 0;
  let remainingMin = 0;
  let remainingMax = 0;
  let checkedCount = 0;

  for (const item of items) {
    const qty = Math.max(0.5, Number(item.qty) || 1);
    const itemMin = Math.round((Number(item.retailMin) || 0) * qty);
    const itemMax = Math.round((Number(item.retailMax) || 0) * qty);
    totalMin += itemMin;
    totalMax += itemMax;
    if (item.checked) {
      checkedCount += 1;
    } else {
      remainingMin += itemMin;
      remainingMax += itemMax;
    }
  }

  return {
    count: items.length,
    checkedCount,
    remainingCount: items.length - checkedCount,
    totalMin,
    totalMax,
    remainingMin,
    remainingMax,
  };
}
