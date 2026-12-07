/**
 * 肉類、家禽與雞蛋行情查詢 - 獨立模組化視圖渲染與互動綁定
 * livestockView.js
 *
 * 延續既有的 Tailwind CSS + Lucide Icons 設計風格，並共用主模組之「今日採買清單與預算試算」及「攤商開價快算器」。
 */
import { refreshIcons } from "../core/widgetRegistry.js";
import {
  EXTERNAL_LIVESTOCK_LINKS,
  LIVESTOCK_QUICK_SEARCH_CHIPS,
  PORK_MARKETS,
} from "./livestockConstants.js";
import { searchLivestockItems } from "./livestockCalculator.js";
import { evaluateVendorQuote } from "./priceCalculator.js";

function escapeHtml(str = "") {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatQty(qty) {
  const n = Number(qty) || 1;
  return Number.isInteger(n) ? `${n}` : n.toFixed(1);
}

/** 綠／黃／紅 價位燈號樣式（低於均價 / 平穩 / 偏高） */
function getLightStyles(light) {
  if (light === "green") {
    return {
      cardBorder:
        "border-2 border-emerald-500/80 dark:border-emerald-500/70 bg-emerald-50/30 dark:bg-emerald-950/15",
      badgeClass: "bg-emerald-600 text-white shadow-sm",
      dotClass: "bg-emerald-500",
      accentText: "text-emerald-700 dark:text-emerald-400",
      icon: "trending-down",
    };
  }
  if (light === "red") {
    return {
      cardBorder:
        "border-2 border-rose-500/80 dark:border-rose-500/70 bg-rose-50/30 dark:bg-rose-950/15",
      badgeClass: "bg-rose-600 text-white shadow-sm",
      dotClass: "bg-rose-500",
      accentText: "text-rose-700 dark:text-rose-400",
      icon: "trending-up",
    };
  }
  return {
    cardBorder:
      "border border-amber-300/80 dark:border-amber-800/70 bg-amber-50/20 dark:bg-zinc-900/70",
    badgeClass:
      "bg-amber-500 text-white shadow-sm",
    dotClass: "bg-amber-500",
    accentText: "text-amber-700 dark:text-amber-400",
    icon: "minus",
  };
}

/** 渲染單一肉類／家禽／雞蛋項目的攤商報價比價結果 */
function renderLivestockVendorResult(quote, retailMin, retailMax) {
  const evaluation = evaluateVendorQuote(quote, retailMin, retailMax);
  if (!evaluation) {
    return `<div class="text-[11px] text-zinc-500 dark:text-zinc-400">輸入攤商開價（元/台斤），即時比對合理零售區間 $${retailMin}~$${retailMax}</div>`;
  }
  const cls =
    evaluation.level === "bargain"
      ? "bg-emerald-600 text-white"
      : evaluation.level === "fair"
      ? "bg-sky-600 text-white"
      : "bg-rose-600 text-white";
  return `
    <div class="rounded-lg px-2.5 py-1.5 text-xs font-bold ${cls} flex items-center justify-between gap-2">
      <span>${escapeHtml(evaluation.title)}</span>
      <span class="text-[11px] font-normal opacity-90 shrink-0">${escapeHtml(evaluation.detail)}</span>
    </div>
  `;
}

/** 渲染單張毛豬肉品市場卡片（含活體拍賣價標籤與元/公斤、元/台斤切換） */
function renderPorkMarketCard(market, unitMode, isPriority = false) {
  if (!market) return "";
  const st = getLightStyles(market.light);

  let priceBlockHtml = "";
  if (unitMode === "kg") {
    priceBlockHtml = `
      <div class="rounded-xl bg-zinc-900 dark:bg-zinc-950 text-white px-3.5 py-2.5">
        <div class="text-[11px] text-zinc-300">平均成交價（活體毛重）</div>
        <div class="text-2xl font-extrabold tabular-nums mt-0.5">
          ${market.avgPricePerKg} <span class="text-xs font-medium text-zinc-300">元/公斤</span>
        </div>
      </div>
    `;
  } else if (unitMode === "catty") {
    priceBlockHtml = `
      <div class="rounded-xl bg-zinc-900 dark:bg-zinc-950 text-white px-3.5 py-2.5">
        <div class="text-[11px] text-zinc-300">換算每台斤（活體毛重 × 0.6）</div>
        <div class="text-2xl font-extrabold tabular-nums mt-0.5">
          ${market.avgPricePerCatty} <span class="text-xs font-medium text-zinc-300">元/台斤</span>
        </div>
      </div>
    `;
  } else {
    priceBlockHtml = `
      <div class="grid grid-cols-2 gap-2">
        <div class="rounded-xl bg-zinc-900 dark:bg-zinc-950 text-white px-3 py-2.5">
          <div class="text-[10px] text-zinc-300">原始活體價</div>
          <div class="text-lg sm:text-xl font-extrabold tabular-nums mt-0.5">
            ${market.avgPricePerKg} <span class="text-[11px] font-normal text-zinc-300">元/公斤</span>
          </div>
        </div>
        <div class="rounded-xl bg-amber-950/90 dark:bg-amber-950 text-amber-50 border border-amber-700/60 px-3 py-2.5">
          <div class="text-[10px] text-amber-200/90">換算每台斤 (× 0.6)</div>
          <div class="text-lg sm:text-xl font-extrabold tabular-nums mt-0.5">
            ${market.avgPricePerCatty} <span class="text-[11px] font-normal text-amber-200">元/台斤</span>
          </div>
        </div>
      </div>
    `;
  }

  return `
    <div class="rounded-2xl p-4 ${st.cardBorder} shadow-sm space-y-3">
      <div class="flex items-start justify-between gap-2">
        <div class="min-w-0">
          <div class="flex items-center gap-1.5 flex-wrap">
            <h4 class="text-base font-extrabold text-zinc-900 dark:text-zinc-50">${escapeHtml(market.marketName)}</h4>
            ${
              isPriority
                ? `<span class="px-2 py-0.5 rounded-md bg-sky-100 dark:bg-sky-950/70 text-sky-800 dark:text-sky-300 text-[10px] font-bold">優先關注</span>`
                : ""
            }
          </div>
          <div class="mt-1 flex items-center gap-1.5 flex-wrap">
            <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-rose-100/90 dark:bg-rose-950/70 text-rose-800 dark:text-rose-200 border border-rose-200/80 dark:border-rose-800 text-[11px] font-bold">
              <i data-lucide="alert-circle" class="w-3 h-3"></i>
              <span>${escapeHtml(market.liveNoticeTag)}</span>
            </span>
            <span class="text-[11px] text-zinc-500 dark:text-zinc-400 tabular-nums">交易日 ${escapeHtml(market.latestDate)}</span>
          </div>
        </div>

        <span class="shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold ${st.badgeClass}">
          <i data-lucide="${st.icon}" class="w-3 h-3"></i>
          <span>${escapeHtml(market.badgeText)}</span>
        </span>
      </div>

      ${priceBlockHtml}

      <div class="grid grid-cols-3 gap-2 text-xs tabular-nums">
        <div class="rounded-xl bg-zinc-100/90 dark:bg-zinc-800/70 px-2.5 py-2">
          <div class="text-[10px] text-zinc-500 dark:text-zinc-400">交易頭數</div>
          <div class="font-bold text-zinc-900 dark:text-zinc-100 mt-0.5">${market.headCount ? market.headCount.toLocaleString("zh-TW") : "--"} 頭</div>
        </div>
        <div class="rounded-xl bg-zinc-100/90 dark:bg-zinc-800/70 px-2.5 py-2">
          <div class="text-[10px] text-zinc-500 dark:text-zinc-400">平均重量</div>
          <div class="font-bold text-zinc-900 dark:text-zinc-100 mt-0.5">${market.avgWeightKg || "--"} 公斤</div>
        </div>
        <div class="rounded-xl bg-zinc-100/90 dark:bg-zinc-800/70 px-2.5 py-2">
          <div class="text-[10px] text-zinc-500 dark:text-zinc-400">${escapeHtml(market.baselineLabel)}</div>
          <div class="font-bold ${st.accentText} mt-0.5">
            ${unitMode === "catty" ? `${market.avg30dPerCatty || market.avg7dPerCatty} 元/斤` : `${market.avg30dPerKg || market.avg7dPerKg} 元/kg`}
            (${escapeHtml(market.shortTrendText)})
          </div>
        </div>
      </div>
    </div>
  `;
}

/** 渲染肉類／家禽／雞蛋即時搜尋結果區塊（局部更新，絕不干擾搜尋輸入框焦點） */
export function renderLivestockSearchResults(
  container,
  {
    query = "",
    poultryItems = [],
    retailAnalysis = null,
    porkAnalysis = null,
    shoppingList = [],
    livestockVendorQuoteMap = {},
    onAddToCart,
  }
) {
  if (!container) return;
  const wrap = container.querySelector("#livestock-search-results-wrap");
  if (!wrap) return;

  const trimmed = String(query || "").trim();
  if (!trimmed) {
    wrap.innerHTML = "";
    return;
  }

  const searchRes = searchLivestockItems({
    query: trimmed,
    poultryItems,
    retailCuts: retailAnalysis?.cuts || [],
    porkAnalysis,
  });
  const qtyByKey = new Map(shoppingList.map((i) => [i.officialName, i.qty]));

  const bannerHtml = searchRes.isFallback
    ? `
      <div class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-amber-50 dark:bg-amber-950/50 border border-amber-200/80 dark:border-amber-800 text-xs font-medium text-amber-800 dark:text-amber-200">
        <i data-lucide="info" class="w-3.5 h-3.5 shrink-0"></i>
        <span>${escapeHtml(searchRes.fallbackNote)}</span>
      </div>
    `
    : `
      <div class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200/80 dark:border-emerald-800 text-xs font-medium text-emerald-800 dark:text-emerald-300">
        <i data-lucide="search-check" class="w-3.5 h-3.5 shrink-0"></i>
        <span>「${escapeHtml(searchRes.query)}」找到 ${searchRes.results.length} 項符合之肉品／部位參考</span>
      </div>
    `;

  const lookupMap = new Map();
  const cardsHtml = searchRes.results
    .map((item) => {
      lookupMap.set(item.cartKey, item);
      const inCartQty = qtyByKey.get(item.cartKey);
      const savedQuote = livestockVendorQuoteMap[item.cartKey] ?? "";

      return `
        <div class="rounded-2xl border-2 border-emerald-500/40 dark:border-emerald-700/60 bg-white dark:bg-zinc-900/90 p-4 flex flex-col justify-between gap-3 shadow-sm" data-livestock-search-card="${escapeHtml(item.cartKey)}">
          <div class="space-y-2.5">
            <div class="flex items-start justify-between gap-2">
              <div class="min-w-0">
                <span class="inline-flex items-center px-2 py-0.5 rounded-md bg-rose-50 dark:bg-rose-950/50 text-rose-700 dark:text-rose-300 text-[10px] font-bold">
                  ${escapeHtml(item.category)}
                </span>
                <h4 class="text-base font-extrabold text-zinc-900 dark:text-zinc-50 mt-1">${escapeHtml(item.name)}</h4>
              </div>
              <span class="shrink-0 text-[11px] px-2 py-0.5 rounded-full font-bold bg-zinc-100 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-200">
                ${escapeHtml(item.badgeText)}
              </span>
            </div>

            <div class="rounded-xl bg-zinc-900 dark:bg-zinc-950 text-white px-3.5 py-2.5 flex items-baseline justify-between gap-2 flex-wrap">
              <div>
                <div class="text-[10px] text-zinc-300">${escapeHtml(item.primaryLabel)}</div>
                <div class="text-lg sm:text-xl font-extrabold tabular-nums mt-0.5">${escapeHtml(item.primaryPriceText)}</div>
              </div>
              <div class="text-[11px] text-emerald-300/90 tabular-nums">${escapeHtml(item.unitBadge)}</div>
            </div>

            ${
              item.note
                ? `<p class="text-[11px] text-zinc-600 dark:text-zinc-300 leading-snug">${escapeHtml(item.note)} · <span class="text-zinc-400">${escapeHtml(item.sourceLabel)}</span></p>`
                : ""
            }

            ${
              item.estimateNotice
                ? `<div class="rounded-xl bg-amber-50/90 dark:bg-amber-950/40 border border-amber-200/80 dark:border-amber-800/80 px-2.5 py-2 text-[11px] leading-relaxed text-amber-900 dark:text-amber-200">${escapeHtml(item.estimateNotice)}</div>`
                : ""
            }

            <div class="space-y-1">
              <div class="relative">
                <input
                  type="number"
                  inputmode="decimal"
                  min="1"
                  step="1"
                  value="${escapeHtml(savedQuote)}"
                  data-livestock-search-quote="${escapeHtml(item.cartKey)}"
                  data-retail-min="${item.retailMin}"
                  data-retail-max="${item.retailMax}"
                  placeholder="輸入攤商開價（元/台斤）立即比價"
                  class="w-full h-10 pl-3 pr-14 rounded-xl border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-950 text-sm font-bold tabular-nums focus:border-emerald-600 focus:outline-none"
                />
                <span class="absolute right-3 top-1/2 -translate-y-1/2 text-[10px] text-zinc-400">元/斤</span>
              </div>
              <div data-livestock-search-quote-res="${escapeHtml(item.cartKey)}">
                ${renderLivestockVendorResult(savedQuote, item.retailMin, item.retailMax)}
              </div>
            </div>
          </div>

          <button
            type="button"
            data-add-livestock-search="${escapeHtml(item.cartKey)}"
            data-add-crop="${escapeHtml(item.cartKey)}"
            class="w-full min-h-[42px] px-3 rounded-xl text-xs sm:text-sm font-bold flex items-center justify-center gap-1.5 transition-colors active:scale-[0.98] ${
              inCartQty
                ? "bg-emerald-600 hover:bg-emerald-700 text-white"
                : "bg-zinc-900 hover:bg-zinc-800 text-white dark:bg-zinc-100 dark:text-zinc-900"
            }"
          >
            <i data-lucide="${inCartQty ? "check" : "plus"}" class="w-4 h-4"></i>
            <span>${inCartQty ? `已在清單 (${formatQty(inCartQty)}斤)` : "加入清單試算"}</span>
          </button>
        </div>
      `;
    })
    .join("");

  wrap.innerHTML = `
    <div class="space-y-3 pt-1">
      <div>${bannerHtml}</div>
      <div class="grid grid-cols-1 md:grid-cols-2 gap-3.5">
        ${cardsHtml}
      </div>
    </div>
  `;

  wrap.querySelectorAll("[data-livestock-search-quote]").forEach((inputEl) => {
    const key = inputEl.getAttribute("data-livestock-search-quote");
    const rMin = Number(inputEl.getAttribute("data-retail-min")) || 0;
    const rMax = Number(inputEl.getAttribute("data-retail-max")) || 0;
    const resBox = wrap.querySelector(`[data-livestock-search-quote-res="${CSS.escape(key)}"]`);
    inputEl.addEventListener("input", () => {
      const val = inputEl.value.trim();
      livestockVendorQuoteMap[key] = val;
      if (resBox) {
        resBox.innerHTML = renderLivestockVendorResult(val, rMin, rMax);
      }
    });
  });

  wrap.querySelectorAll("[data-add-livestock-search]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const key = btn.getAttribute("data-add-livestock-search");
      const found = lookupMap.get(key);
      if (found && onAddToCart) {
        onAddToCart({
          officialName: found.cartKey,
          displayName: found.name,
          commonName: found.category,
          retailMin: found.retailMin,
          retailMax: found.retailMax,
          wholesalePerCatty: found.wholesalePerCatty,
          status: found.light === "green" ? "cheap" : found.light === "red" ? "expensive" : "stable",
          itemType: "livestock",
        });
      }
    });
  });

  refreshIcons();
}

