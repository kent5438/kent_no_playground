/**
 * 今日買菜行情與比價 - 價格運算引擎、多品種加權合併、7 日基準均價與燈號判定
 * priceCalculator.js
 */
import {
  ALIAS_TO_OFFICIAL_MAP,
  BASELINE_TRADING_DAYS,
  KG_TO_CATTY_FACTOR,
  PRICE_STATUS_THRESHOLDS,
  RETAIL_MULTIPLIER_MAX,
  RETAIL_MULTIPLIER_MIN,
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
 * 步驟 1：依「交易日期 + 主作物名稱」將多品種以交易量做加權平均合併
 * 回傳輕量結構：{ dates: string[] (由新到舊), dailyByCrop: Record<mainName, DailyEntry[]> }
 * （非常適合作為 localStorage 快取內容，體積小且保留完整 7 日計算精度）
 */
export function aggregateRawRecordsByDateAndCrop(normalizedRecords = []) {
  const dateSet = new Set();
  // Map key: `${date}__${mainName}`
  const bucketMap = new Map();

  for (const rec of normalizedRecords) {
    if (!rec || !rec.date || !rec.cropName) continue;
    const avgPrice = Number(rec.avgPrice);
    const volume = Number(rec.volume);
    if (!Number.isFinite(avgPrice) || avgPrice <= 0) continue;
    if (!Number.isFinite(volume) || volume <= 0) continue;

    const { mainName, variety } = splitCropName(rec.cropName);
    if (!mainName || mainName === "休市") continue;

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
    bucket.weightedUpperSum += (Number(rec.upperPrice) || avgPrice) * volume;
    bucket.weightedMiddleSum += (Number(rec.middlePrice) || avgPrice) * volume;
    bucket.weightedLowerSum += (Number(rec.lowerPrice) || avgPrice) * volume;
    bucket.totalVolume += volume;
    if (variety) {
      bucket.varieties.add(variety);
    }
    bucket.varietyDetails.push({
      rawName: rec.cropName,
      variety: variety || "一般",
      avgPrice: Math.round(avgPrice * 10) / 10,
      volume: Math.round(volume),
    });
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

  // 每個作物的日資料依日期由新到舊排序
  for (const mainName of Object.keys(dailyByCrop)) {
    dailyByCrop[mainName].sort((a, b) => rocDateToSortKey(b.d) - rocDateToSortKey(a.d));
  }

  return {
    dates,
    latestTradeDate: dates[0] || null,
    dailyByCrop,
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
      mainName,
      commonName,
      displayName: commonName ? `${commonName}` : mainName,
      officialName: mainName,
      latestDate: latestTradeDate,
      varieties: latestEntry.vars || [],
      varietyCount: Math.max(1, (latestEntry.vars || []).length),
      // 公斤價格
      avgPricePerKg: pricing.avgPricePerKg,
      upperPricePerKg: Math.round(latestEntry.up * 10) / 10,
      middlePricePerKg: Math.round(latestEntry.mid * 10) / 10,
      lowerPricePerKg: Math.round(latestEntry.low * 10) / 10,
      baseline7dPerKg: Math.round(baseline7dPerKg * 10) / 10,
      tradingDaysCount: recent7.length,
      // 台斤價格與合理零售區間
      wholesalePerCatty: pricing.wholesalePerCatty,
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

/**
 * 區塊 B：俗名自動轉換與即時蔬果搜尋
 * 回傳：{ query, matchedAlias, mappedOfficialNames, results }
 */
export function searchCropsWithAlias(analyzedCrops = [], rawQuery = "") {
  const query = String(rawQuery || "").trim();
  if (!query) {
    return {
      query: "",
      matchedAlias: null,
      mappedOfficialNames: [],
      results: [],
    };
  }

  const lowerQuery = query.toLowerCase();

  // 1. 先檢查完全符合或包含之台灣俗名對照表
  let matchedAlias = null;
  let mappedOfficialNames = [];

  if (ALIAS_TO_OFFICIAL_MAP[query]) {
    matchedAlias = query;
    mappedOfficialNames = [...ALIAS_TO_OFFICIAL_MAP[query]];
  } else {
    // 嘗試不分大小寫比對（例如 a菜 / A菜）
    for (const [alias, targets] of Object.entries(ALIAS_TO_OFFICIAL_MAP)) {
      if (alias.toLowerCase() === lowerQuery) {
        matchedAlias = alias;
        mappedOfficialNames = [...targets];
        break;
      }
    }
  }

  // 若非精確俗名，檢查部分俗名命中（如輸入「高麗」命中「高麗菜」）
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

  // 2. 評分篩選所有作物（支援主作物名、俗名、品種名比對）
  const scoredMatches = [];
  for (const crop of analyzedCrops) {
    let score = 0;
    const officialLower = crop.officialName.toLowerCase();
    const commonLower = (crop.commonName || "").toLowerCase();
    const varietiesJoined = (crop.varieties || []).join(" ").toLowerCase();

    // 俗名映射精準命中最高分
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

    // 直接命中正式名稱
    if (officialLower === lowerQuery) {
      score += 130;
    } else if (officialLower.includes(lowerQuery)) {
      score += 90;
    }

    // 命中俗名欄位
    if (commonLower && commonLower.includes(lowerQuery)) {
      score += 80;
    }

    // 命中品種後綴（如輸入「大陸妹」、「初秋」、「愛文」）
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

  // 只有在俗名真的跟官方名不同時，才顯示「已自動對應」提示
  const effectiveAlias =
    matchedAlias &&
    mappedOfficialNames.some((official) => official !== matchedAlias)
      ? matchedAlias
      : null;

  return {
    query,
    matchedAlias: effectiveAlias,
    mappedOfficialNames,
    results: scoredMatches.map((m) => m.crop).slice(0, 12),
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
