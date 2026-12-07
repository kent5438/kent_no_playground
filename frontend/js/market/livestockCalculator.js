/**
 * 肉類、家禽與雞蛋行情查詢 - 單位防呆換算、近 7/30 日均價、綠黃紅價位燈號與預算清單轉換
 * livestockCalculator.js
 *
 * 關鍵防呆規則：
 * 1. 毛豬 API 原始單位為「元／公斤（活體毛重）」→ 提供元/公斤與換算每台斤（× 0.6）切換／並列，並加註「活體拍賣價（非分切零售價）」
 * 2. 家禽與雞蛋 API 原始單位為「元／台斤」→ 直接依原單位顯示，嚴禁重複乘以 0.6！
 * 3. 畜產都市零售價格（ID 615）依其「單位」欄位判定：僅當為「元/公斤」時才換算每台斤（× 0.6）
 */
import {
  KG_TO_CATTY_FACTOR,
  LIVESTOCK_CUT_ESTIMATE_NOTICE,
  LIVESTOCK_LIGHT_THRESHOLDS,
  PORK_MARKETS,
  PRIORITY_PORK_MARKETS,
  RETAIL_CUT_SPECS,
} from "./livestockConstants.js";

function round1(n) {
  return Math.round((Number(n) || 0) * 10) / 10;
}

/**
 * 計算價位燈號（相較近 7 日或近 30 日平均價）
 * - green (low)：<= -4%（低於均價・推薦採買）
 * - yellow (normal)：-4% ~ +5%（行情平穩）
 * - red (high)：>= +5%（偏高・建議比價）
 */
export function evaluateLivestockPriceLight(latestPrice, avg7d, avg30d) {
  const baseline = avg30d && avg30d > 0 ? avg30d : avg7d;
  const baselineLabel = avg30d && avg30d > 0 ? "近 30 日均價" : "近 7 日均價";
  if (!baseline || baseline <= 0 || !latestPrice) {
    return {
      light: "yellow",
      diffPercent: 0,
      diffRounded: 0,
      baselinePrice: latestPrice || 0,
      baselineLabel,
      badgeText: "行情平穩",
      shortTrendText: "持平",
    };
  }

  const diffPercent = ((latestPrice - baseline) / baseline) * 100;
  const diffRounded = Math.round(diffPercent * 10) / 10;

  if (diffPercent <= LIVESTOCK_LIGHT_THRESHOLDS.LOW_DROP_PERCENT) {
    return {
      light: "green",
      diffPercent,
      diffRounded,
      baselinePrice: round1(baseline),
      baselineLabel,
      badgeText: `低於均價 ${Math.abs(Math.round(diffPercent))}%・推薦買`,
      shortTrendText: `${diffRounded}%`,
    };
  }

  if (diffPercent >= LIVESTOCK_LIGHT_THRESHOLDS.HIGH_RISE_PERCENT) {
    return {
      light: "red",
      diffPercent,
      diffRounded,
      baselinePrice: round1(baseline),
      baselineLabel,
      badgeText: `偏高 +${Math.round(diffPercent)}%・建議比價`,
      shortTrendText: `+${diffRounded}%`,
    };
  }

  const sign = diffRounded > 0 ? "+" : "";
  return {
    light: "yellow",
    diffPercent,
    diffRounded,
    baselinePrice: round1(baseline),
    baselineLabel,
    badgeText: "行情平穩",
    shortTrendText: diffRounded === 0 ? "持平" : `${sign}${diffRounded}%`,
  };
}

/** 計算數值陣列平均（取前 limit 筆有效交易日） */
function calcMean(values = [], limit = 7) {
  const valid = values.filter((v) => Number.isFinite(v) && v > 0).slice(0, limit);
  if (valid.length === 0) return null;
  return round1(valid.reduce((a, b) => a + b, 0) / valid.length);
}

/**
 * 分析單一肉品市場的毛豬活體行情（元/公斤 ＋ 換算元/台斤 × 0.6）
 */