/**
 * 渲染整個「肉類、家禽與雞蛋行情查詢」分頁主體 HTML
 */
export function renderLivestockTabHtml({
  isLoading,
  loadError,
  dataset,
  porkAnalysis,
  poultryItems,
  retailAnalysis,
  selectedPorkMarket,
  porkUnitMode,
  shoppingList,
  livestockVendorQuoteMap,
  livestockSearchQuery = "",
}) {
  if (isLoading) {
    return `
      <div class="space-y-4 animate-pulse">
        <div class="h-6 w-56 rounded-lg bg-zinc-200 dark:bg-zinc-800"></div>
        <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div class="h-44 rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-zinc-100/70 dark:bg-zinc-900"></div>
          <div class="h-44 rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-zinc-100/70 dark:bg-zinc-900"></div>
        </div>
        <div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3.5">
          ${Array.from({ length: 4 })
            .map(
              () => `<div class="h-48 rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-zinc-100/70 dark:bg-zinc-900"></div>`
            )
            .join("")}
        </div>
      </div>
    `;
  }

  if (loadError) {
    return `
      <div class="rounded-2xl border border-rose-200 dark:border-rose-900 bg-rose-50/70 dark:bg-rose-950/30 p-5 text-center space-y-3">
        <div class="w-11 h-11 rounded-2xl bg-rose-100 dark:bg-rose-900/60 text-rose-600 dark:text-rose-300 mx-auto flex items-center justify-center">
          <i data-lucide="wifi-off" class="w-5 h-5"></i>
        </div>
        <div>
          <h3 class="text-sm sm:text-base font-bold text-rose-900 dark:text-rose-200">暫時無法連線至農業部畜產行情 API</h3>
          <p class="text-xs text-rose-700/90 dark:text-rose-300/80 mt-1">${escapeHtml(loadError)}</p>
        </div>
        <div class="flex items-center justify-center gap-2.5 flex-wrap pt-1">
          <button type="button" id="btn-livestock-retry" class="ui-btn-primary !h-10 px-4">
            <i data-lucide="refresh-cw" class="w-4 h-4"></i>
            <span>重新抓取畜產行情</span>
          </button>
          <button type="button" id="btn-livestock-demo" class="ui-btn-secondary !h-10 px-4">
            <i data-lucide="sparkles" class="w-4 h-4"></i>
            <span>載入畜產示範行情（離線模式）</span>
          </button>
        </div>
      </div>
    `;
  }

  const qtyByKey = new Map(shoppingList.map((i) => [i.officialName, i.qty]));

  const warningBannerHtml =
    dataset?.warningMessage || dataset?.isDemoPreview
      ? `
        <div class="rounded-xl border border-amber-300/80 dark:border-amber-800 bg-amber-50/90 dark:bg-amber-950/40 px-3.5 py-2.5 text-xs text-amber-900 dark:text-amber-200 flex items-center justify-between gap-2 flex-wrap">
          <div class="flex items-center gap-2">
            <i data-lucide="info" class="w-4 h-4 shrink-0"></i>
            <span>${escapeHtml(
              dataset.warningMessage ||
                "目前為「離線畜產示範行情預覽」模式（非即時政府資料），恢復網路後點擊更新即可抓取最新毛豬、家禽與雞蛋行情。"
            )}</span>
          </div>
          ${
            dataset.isDemoPreview
              ? `<button type="button" id="btn-livestock-exit-demo" class="font-bold underline shrink-0">嘗試連線即時行情</button>`
              : ""
          }
        </div>
      `
      : "";

  // 全臺肉品市場下拉選單
  const porkMarketOptions = (porkAnalysis?.availableMarketNames || PORK_MARKETS.map((m) => m.value))
    .map((mName) => {
      const meta = PORK_MARKETS.find((m) => m.value === mName);
      const label = meta ? meta.label : mName;
      return `<option value="${escapeHtml(mName)}" ${
        mName === selectedPorkMarket ? "selected" : ""
      }>${escapeHtml(label)}</option>`;
    })
    .join("");

  // 若使用者選了非新竹/新北的其他縣市肉品市場，額外顯示該市場專屬卡片
  const showSelectedExtraCard =
    porkAnalysis?.selectedMarketData &&
    !porkAnalysis.priorityCards.some((c) => c.marketName === porkAnalysis.selectedMarketData.marketName);

  // 區塊 2：家禽與雞蛋行情卡片（嚴格保留原單位「元/台斤」，不重複乘以 0.6）
  const poultryCardsHtml = (poultryItems || [])
    .map((item) => {
      const st = getLightStyles(item.light);
      const inCartQty = qtyByKey.get(item.cartKey);
      const savedQuote = livestockVendorQuoteMap[item.cartKey] ?? "";

      return `
        <div class="rounded-2xl p-4 ${st.cardBorder} shadow-sm flex flex-col justify-between gap-3">
          <div class="space-y-2.5">
            <div class="flex items-start justify-between gap-2">
              <div class="min-w-0">
                <span class="inline-flex items-center px-2 py-0.5 rounded-md bg-zinc-100 dark:bg-zinc-800 text-[10px] font-bold text-zinc-700 dark:text-zinc-300">
                  ${escapeHtml(item.category)} · ${escapeHtml(item.latestDate)}
                </span>
                <h4 class="text-base font-extrabold text-zinc-900 dark:text-zinc-50 mt-1">${escapeHtml(item.name)}</h4>
              </div>
              <span class="shrink-0 inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold ${st.badgeClass}">
                <i data-lucide="${st.icon}" class="w-3 h-3"></i>
                <span>${escapeHtml(item.badgeText)}</span>
              </span>
            </div>

            <!-- 產地/批發原價（元/台斤） -->
            <div class="rounded-xl bg-zinc-900 dark:bg-zinc-950 text-white px-3.5 py-2.5">
              <div class="text-[10px] text-zinc-300">${escapeHtml(item.primaryLabel)}</div>
              <div class="text-xl font-extrabold tabular-nums mt-0.5">
                ${item.primaryPricePerCatty} <span class="text-xs font-medium text-zinc-300">元/台斤</span>
              </div>
              <div class="text-[10px] text-emerald-300/90 mt-0.5">${escapeHtml(item.unitGuardNote)}</div>
            </div>

            ${
              item.secondaryMetrics?.length
                ? `
                <div class="grid grid-cols-2 gap-1.5 text-[11px] tabular-nums">
                  ${item.secondaryMetrics
                    .map(
                      (m) => `
                    <div class="rounded-lg bg-zinc-100/90 dark:bg-zinc-800/70 px-2.5 py-1.5">
                      <div class="text-[10px] text-zinc-500 dark:text-zinc-400">${escapeHtml(m.label)}</div>
                      <div class="font-bold text-zinc-800 dark:text-zinc-100">${escapeHtml(m.value)}</div>
                    </div>
                  `
                    )
                    .join("")}
                </div>
              `
                : ""
            }

            <div class="flex items-center justify-between text-[11px] text-zinc-600 dark:text-zinc-400 tabular-nums px-0.5">
              <span>${escapeHtml(item.baselineLabel)} <strong class="text-zinc-900 dark:text-zinc-100">${item.avg30dPerCatty || item.avg7dPerCatty || "--"}</strong> 元/斤</span>
              <span class="font-semibold ${st.accentText}">${escapeHtml(item.shortTrendText)}</span>
            </div>

            <div class="rounded-xl bg-zinc-50 dark:bg-zinc-950/70 border border-zinc-200/80 dark:border-zinc-800 p-2.5 space-y-1.5">
              <div class="flex items-center justify-between text-[11px]">
                <span class="font-semibold text-zinc-700 dark:text-zinc-300">攤商報價比價</span>
                <span class="text-zinc-500 tabular-nums">參考 $${item.retailMin}~$${item.retailMax}/斤</span>
              </div>
              <div class="relative">
                <input
                  type="number"
                  inputmode="decimal"
                  min="1"
                  step="1"
                  value="${escapeHtml(savedQuote)}"
                  data-livestock-quote="${escapeHtml(item.cartKey)}"
                  data-retail-min="${item.retailMin}"
                  data-retail-max="${item.retailMax}"
                  placeholder="輸入攤商開價 (元/台斤)"
                  class="w-full h-9 pl-3 pr-14 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-sm font-bold tabular-nums focus:border-emerald-600 focus:outline-none"
                />
                <span class="absolute right-2.5 top-1/2 -translate-y-1/2 text-[10px] text-zinc-400">元/斤</span>
              </div>
              <div data-livestock-quote-res="${escapeHtml(item.cartKey)}">
                ${renderLivestockVendorResult(savedQuote, item.retailMin, item.retailMax)}
              </div>
            </div>
          </div>

          <button
            type="button"
            data-add-livestock="${escapeHtml(item.cartKey)}"
            data-add-crop="${escapeHtml(item.cartKey)}"
            class="w-full min-h-[42px] px-3 rounded-xl text-xs sm:text-sm font-bold flex items-center justify-center gap-1.5 transition-colors active:scale-[0.98] ${
              inCartQty
                ? "bg-emerald-600 hover:bg-emerald-700 text-white"
                : "bg-zinc-900 hover:bg-zinc-800 text-white dark:bg-zinc-100 dark:text-zinc-900"
            }"
          >
            <i data-lucide="${inCartQty ? "check" : "plus"}" class="w-4 h-4"></i>
            <span>${inCartQty ? `已在清單 (${formatQty(inCartQty)}斤)` : "加入清單試算"}</span>
          </button>
        </div>
      `;
    })
    .join("");

  // 區塊 3：畜產都市零售價格（傳統市場分切部位，資料集 ID 615）
  const retailCardsHtml = (retailAnalysis?.featuredCuts || retailAnalysis?.cuts || [])
    .map((cut) => {
      const inCartQty = qtyByKey.get(cut.cartKey);
      const savedQuote = livestockVendorQuoteMap[cut.cartKey] ?? "";

      return `
        <div class="rounded-2xl border border-zinc-200/90 dark:border-zinc-800 bg-white dark:bg-zinc-900/70 p-4 flex flex-col justify-between gap-3 shadow-sm">
          <div class="space-y-2">
            <div class="flex items-start justify-between gap-2">
              <div>
                <span class="inline-flex items-center px-2 py-0.5 rounded-md bg-rose-50 dark:bg-rose-950/50 text-rose-700 dark:text-rose-300 text-[10px] font-bold">
                  ${escapeHtml(cut.category)}
                </span>
                <h4 class="text-sm sm:text-base font-extrabold text-zinc-900 dark:text-zinc-50 mt-1">${escapeHtml(cut.name)}</h4>
              </div>
              <span class="text-[10px] px-2 py-0.5 rounded-md bg-zinc-100 dark:bg-zinc-800 text-zinc-500 dark:text-zinc-400 shrink-0">
                ${cut.sourceType === "moa_615" ? "ID 615 實測" : "零售參考"}
              </span>
            </div>

            <div class="rounded-xl bg-zinc-900/95 dark:bg-zinc-950 text-white px-3 py-2.5 flex items-baseline justify-between gap-2">
              <div>
                <div class="text-[10px] text-zinc-300">傳統市場分切零售參考</div>
                <div class="text-lg font-extrabold tabular-nums mt-0.5">
                  ${cut.retailMin} ~ ${cut.retailMax} <span class="text-xs font-normal text-zinc-300">元/台斤</span>
                </div>
              </div>
              <div class="text-[11px] text-zinc-400 tabular-nums">約 ${cut.refPricePerKg} 元/kg</div>
            </div>

            <p class="text-[11px] text-zinc-500 dark:text-zinc-400 leading-snug">
              ${escapeHtml(cut.note)} · <span class="text-zinc-400">${escapeHtml(cut.sourceLabel)}</span>
            </p>

            <!-- 快速攤商比價 -->
            <div class="space-y-1">
              <div class="relative">
                <input
                  type="number"
                  inputmode="decimal"
                  min="1"
                  step="1"
                  value="${escapeHtml(savedQuote)}"
                  data-livestock-quote="${escapeHtml(cut.cartKey)}"
                  data-retail-min="${cut.retailMin}"
                  data-retail-max="${cut.retailMax}"
                  placeholder="輸入肉攤開價（元/台斤）快速比價"
                  class="w-full h-9 pl-3 pr-14 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-950 text-xs sm:text-sm font-bold tabular-nums focus:border-emerald-600 focus:outline-none"
                />
                <span class="absolute right-2.5 top-1/2 -translate-y-1/2 text-[10px] text-zinc-400">元/斤</span>
              </div>
              <div data-livestock-quote-res="${escapeHtml(cut.cartKey)}">
                ${renderLivestockVendorResult(savedQuote, cut.retailMin, cut.retailMax)}
              </div>
            </div>
          </div>

          <button
            type="button"
            data-add-livestock="${escapeHtml(cut.cartKey)}"
            data-add-crop="${escapeHtml(cut.cartKey)}"
            class="w-full min-h-[40px] px-3 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 transition-colors active:scale-[0.98] ${
              inCartQty
                ? "bg-emerald-600 hover:bg-emerald-700 text-white"
                : "bg-zinc-900 hover:bg-zinc-800 text-white dark:bg-zinc-100 dark:text-zinc-900"
            }"
          >
            <i data-lucide="${inCartQty ? "check" : "plus"}" class="w-3.5 h-3.5"></i>
            <span>${inCartQty ? `已在清單 (${formatQty(inCartQty)}斤)` : "加入買菜清單"}</span>
          </button>
        </div>
      `;
    })
    .join("");

  // 區塊 4：外部權威參考連結（中央畜產會、台北畜產運銷公司）
  const externalLinksHtml = EXTERNAL_LIVESTOCK_LINKS.map(
    (link) => `
      <a
        href="${escapeHtml(link.url)}"
        target="_blank"
        rel="noopener noreferrer"
        class="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:border-emerald-500 dark:hover:border-emerald-500 px-4 py-3 flex items-start justify-between gap-3 transition-colors group"
      >
        <div class="min-w-0">
          <div class="text-sm font-bold text-zinc-900 dark:text-zinc-100 group-hover:text-emerald-600 dark:group-hover:text-emerald-400 flex items-center gap-1.5">
            <span>${escapeHtml(link.name)}</span>
            <span class="text-[11px] font-mono text-zinc-400">(${escapeHtml(link.domain)})</span>
          </div>
          <p class="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5 leading-relaxed">${escapeHtml(link.description)}</p>
        </div>
        <i data-lucide="external-link" class="w-4 h-4 text-zinc-400 group-hover:text-emerald-600 shrink-0 mt-0.5"></i>
      </a>
    `
  ).join("");

  const searchChipsHtml = LIVESTOCK_QUICK_SEARCH_CHIPS.map((chip) => {
    const isActive = livestockSearchQuery.trim() === chip;
    return `
      <button
        type="button"
        data-livestock-chip="${escapeHtml(chip)}"
        class="shrink-0 min-h-[36px] px-3 rounded-full text-xs sm:text-sm font-semibold border transition-colors active:scale-95 ${
          isActive
            ? "bg-emerald-600 text-white border-emerald-600 shadow-sm"
            : "bg-white dark:bg-zinc-900 text-zinc-700 dark:text-zinc-200 border-zinc-200 dark:border-zinc-700 hover:border-emerald-500"
        }"
      >${escapeHtml(chip)}</button>
    `;
  }).join("");

  return `
    <div class="space-y-7">
      ${warningBannerHtml}

      <!-- 肉類／家禽／雞蛋 即時部位搜尋與快選 -->
      <section aria-label="肉類、家禽與雞蛋即時搜尋" class="rounded-2xl border border-zinc-200/90 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-950/50 p-4 space-y-3">
        <div class="flex items-center justify-between gap-2 flex-wrap">
          <div class="flex items-center gap-2">
            <span class="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-950/70 text-emerald-800 dark:text-emerald-300 text-[11px] font-bold">
              <i data-lucide="search" class="w-3.5 h-3.5"></i>
              <span>肉攤部位快查 · 攤商報價比價</span>
            </span>
          </div>
          <span class="text-[11px] text-zinc-500 dark:text-zinc-400">支援搜尋梅花排骨、五花肉、松阪豬、雞腿、雞蛋等部位</span>
        </div>

        <div class="relative">
          <i data-lucide="search" class="w-5 h-5 text-zinc-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"></i>
          <input
            id="livestock-search-input"
            type="search"
            autocomplete="off"
            value="${escapeHtml(livestockSearchQuery)}"
            placeholder="搜尋肉品、部位或雞蛋，如：梅花排、梅花排骨、松阪豬、雞腿、雞蛋..."
            class="w-full h-12 pl-11 pr-12 rounded-2xl border-2 border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-zinc-900 dark:text-zinc-50 text-base font-medium focus:border-emerald-600 dark:focus:border-emerald-400 focus:outline-none transition-colors shadow-sm"
          />
          <button
            type="button"
            id="btn-livestock-search-clear"
            aria-label="清除肉品搜尋"
            class="${livestockSearchQuery ? "" : "hidden"} absolute right-2 top-1/2 -translate-y-1/2 w-9 h-9 rounded-xl text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-zinc-800 flex items-center justify-center"
          >
            <i data-lucide="x" class="w-4 h-4"></i>
          </button>
        </div>

        <div class="flex items-center gap-2 overflow-x-auto sm:flex-wrap pb-0.5 market-chips-scroll" aria-label="常用肉類部位快選">
          ${searchChipsHtml}
        </div>

        <div id="livestock-search-results-wrap"></div>
      </section>

      <!-- 價位燈號說明 + 休市自動回溯提示 -->
      <div class="rounded-xl bg-zinc-50 dark:bg-zinc-950/60 border border-zinc-200/80 dark:border-zinc-800 px-3.5 py-2.5 flex items-center justify-between gap-2 flex-wrap text-xs">
        <div class="flex items-center gap-2 flex-wrap text-zinc-600 dark:text-zinc-300">
          <i data-lucide="shield-check" class="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0"></i>
          <span><strong>單位防呆已啟用：</strong>毛豬原價為「元/公斤（活體）」，家禽與雞蛋原價為「元/台斤」（不重複 ×0.6）。</span>
        </div>
        <div class="flex items-center gap-2.5 text-[11px] text-zinc-500 dark:text-zinc-400">
          <span class="inline-flex items-center gap-1"><span class="w-2.5 h-2.5 rounded-full bg-emerald-500"></span>綠燈：低於均價</span>
          <span class="inline-flex items-center gap-1"><span class="w-2.5 h-2.5 rounded-full bg-amber-500"></span>黃燈：平穩</span>
          <span class="inline-flex items-center gap-1"><span class="w-2.5 h-2.5 rounded-full bg-rose-500"></span>紅燈：偏高</span>
        </div>
      </div>

      <!-- 區塊 1：毛豬交易行情（批發活體） -->
      <section aria-label="毛豬交易行情" class="space-y-3.5">
        <div class="flex items-end justify-between gap-3 flex-wrap">
          <div>
            <div class="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-rose-100 dark:bg-rose-950/70 text-rose-800 dark:text-rose-300 text-[11px] font-bold">
              <i data-lucide="beef" class="w-3.5 h-3.5"></i>
              <span>毛豬交易行情（批發活體）</span>
            </div>
            <h3 class="text-base sm:text-lg font-extrabold tracking-tight text-zinc-900 dark:text-zinc-50 mt-1">
              新竹縣 ＆ 新北市肉品市場優先關注
            </h3>
            <p class="text-xs text-zinc-500 dark:text-zinc-400">
              週一休市自動往前回溯最近交易日（實際日期：${escapeHtml(dataset?.latestPorkDate || dataset?.latestTradeDate || "--")}）
            </p>
          </div>

          <!-- 毛豬市場切換 + 單位顯示切換 -->
          <div class="flex items-center gap-2 flex-wrap">
            <select
              id="livestock-pork-market-selector"
              aria-label="切換全臺縣市肉品市場"
              class="ui-input !w-auto !h-9 !text-xs font-semibold !px-2.5"
            >
              ${porkMarketOptions}
            </select>
            <div class="seg-tabs !p-0.5" role="group" aria-label="毛豬計價單位切換">
              <button type="button" data-pork-unit="both" class="seg-tab !py-1 !px-2 !text-[11px] ${porkUnitMode === "both" ? "active" : ""}">並列顯示</button>
              <button type="button" data-pork-unit="kg" class="seg-tab !py-1 !px-2 !text-[11px] ${porkUnitMode === "kg" ? "active" : ""}">元/公斤</button>
              <button type="button" data-pork-unit="catty" class="seg-tab !py-1 !px-2 !text-[11px] ${porkUnitMode === "catty" ? "active" : ""}">元/台斤</button>
            </div>
          </div>
        </div>

        <!-- 優先市場（新竹縣 & 新北市）並列呈現 -->
        <div class="grid grid-cols-1 lg:grid-cols-2 gap-4">
          ${
            porkAnalysis?.priorityCards?.length
              ? porkAnalysis.priorityCards
                  .map((m) => renderPorkMarketCard(m, porkUnitMode, true))
                  .join("")
              : `<div class="col-span-full rounded-xl border border-zinc-200 dark:border-zinc-800 p-4 text-xs text-zinc-500 text-center">近期查無新竹縣／新北市肉品市場成交紀錄，請從下拉選單切換其他縣市查看。</div>`
          }
        </div>

        ${
          showSelectedExtraCard
            ? `
            <div class="pt-1">
              <div class="text-xs font-bold text-zinc-600 dark:text-zinc-300 mb-2">目前選擇之其他縣市肉品市場</div>
              ${renderPorkMarketCard(porkAnalysis.selectedMarketData, porkUnitMode, false)}
            </div>
          `
            : ""
        }
      </section>

      <hr class="border-zinc-200/80 dark:border-zinc-800" />

      <!-- 區塊 2：家禽與雞蛋交易行情（產地／批發，原單位元/台斤） -->
      <section aria-label="家禽與雞蛋交易行情" class="space-y-3.5">
        <div>
          <div class="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-amber-100 dark:bg-amber-950/70 text-amber-800 dark:text-amber-300 text-[11px] font-bold">
            <i data-lucide="egg" class="w-3.5 h-3.5"></i>
            <span>家禽與雞蛋行情（原始單位：元／台斤）</span>
          </div>
          <h3 class="text-base sm:text-lg font-extrabold tracking-tight text-zinc-900 dark:text-zinc-50 mt-1">
            白肉雞、紅羽土雞、黑羽土雞與雞蛋
          </h3>
          <p class="text-xs text-zinc-500 dark:text-zinc-400">
            農業部家禽與雞蛋 API 原始單位皆為「元／台斤」，直接顯示不重複乘以 0.6（最新交易日：${escapeHtml(dataset?.latestPoultryDate || dataset?.latestTradeDate || "--")}）
          </p>
        </div>

        <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
          ${
            poultryCardsHtml ||
            `<div class="col-span-full rounded-xl border border-zinc-200 dark:border-zinc-800 p-4 text-xs text-zinc-500 text-center">近期暫無家禽與雞蛋成交資料</div>`
          }
        </div>
      </section>

      <hr class="border-zinc-200/80 dark:border-zinc-800" />

      <!-- 區塊 3：畜產都市零售價格參考（傳統市場常見分切部位 · 資料集 ID 615） -->
      <section aria-label="畜產都市零售價格參考" class="space-y-3.5">
        <div class="flex items-end justify-between gap-2 flex-wrap">
          <div>
            <div class="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-sky-100 dark:bg-sky-950/70 text-sky-800 dark:text-sky-300 text-[11px] font-bold">
              <i data-lucide="store" class="w-3.5 h-3.5"></i>
              <span>畜產都市零售價格 · 農業部資料集 ID 615</span>
            </div>
            <h3 class="text-base sm:text-lg font-extrabold tracking-tight text-zinc-900 dark:text-zinc-50 mt-1">
              傳統市場常見分切部位參考價
            </h3>
            <p class="text-xs text-zinc-500 dark:text-zinc-400">
              涵蓋豬五花、梅花肉、里肌肉、後腿肉、雞肉與牛肉參考價，可直接比價並加入今日採買清單試算總預算
            </p>
          </div>
          <span class="text-[11px] px-2.5 py-1 rounded-lg bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300 font-medium">
            ${
              retailAnalysis?.hasLive615
                ? `已串接 ID 615（最新期別：${escapeHtml(retailAnalysis.latest615Period || "最新")}）`
                : "已預留 ID 615 串接介面（目前以當日活體行情推估備援）"
            }
          </span>
        </div>

        <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
          ${retailCardsHtml}
        </div>
      </section>

      <hr class="border-zinc-200/80 dark:border-zinc-800" />

      <!-- 區塊 4：外部權威備用查詢入口 -->
      <section aria-label="外部畜產行情備用查詢入口" class="space-y-2.5">
        <div class="flex items-center gap-1.5 text-xs font-bold text-zinc-700 dark:text-zinc-300">
          <i data-lucide="compass" class="w-4 h-4 text-emerald-600 dark:text-emerald-400"></i>
          <span>休市日或特殊部位（如進口牛肉）外部權威備用查詢入口</span>
        </div>
        <div class="grid grid-cols-1 md:grid-cols-2 gap-3">
          ${externalLinksHtml}
        </div>
      </section>
    </div>
  `;
}