function analyzeSinglePorkMarket(marketName, marketRecords = []) {
  if (!marketRecords.length) return null;
  const sorted = [...marketRecords].sort((a, b) => b.sortKey - a.sortKey);
  const latest = sorted[0];
  const pricesKg = sorted.map((r) => r.avgPricePerKg);
  const avg7dPerKg = calcMean(pricesKg, 7);
  const avg30dPerKg = sorted.length >= 10 ? calcMean(pricesKg, 30) : null;

  // 防呆換算：毛豬 API 為「元/公斤（活體毛重）」，換算台斤必乘以 0.6
  const avgPricePerKg = round1(latest.avgPricePerKg);
  const avgPricePerCatty = round1(latest.avgPricePerKg * KG_TO_CATTY_FACTOR);
  const avg7dPerCatty = avg7dPerKg ? round1(avg7dPerKg * KG_TO_CATTY_FACTOR) : avgPricePerCatty;
  const avg30dPerCatty = avg30dPerKg ? round1(avg30dPerKg * KG_TO_CATTY_FACTOR) : null;

  const lightInfo = evaluateLivestockPriceLight(avgPricePerKg, avg7dPerKg, avg30dPerKg);

  return {
    marketName,
    latestDate: latest.date,
    headCount: latest.headCount,
    avgWeightKg: latest.avgWeightKg,
    unitGuard: "per_kg_live",
    liveNoticeTag: "活體拍賣價（非分切零售價）",
    avgPricePerKg,
    avgPricePerCatty,
    avg7dPerKg,
    avg7dPerCatty,
    avg30dPerKg,
    avg30dPerCatty,
    tradingDaysCount: Math.min(30, sorted.length),
    light: lightInfo.light,
    badgeText: lightInfo.badgeText,
    shortTrendText: lightInfo.shortTrendText,
    baselineLabel: lightInfo.baselineLabel,
  };
}

/**
 * 彙整全臺毛豬行情（含優先顯示之新竹縣、新北市肉品市場與可切換清單）
 */
export function buildPorkAnalysis(porkRecords = [], selectedMarket = "新竹縣肉品市場") {
  const byMarket = new Map();
  for (const r of porkRecords) {
    if (!r || !r.marketName) continue;
    if (!byMarket.has(r.marketName)) {
      byMarket.set(r.marketName, []);
    }
    byMarket.get(r.marketName).push(r);
  }

  const allAnalyzed = [];
  for (const [mName, recs] of byMarket.entries()) {
    const item = analyzeSinglePorkMarket(mName, recs);
    if (item) allAnalyzed.push(item);
  }

  // 優先市場卡片（新竹縣肉品市場 & 新北市肉品市場）
  const priorityCards = PRIORITY_PORK_MARKETS.map(
    (name) => allAnalyzed.find((a) => a.marketName === name) || null
  ).filter(Boolean);

  // 目前下拉選單選中之市場
  const selectedMarketData =
    allAnalyzed.find((a) => a.marketName === selectedMarket) ||
    priorityCards[0] ||
    allAnalyzed[0] ||
    null;

  // 取得全臺所有可選市場清單（合併靜態列表與 API 實際回傳）
  const availableMarketNames = new Set(PORK_MARKETS.map((m) => m.value));
  allAnalyzed.forEach((a) => availableMarketNames.add(a.marketName));

  // 全臺平均活體毛豬每公斤價（供資料集 615 無即時連線時推算傳統市場分切參考）
  const latestAvgKgAll =
    allAnalyzed.length > 0
      ? round1(allAnalyzed.reduce((acc, m) => acc + m.avgPricePerKg, 0) / allAnalyzed.length)
      : 94.5;

  return {
    priorityCards,
    selectedMarketData,
    allMarkets: allAnalyzed,
    availableMarketNames: Array.from(availableMarketNames),
    nationalAvgPerKg: latestAvgKgAll,
  };
}

/**
 * 彙整家禽與雞蛋行情（嚴格防呆：原始單位為「元／台斤」，絕不重複乘以 0.6！）
 */
export function buildPoultryAndEggsAnalysis({
  boiledEggsRecords = [],
  redFeatherRecords = [],
  blackFeatherRecords = [],
}) {
  const items = [];

  // 1. 雞蛋行情（大運輸批發價 / 產地價，原始單位：元/台斤）
  const eggValid = boiledEggsRecords.filter((r) => r.eggWholesale || r.eggProducer);
  if (eggValid.length > 0) {
    const latest = eggValid[0];
    const mainPrice = latest.eggWholesale || latest.eggProducer;
    const series = eggValid.map((r) => r.eggWholesale || r.eggProducer);
    const avg7d = calcMean(series, 7);
    const avg30d = series.length >= 10 ? calcMean(series, 30) : null;
    const lightInfo = evaluateLivestockPriceLight(mainPrice, avg7d, avg30d);

    // 傳統市場雞蛋零售參考：批發價 + 8 ~ +16 元/台斤
    const retailMin = Math.round(mainPrice + 6);
    const retailMax = Math.round(mainPrice + 15);

    items.push({
      id: "egg_standard",
      cartKey: "livestock:egg_standard",
      name: "雞蛋（白殼蛋）",
      category: "雞蛋行情",
      icon: "egg",
      latestDate: latest.date,
      unitGuard: "native_catty",
      unitLabel: "元/台斤",
      unitGuardNote: "原始單位即為元／台斤（未重複 × 0.6）",
      primaryLabel: latest.eggWholesale ? "批發／大運輸價" : "產地價",
      primaryPricePerCatty: round1(mainPrice),
      secondaryMetrics: [
        latest.eggProducer ? { label: "產地價", value: `${round1(latest.eggProducer)} 元/台斤` } : null,
        latest.eggWholesale ? { label: "批發價", value: `${round1(latest.eggWholesale)} 元/台斤` } : null,
      ].filter(Boolean),
      avg7dPerCatty: avg7d,
      avg30dPerCatty: avg30d,
      retailMin,
      retailMax,
      light: lightInfo.light,
      badgeText: lightInfo.badgeText,
      shortTrendText: lightInfo.shortTrendText,
      baselineLabel: lightInfo.baselineLabel,
    });
  }

  // 2. 白肉雞（原始單位：元/台斤）
  const broilerValid = boiledEggsRecords.filter(
    (r) => r.broiler2kgUp || r.broiler175 || r.broilerStoreKp
  );
  if (broilerValid.length > 0) {
    const latest = broilerValid[0];
    const mainPrice = latest.broiler2kgUp || latest.broiler175 || latest.broilerStoreKp;
    const series = broilerValid.map((r) => r.broiler2kgUp || r.broiler175 || r.broilerStoreKp);
    const avg7d = calcMean(series, 7);
    const avg30d = series.length >= 10 ? calcMean(series, 30) : null;
    const lightInfo = evaluateLivestockPriceLight(mainPrice, avg7d, avg30d);

    // 活體毛雞台斤價換算傳統市場去骨／切塊肉雞零售參考區間（約 2.2 ~ 2.9 倍）
    const retailMin = Math.round(mainPrice * 2.2);
    const retailMax = Math.round(mainPrice * 2.9);

    items.push({
      id: "poultry_broiler",
      cartKey: "livestock:poultry_broiler",
      name: "白肉雞（產地毛雞）",
      category: "家禽行情",
      icon: "drumstick",
      latestDate: latest.date,
      unitGuard: "native_catty",
      unitLabel: "元/台斤",
      unitGuardNote: "原始單位即為元／台斤（未重複 × 0.6）",
      primaryLabel: "2.0kg 以上產地價",
      primaryPricePerCatty: round1(mainPrice),
      secondaryMetrics: [
        latest.broiler175 ? { label: "1.75–1.95kg", value: `${round1(latest.broiler175)} 元/台斤` } : null,
        latest.broilerStoreKp ? { label: "門市價(高屏)", value: `${round1(latest.broilerStoreKp)} 元/台斤` } : null,
      ].filter(Boolean),
      avg7dPerCatty: avg7d,
      avg30dPerCatty: avg30d,
      retailMin,
      retailMax,
      light: lightInfo.light,
      badgeText: lightInfo.badgeText,
      shortTrendText: lightInfo.shortTrendText,
      baselineLabel: lightInfo.baselineLabel,
    });
  }

  // 3. 紅羽土雞（原始單位：元/台斤）
  if (redFeatherRecords.length > 0) {
    const latest = redFeatherRecords[0];
    const mainPrice = latest.avgPricePerCatty;
    const series = redFeatherRecords.map((r) => r.avgPricePerCatty);
    const avg7d = calcMean(series, 7);
    const avg30d = series.length >= 10 ? calcMean(series, 30) : null;
    const lightInfo = evaluateLivestockPriceLight(mainPrice, avg7d, avg30d);

    const retailMin = Math.round(mainPrice * 2.1);
    const retailMax = Math.round(mainPrice * 2.75);

    items.push({
      id: "poultry_red_feather",
      cartKey: "livestock:poultry_red_feather",
      name: "紅羽土雞（仿土雞）",
      category: "家禽行情",
      icon: "bird",
      latestDate: latest.date,
      unitGuard: "native_catty",
      unitLabel: "元/台斤",
      unitGuardNote: "原始單位即為元／台斤（未重複 × 0.6）",
      primaryLabel: "全臺各區產地均價",
      primaryPricePerCatty: round1(mainPrice),
      secondaryMetrics: [
        latest.northMale || latest.northFemale
          ? {
              label: "北區公/母",
              value: `${latest.northMale ?? "--"} / ${latest.northFemale ?? "--"}`,
            }
          : null,
        latest.centralMale || latest.centralFemale
          ? {
              label: "中區公/母",
              value: `${latest.centralMale ?? "--"} / ${latest.centralFemale ?? "--"}`,
            }
          : null,
      ].filter(Boolean),
      avg7dPerCatty: avg7d,
      avg30dPerCatty: avg30d,
      retailMin,
      retailMax,
      light: lightInfo.light,
      badgeText: lightInfo.badgeText,
      shortTrendText: lightInfo.shortTrendText,
      baselineLabel: lightInfo.baselineLabel,
    });
  }

  // 4. 黑羽土雞（原始單位：元/台斤）
  if (blackFeatherRecords.length > 0) {
    const latest = blackFeatherRecords[0];
    const mainPrice = latest.avgPricePerCatty;
    const series = blackFeatherRecords.map((r) => r.avgPricePerCatty);
    const avg7d = calcMean(series, 7);
    const avg30d = series.length >= 10 ? calcMean(series, 30) : null;
    const lightInfo = evaluateLivestockPriceLight(mainPrice, avg7d, avg30d);

    const retailMin = Math.round(mainPrice * 2.15);
    const retailMax = Math.round(mainPrice * 2.8);

    items.push({
      id: "poultry_black_feather",
      cartKey: "livestock:poultry_black_feather",
      name: "黑羽土雞（舍飼）",
      category: "家禽行情",
      icon: "bird",
      latestDate: latest.date,
      unitGuard: "native_catty",
      unitLabel: "元/台斤",
      unitGuardNote: "原始單位即為元／台斤（未重複 × 0.6）",
      primaryLabel: "產地均價",
      primaryPricePerCatty: round1(mainPrice),
      secondaryMetrics: [
        latest.southMale ? { label: "公雞", value: `${round1(latest.southMale)} 元/台斤` } : null,
        latest.southFemale ? { label: "母雞", value: `${round1(latest.southFemale)} 元/台斤` } : null,
      ].filter(Boolean),
      avg7dPerCatty: avg7d,
      avg30dPerCatty: avg30d,
      retailMin,
      retailMax,
      light: lightInfo.light,
      badgeText: lightInfo.badgeText,
      shortTrendText: lightInfo.shortTrendText,
      baselineLabel: lightInfo.baselineLabel,
    });
  }

  return items;
}