/**
 * 綁定肉類、家禽與雞蛋分頁內的所有互動事件
 */
export function bindLivestockTabEvents(
  container,
  {
    onChangePorkMarket,
    onChangePorkUnit,
    onRetry,
    onLoadDemo,
    onAddToCart,
    onSearchChange,
    porkAnalysis,
    poultryItems,
    retailAnalysis,
    shoppingList,
    livestockVendorQuoteMap,
    livestockSearchQuery = "",
  }
) {
  // 搜尋輸入框與快選 Chips 綁定（局部更新結果，絕不失去鍵盤焦點）
  const searchInput = container.querySelector("#livestock-search-input");
  const clearBtn = container.querySelector("#btn-livestock-search-clear");

  const updateChipsActive = (val) => {
    const trimmed = String(val || "").trim();
    container.querySelectorAll("[data-livestock-chip]").forEach((chip) => {
      const isActive = chip.getAttribute("data-livestock-chip") === trimmed;
      chip.classList.toggle("bg-emerald-600", isActive);
      chip.classList.toggle("text-white", isActive);
      chip.classList.toggle("border-emerald-600", isActive);
      chip.classList.toggle("bg-white", !isActive);
      chip.classList.toggle("dark:bg-zinc-900", !isActive);
      chip.classList.toggle("text-zinc-700", !isActive);
      chip.classList.toggle("dark:text-zinc-200", !isActive);
    });
  };

  const applySearch = (val) => {
    if (onSearchChange) onSearchChange(val);
    if (clearBtn) clearBtn.classList.toggle("hidden", !val);
    updateChipsActive(val);
    renderLivestockSearchResults(container, {
      query: val,
      poultryItems,
      retailAnalysis,
      porkAnalysis,
      shoppingList,
      livestockVendorQuoteMap,
      onAddToCart,
    });
  };

  if (searchInput) {
    searchInput.addEventListener("input", () => {
      applySearch(searchInput.value);
    });
  }

  if (clearBtn) {
    clearBtn.addEventListener("click", () => {
      if (searchInput) {
        searchInput.value = "";
        searchInput.focus();
      }
      applySearch("");
    });
  }

  container.querySelectorAll("[data-livestock-chip]").forEach((chip) => {
    chip.addEventListener("click", () => {
      const term = chip.getAttribute("data-livestock-chip") || "";
      const currentVal = searchInput ? searchInput.value.trim() : "";
      const nextVal = currentVal === term ? "" : term;
      if (searchInput) searchInput.value = nextVal;
      applySearch(nextVal);
    });
  });

  if (livestockSearchQuery) {
    renderLivestockSearchResults(container, {
      query: livestockSearchQuery,
      poultryItems,
      retailAnalysis,
      porkAnalysis,
      shoppingList,
      livestockVendorQuoteMap,
      onAddToCart,
    });
  }

  const porkMarketSelect = container.querySelector("#livestock-pork-market-selector");
  if (porkMarketSelect) {
    porkMarketSelect.addEventListener("change", () => {
      onChangePorkMarket(porkMarketSelect.value);
    });
  }

  container.querySelectorAll("[data-pork-unit]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const mode = btn.getAttribute("data-pork-unit");
      if (mode) onChangePorkUnit(mode);
    });
  });

  const retryBtn = container.querySelector("#btn-livestock-retry");
  if (retryBtn) {
    retryBtn.addEventListener("click", () => onRetry());
  }

  const demoBtn = container.querySelector("#btn-livestock-demo");
  if (demoBtn) {
    demoBtn.addEventListener("click", () => onLoadDemo());
  }

  const exitDemoBtn = container.querySelector("#btn-livestock-exit-demo");
  if (exitDemoBtn) {
    exitDemoBtn.addEventListener("click", () => onRetry());
  }

  // 攤商報價即時比價（局部更新結果，絕不干擾焦點）
  container.querySelectorAll("[data-livestock-quote]").forEach((inputEl) => {
    const key = inputEl.getAttribute("data-livestock-quote");
    const rMin = Number(inputEl.getAttribute("data-retail-min")) || 0;
    const rMax = Number(inputEl.getAttribute("data-retail-max")) || 0;
    const resBox = container.querySelector(`[data-livestock-quote-res="${CSS.escape(key)}"]`);
    inputEl.addEventListener("input", () => {
      const val = inputEl.value.trim();
      livestockVendorQuoteMap[key] = val;
      if (resBox) {
        resBox.innerHTML = renderLivestockVendorResult(val, rMin, rMax);
      }
    });
  });

  // 加入現有採買清單（整合預算試算）
  const cartItemsLookup = new Map();
  (poultryItems || []).forEach((item) => {
    cartItemsLookup.set(item.cartKey, {
      officialName: item.cartKey,
      displayName: item.name,
      commonName: item.category,
      retailMin: item.retailMin,
      retailMax: item.retailMax,
      wholesalePerCatty: Math.round(item.primaryPricePerCatty),
      status: item.light === "green" ? "cheap" : item.light === "red" ? "expensive" : "stable",
      itemType: "livestock",
    });
  });
  (retailAnalysis?.cuts || []).forEach((cut) => {
    cartItemsLookup.set(cut.cartKey, {
      officialName: cut.cartKey,
      displayName: cut.name,
      commonName: cut.category,
      retailMin: cut.retailMin,
      retailMax: cut.retailMax,
      wholesalePerCatty: cut.refPricePerCatty,
      status: "stable",
      itemType: "livestock",
    });
  });

  container.querySelectorAll("[data-add-livestock]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const key = btn.getAttribute("data-add-livestock");
      const target = cartItemsLookup.get(key);
      if (target) onAddToCart(target);
    });
  });

  refreshIcons();
}