/**
 * 彙整傳統市場常見與細分切部位零售參考價（結合農業部資料集 ID 615 與當日毛豬／家禽批發動態換算）
 */
export function buildRetailCutsAnalysis(
  retail615Records = [],
  nationalPorkAvgPerKg = 94.5,
  poultryItems = []
) {
  const hasLive615 = retail615Records.length > 0;
  const latest615Period = retail615Records[0]?.period || null;

  const nativeChickenRef =
    poultryItems.find((p) => p.id === "poultry_red_feather")?.primaryPricePerCatty ||
    poultryItems.find((p) => p.id === "poultry_broiler")?.primaryPricePerCatty ||
    0;

  const cuts = RETAIL_CUT_SPECS.map((spec) => {
    const matched = retail615Records.find((r) =>
      spec.matchKeywords.some((kw) => r.itemName.includes(kw))
    );

    if (matched) {
      const isKgUnit = matched.unit.includes("公斤") || matched.unit.toLowerCase().includes("kg");
      const perCatty = isKgUnit
        ? Math.round(matched.value * KG_TO_CATTY_FACTOR)
        : Math.round(matched.value);
      const perKg = isKgUnit
        ? Math.round(matched.value)
        : Math.round(matched.value / KG_TO_CATTY_FACTOR);
      const retailMin = Math.max(1, Math.round(perCatty * 0.92));
      const retailMax = Math.max(retailMin, Math.round(perCatty * 1.08));

      return {
        id: spec.id,
        cartKey: `livestock_cut:${spec.id}`,
        name: spec.name,
        category: spec.category,
        featured: Boolean(spec.featured),
        searchAliases: spec.searchAliases || [],
        note: spec.note,
        sourceType: "moa_615",
        sourceLabel: `農業部 ID 615（${matched.period || "最新"}）`,
        officialItemName: matched.itemName,
        estimateNotice: "",
        retailMin,
        retailMax,
        refPricePerCatty: perCatty,
        refPricePerKg: perKg,
      };
    }

    // 依據當日毛豬活體均價或當日家禽批發均價動態推估合理零售區間
    let retailMin = spec.fallbackCattyRange[0];
    let retailMax = spec.fallbackCattyRange[1];
    let dynamicSourceLabel = "傳統市場參考區間（ID 615 預留介面）";

    if (spec.porkLiveToCattyRange && nationalPorkAvgPerKg > 0) {
      retailMin = Math.round(nationalPorkAvgPerKg * spec.porkLiveToCattyRange[0]);
      retailMax = Math.round(nationalPorkAvgPerKg * spec.porkLiveToCattyRange[1]);
      dynamicSourceLabel = `依今日毛豬活體均價（${round1(nationalPorkAvgPerKg)} 元/kg）動態換算`;
    } else if (spec.poultryCattyMultiplier && nativeChickenRef > 0) {
      retailMin = Math.round(nativeChickenRef * spec.poultryCattyMultiplier[0]);
      retailMax = Math.round(nativeChickenRef * spec.poultryCattyMultiplier[1]);
      dynamicSourceLabel = `依今日家禽產地均價（${round1(nativeChickenRef)} 元/台斤）動態換算`;
    }
    const midCatty = Math.round((retailMin + retailMax) / 2);

    return {
      id: spec.id,
      cartKey: `livestock_cut:${spec.id}`,
      name: spec.name,
      category: spec.category,
      featured: Boolean(spec.featured),
      searchAliases: spec.searchAliases || [],
      note: spec.note,
      sourceType: "estimated_from_wholesale",
      sourceLabel: dynamicSourceLabel,
      officialItemName: "",
      estimateNotice: LIVESTOCK_CUT_ESTIMATE_NOTICE,
      retailMin,
      retailMax,
      refPricePerCatty: midCatty,
      refPricePerKg: Math.round(midCatty / KG_TO_CATTY_FACTOR),
    };
  });

  return {
    hasLive615,
    latest615Period,
    cuts,
    featuredCuts: cuts.filter((c) => c.featured),
  };
}

/**
 * 肉類、家禽與雞蛋即時搜尋引擎（支援台灣肉攤俗名、細分切部位如「梅花排 / 梅花排骨」與查無部位自動降級）
 */
export function searchLivestockItems({
  query = "",
  poultryItems = [],
  retailCuts = [],
  porkAnalysis = null,
}) {
  const q = String(query || "").trim();
  if (!q) {
    return { query: "", isFallback: false, fallbackNote: "", results: [] };
  }
  const qLower = q.toLowerCase();
  const scored = [];

  // 1. 搜尋家禽與雞蛋即時 API 品項（原單位：元/台斤）
  const poultryAliasMap = {
    egg_standard: ["雞蛋", "蛋", "白蛋", "白殼蛋", "洗選蛋", "散裝蛋", "紅蛋", "土雞蛋", "蛋價"],
    poultry_broiler: ["白肉雞", "肉雞", "毛雞", "雞肉", "雞", "炸雞", "雞腿"],
    poultry_red_feather: ["紅羽土雞", "紅羽", "土雞", "仿土雞", "雞肉", "雞"],
    poultry_black_feather: ["黑羽土雞", "黑羽", "土雞", "烏骨雞", "放山雞", "雞肉", "雞"],
  };

  for (const p of poultryItems) {
    let score = 0;
    const nameL = p.name.toLowerCase();
    const catL = (p.category || "").toLowerCase();
    const aliases = poultryAliasMap[p.id] || [];

    if (nameL === qLower) score += 140;
    else if (nameL.includes(qLower)) score += 100;
    if (aliases.some((a) => a.toLowerCase() === qLower)) score += 130;
    else if (aliases.some((a) => a.toLowerCase().includes(qLower) || qLower.includes(a.toLowerCase()))) score += 78;
    if (catL.includes(qLower)) score += 50;

    if (score > 0) {
      scored.push({
        score,
        item: {
          resultType: "poultry_egg",
          cartKey: p.cartKey,
          name: p.name,
          category: p.category,
          latestDate: p.latestDate,
          primaryLabel: p.primaryLabel,
          primaryPriceText: `${p.primaryPricePerCatty} 元/台斤`,
          unitBadge: p.unitGuardNote,
          retailMin: p.retailMin,
          retailMax: p.retailMax,
          light: p.light,
          badgeText: p.badgeText,
          note: p.secondaryMetrics?.map((m) => `${m.label} ${m.value}`).join(" · ") || p.unitGuardNote,
          sourceLabel: `農業部即時家禽／雞蛋 API（${p.latestDate}）`,
          estimateNotice: "",
          wholesalePerCatty: Math.round(p.primaryPricePerCatty),
        },
      });
    }
  }

  // 2. 搜尋傳統市場豬／雞／牛分切部位（涵蓋梅花排骨、子排、松阪豬、五花肉、里肌肉、雞腿、雞胸、牛肉等）
  for (const cut of retailCuts) {
    let score = 0;
    const nameL = cut.name.toLowerCase();
    const catL = (cut.category || "").toLowerCase();
    const noteL = (cut.note || "").toLowerCase();
    const aliases = cut.searchAliases || [];

    if (nameL === qLower) score += 145;
    else if (nameL.includes(qLower)) score += 110;

    if (aliases.some((a) => a.toLowerCase() === qLower)) {
      score += 135;
    } else if (aliases.some((a) => a.toLowerCase().includes(qLower))) {
      score += 95;
    } else if (aliases.some((a) => qLower.includes(a.toLowerCase()) && a.length >= 2)) {
      score += 85;
    }

    if (catL.includes(qLower)) score += 45;
    if (noteL.includes(qLower)) score += 30;

    if (score > 0) {
      scored.push({
        score,
        item: {
          resultType: "retail_cut",
          cartKey: cut.cartKey,
          name: cut.name,
          category: cut.category,
          latestDate: "",
          primaryLabel: "傳統市場分切參考",
          primaryPriceText: `${cut.retailMin} ~ ${cut.retailMax} 元/台斤`,
          unitBadge: `約 ${cut.refPricePerKg} 元/公斤`,
          retailMin: cut.retailMin,
          retailMax: cut.retailMax,
          light: "yellow",
          badgeText: cut.sourceType === "moa_615" ? "ID 615 實測" : "批發動態估算",
          note: cut.note,
          sourceLabel: cut.sourceLabel,
          estimateNotice: cut.estimateNotice || LIVESTOCK_CUT_ESTIMATE_NOTICE,
          wholesalePerCatty: cut.refPricePerCatty,
        },
      });
    }
  }

  scored.sort((a, b) => b.score - a.score);
  if (scored.length > 0) {
    return {
      query: q,
      isFallback: false,
      fallbackNote: "",
      results: scored.slice(0, 8).map((s) => s.item),
    };
  }

  // 3. 查無特定細分部位時的自動降級處理（依關鍵字歸類至豬肉／家禽／雞蛋／牛肉大類參考）
  let fallbackCategory = "豬肉分切";
  let fallbackLabel = "豬肉大類";
  if (q.includes("雞") || q.includes("鴨") || q.includes("鵝") || q.includes("禽")) {
    fallbackCategory = "家禽分切";
    fallbackLabel = "家禽大類";
  } else if (q.includes("蛋")) {
    fallbackCategory = "雞蛋行情";
    fallbackLabel = "雞蛋大類";
  } else if (q.includes("牛") || q.includes("羊")) {
    fallbackCategory = "牛肉參考";
    fallbackLabel = "牛肉大類";
  }

  const fallbackPool =
    fallbackCategory === "雞蛋行情"
      ? poultryItems
          .filter((p) => p.id === "egg_standard")
          .map((p) => ({
            resultType: "poultry_egg",
            cartKey: p.cartKey,
            name: p.name,
            category: p.category,
            latestDate: p.latestDate,
            primaryLabel: p.primaryLabel,
            primaryPriceText: `${p.primaryPricePerCatty} 元/台斤`,
            unitBadge: p.unitGuardNote,
            retailMin: p.retailMin,
            retailMax: p.retailMax,
            light: p.light,
            badgeText: "大類參考",
            note: p.secondaryMetrics?.map((m) => `${m.label} ${m.value}`).join(" · ") || "",
            sourceLabel: `農業部即時家禽／雞蛋 API（${p.latestDate}）`,
            estimateNotice: `農業部公開 API 無「${q}」單一細分品項報價，以上為${fallbackLabel}批發／零售參考價。`,
            wholesalePerCatty: Math.round(p.primaryPricePerCatty),
          }))
      : retailCuts
          .filter((c) => c.category === fallbackCategory)
          .slice(0, 3)
          .map((cut) => ({
            resultType: "retail_cut",
            cartKey: cut.cartKey,
            name: cut.name,
            category: cut.category,
            latestDate: "",
            primaryLabel: "傳統市場大類參考",
            primaryPriceText: `${cut.retailMin} ~ ${cut.retailMax} 元/台斤`,
            unitBadge: `約 ${cut.refPricePerKg} 元/公斤`,
            retailMin: cut.retailMin,
            retailMax: cut.retailMax,
            light: "yellow",
            badgeText: "大類替代參考",
            note: cut.note,
            sourceLabel: cut.sourceLabel,
            estimateNotice: `農業部公開 API 無「${q}」單一細分部位獨立報價，以上依今日活體／批發行情提供${fallbackLabel}常見部位參考價（特殊或進口部位可點頁面底部中央畜產會入口查詢）。`,
            wholesalePerCatty: cut.refPricePerCatty,
          }));

  const porkHint = porkAnalysis?.nationalAvgPerKg
    ? `（今日全臺毛豬活體拍賣均價約 ${porkAnalysis.nationalAvgPerKg} 元/公斤）`
    : "";

  return {
    query: q,
    isFallback: true,
    fallbackNote: `查無「${q}」獨立官方報價，已自動顯示${fallbackLabel}參考部位${porkHint}`,
    results: fallbackPool,
  };
}
