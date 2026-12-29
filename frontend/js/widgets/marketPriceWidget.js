/**
 * 模組 5：今日買菜行情與比價 UI 元件（Tailwind CSS + Lucide Icons）
 * 專為 375px 手機單手在傳統市場操作優化：
 * - 區塊 A：當季前五名推薦蔬果（Top 5 Seasonal Picks）
 * - 區塊 B：即時蔬果搜尋（俗名自動轉換 + 快選 Chips）與「攤商開價快算器」
 * - 區塊 C：可收合底部「今日採買清單與預算試算」（支援 0.5 台斤增減、已買勾選、localStorage 持久化）
 */
import { showToast, refreshIcons } from "../core/widgetRegistry.js";
import {
  getLocationState,
  requestCurrentPosition,
} from "../core/locationService.js";
import {
  AUCTION_PRICE_BASIS_LABEL,
  MARKETS,
  QUICK_SEARCH_CHIPS,
  STORAGE_KEYS,
  VARIETY_FALLBACK_NOTICE,
} from "../market/constants.js";
import {
  buildOfflinePreviewDataset,
  fetchMarketPriceDataset,
  getSavedMarket,
  saveSelectedMarket,
} from "../market/apiService.js";
import {
  buildAnalyzedCrops,
  buildAnalyzedVarieties,
  calculateShoppingListTotals,
  evaluateVendorQuote,
  searchCropsWithAlias,
  selectTopSeasonalPicks,
} from "../market/priceCalculator.js";
import {
  buildOfflineLivestockPreviewDataset,
  fetchLivestockDataset,
  getSavedPorkMarket,
  getSavedPorkUnitMode,
  savePorkUnitMode,
  saveSelectedPorkMarket,
} from "../market/livestockApiService.js";
import {
  buildPorkAnalysis,
  buildPoultryAndEggsAnalysis,
  buildRetailCutsAnalysis,
} from "../market/livestockCalculator.js";
import {
  bindLivestockTabEvents,
  renderLivestockTabHtml,
} from "../market/livestockView.js";

let currentContainer = null;
let activeMarketTab = "produce"; // 'produce' | 'livestock'
let selectedMarket = getSavedMarket();
let dataset = null;
let analyzedCrops = [];
let analyzedVarieties = [];
let topSeasonalPicks = [];
let isLoading = false;
let loadError = null;
let searchQuery = "";
let vendorQuoteMap = {}; // { [itemKey]: string } 保留每個品項的開價輸入，不因重繪消失
let shoppingList = loadShoppingList();
let isCartExpanded = loadCartExpanded();
let cartBarHost = null;

// 肉類、家禽與雞蛋模組狀態
let livestockDataset = null;
let porkAnalysis = null;
let poultryItems = [];
let retailAnalysis = null;
let isLivestockLoading = false;
let livestockError = null;
let selectedPorkMarket = getSavedPorkMarket();
let porkUnitMode = getSavedPorkUnitMode(); // 'both' | 'kg' | 'catty'
let livestockVendorQuoteMap = {};
let livestockSearchQuery = "";
let isMarketLocating = false;
let nearestMarketHint = ""; // e.g. "距當前位置約 11.2 km"
let marketLocationListenerBound = false;

function emitMarketSummary() {
  window.dispatchEvent(
    new CustomEvent("dashboard:widget-data", {
      detail: {
        id: "market",
        data: {
          selectedMarket,
          selectedPorkMarket,
          latestTradeDate: dataset?.latestTradeDate || "",
          topSeasonalPicks: topSeasonalPicks.slice(0, 3),
          nearestMarketHint,
          totalCrops: analyzedCrops.length,
        },
      },
    })
  );
}

function escapeHtml(str = "") {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatVolume(kg) {
  const n = Number(kg) || 0;
  if (n >= 10000) {
    return `${(n / 1000).toFixed(1)} 噸`;
  }
  return `${Math.round(n).toLocaleString("zh-TW")} kg`;
}

function formatQty(qty) {
  const n = Number(qty) || 1;
  return Number.isInteger(n) ? `${n}` : n.toFixed(1);
}

function loadShoppingList() {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.SHOPPING_LIST);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveShoppingList() {
  try {
    localStorage.setItem(STORAGE_KEYS.SHOPPING_LIST, JSON.stringify(shoppingList));
  } catch {
    // 忽略儲存錯誤
  }
}

function loadCartExpanded() {
  try {
    return localStorage.getItem(STORAGE_KEYS.CART_EXPANDED) === "true";
  } catch {
    return false;
  }
}

function saveCartExpanded() {
  try {
    localStorage.setItem(STORAGE_KEYS.CART_EXPANDED, String(isCartExpanded));
  } catch {
    // 忽略儲存錯誤
  }
}

/** 依燈號狀態回傳卡片邊框與徽章樣式（便宜綠 / 平穩藍灰 / 偏貴紅橘） */
function getStatusStyles(status) {
  if (status === "cheap") {
    return {
      cardBorder:
        "border-2 border-emerald-500/80 dark:border-emerald-500/70 bg-emerald-50/30 dark:bg-emerald-950/15",
      badgeClass:
        "bg-emerald-600 text-white shadow-sm",
      accentText: "text-emerald-700 dark:text-emerald-400",
      icon: "trending-down",
    };
  }
  if (status === "expensive") {
    return {
      cardBorder:
        "border-2 border-rose-500/80 dark:border-rose-500/70 bg-rose-50/30 dark:bg-rose-950/15",
      badgeClass:
        "bg-rose-600 text-white shadow-sm",
      accentText: "text-rose-700 dark:text-rose-400",
      icon: "trending-up",
    };
  }
  return {
    cardBorder:
      "border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/70",
    badgeClass:
      "bg-slate-600/10 text-slate-700 dark:bg-slate-700/60 dark:text-slate-200 border border-slate-300/80 dark:border-slate-600/70",
    accentText: "text-slate-600 dark:text-slate-300",
    icon: "minus",
  };
}

/** 渲染「攤商開價快算器」的即時判定結果 HTML（不需整頁重繪即可直接更新 DOM） */
function renderVendorEvaluationHtml(vendorPrice, crop) {
  const evaluation = evaluateVendorQuote(vendorPrice, crop.retailMin, crop.retailMax);
  if (!evaluation) {
    return `
      <div class="text-xs text-zinc-500 dark:text-zinc-400 flex items-center gap-1.5 pt-1">
        <i data-lucide="calculator" class="w-3.5 h-3.5 shrink-0"></i>
        <span>輸入攤位標價或老闆喊價，立即判斷貴不貴（建議區間 ${crop.retailMin} ~ ${crop.retailMax} 元/台斤）</span>
      </div>
    `;
  }

  // 計算視覺化價格條的標記位置（0% ~ 100%）
  const scaleMin = Math.max(0, Math.floor(crop.wholesalePerCatty * 0.8));
  const scaleMax = Math.max(crop.retailMax + 20, Math.ceil(crop.retailMax * 1.45));
  const span = Math.max(1, scaleMax - scaleMin);
  const clampPct = (val) => Math.max(2, Math.min(98, ((val - scaleMin) / span) * 100));
  const fairLeftPct = clampPct(crop.retailMin);
  const fairRightPct = clampPct(crop.retailMax);
  const quotePct = clampPct(Number(vendorPrice));

  let boxClass = "";
  let iconName = "check-circle-2";
  let markerClass = "";

  if (evaluation.level === "bargain") {
    boxClass =
      "bg-emerald-600 text-white border border-emerald-700 shadow-sm";
    iconName = "badge-check";
    markerClass = "bg-emerald-500 ring-emerald-200";
  } else if (evaluation.level === "fair") {
    boxClass =
      "bg-sky-600 text-white border border-sky-700 shadow-sm";
    iconName = "thumbs-up";
    markerClass = "bg-sky-500 ring-sky-200";
  } else {
    boxClass =
      "bg-rose-600 text-white border border-rose-700 shadow-sm";
    iconName = "alert-triangle";
    markerClass = "bg-rose-500 ring-rose-200";
  }

  return `
    <div class="rounded-xl px-3.5 py-3 ${boxClass} transition-all">
      <div class="flex items-start gap-2.5">
        <i data-lucide="${iconName}" class="w-5 h-5 shrink-0 mt-0.5"></i>
        <div class="min-w-0 flex-1">
          <div class="text-sm sm:text-base font-bold leading-snug">${escapeHtml(evaluation.title)}</div>
          <div class="text-xs opacity-90 mt-0.5">${escapeHtml(evaluation.detail)}</div>
        </div>
      </div>
    </div>

    <!-- 價格定位條 -->
    <div class="mt-2.5 px-0.5">
      <div class="relative h-2.5 rounded-full bg-zinc-200 dark:bg-zinc-800 overflow-visible">
        <div
          class="absolute top-0 bottom-0 rounded-full bg-sky-400/55 dark:bg-sky-500/45"
          style="left: ${fairLeftPct}%; width: ${Math.max(4, fairRightPct - fairLeftPct)}%;"
          title="合理零售區間"
        ></div>
        <div
          class="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-4 h-4 rounded-full border-2 border-white dark:border-zinc-950 ring-2 ${markerClass} shadow"
          style="left: ${quotePct}%;"
          title="攤商開價：${escapeHtml(vendorPrice)} 元/台斤"
        ></div>
      </div>
      <div class="flex items-center justify-between text-[11px] text-zinc-500 dark:text-zinc-400 mt-1 tabular-nums">
        <span>批發 $${crop.wholesalePerCatty}</span>
        <span class="font-semibold text-sky-700 dark:text-sky-400">合理 $${crop.retailMin}~$${crop.retailMax}</span>
        <span class="font-bold text-zinc-900 dark:text-zinc-100">開價 $${escapeHtml(vendorPrice)}</span>
      </div>
    </div>
  `;
}

/** 將指定作物加入（或更新）今日採買清單 */
function addCropToShoppingList(crop) {
  if (!crop) return;
  const existing = shoppingList.find((item) => item.officialName === crop.officialName);
  if (existing) {
    existing.qty = Math.round((existing.qty + 0.5) * 10) / 10;
    existing.retailMin = crop.retailMin;
    existing.retailMax = crop.retailMax;
    existing.wholesalePerCatty = crop.wholesalePerCatty;
    existing.checked = false;
    saveShoppingList();
    showToast(`「${crop.displayName}」數量已增加至 ${formatQty(existing.qty)} 台斤`);
  } else {
    shoppingList.push({
      officialName: crop.officialName,
      displayName: crop.displayName,
      commonName: crop.commonName || "",
      qty: 1,
      retailMin: crop.retailMin,
      retailMax: crop.retailMax,
      wholesalePerCatty: crop.wholesalePerCatty,
      status: crop.status,
      marketName: selectedMarket,
      checked: false,
      addedAt: Date.now(),
    });
    saveShoppingList();
    showToast(`已加入今日清單：${crop.displayName}（1 台斤）`);
  }
  renderCartBar();
  syncAddButtonsState();
}

/** 當切換市場載入新行情時，同步更新採買清單內對應作物的最新參考價區間 */
function syncShoppingListPricesWithLatest() {
  if (!analyzedCrops.length || !shoppingList.length) return;
  const cropByOfficial = new Map(analyzedCrops.map((c) => [c.officialName, c]));
  let changed = false;
  for (const item of shoppingList) {
    const latest = cropByOfficial.get(item.officialName);
    if (latest) {
      if (
        item.retailMin !== latest.retailMin ||
        item.retailMax !== latest.retailMax ||
        item.wholesalePerCatty !== latest.wholesalePerCatty
      ) {
        item.retailMin = latest.retailMin;
        item.retailMax = latest.retailMax;
        item.wholesalePerCatty = latest.wholesalePerCatty;
        item.marketName = selectedMarket;
        changed = true;
      }
    }
  }
  if (changed) {
    saveShoppingList();
  }
}

/** 僅更新畫面上的「加入清單」按鈕狀態，避免整區重繪干擾輸入焦點 */
function syncAddButtonsState() {
  if (!currentContainer) return;
  const qtyByOfficial = new Map(shoppingList.map((i) => [i.officialName, i.qty]));
  currentContainer.querySelectorAll("[data-add-crop]").forEach((btn) => {
    const official = btn.getAttribute("data-add-crop");
    const qty = qtyByOfficial.get(official);
    if (qty) {
      btn.classList.add(
        "bg-emerald-600",
        "hover:bg-emerald-700",
        "text-white",
        "border-emerald-600"
      );
      btn.classList.remove(
        "bg-zinc-900",
        "hover:bg-zinc-800",
        "dark:bg-zinc-100",
        "dark:text-zinc-900"
      );
      btn.innerHTML = `<i data-lucide="check" class="w-4 h-4"></i><span>已在清單 (${formatQty(qty)}斤)</span>`;
    } else {
      btn.classList.remove(
        "bg-emerald-600",
        "hover:bg-emerald-700",
        "border-emerald-600"
      );
      btn.classList.add(
        "bg-zinc-900",
        "hover:bg-zinc-800",
        "text-white",
        "dark:bg-zinc-100",
        "dark:text-zinc-900"
      );
      btn.innerHTML = `<i data-lucide="plus" class="w-4 h-4"></i><span>加入清單</span>`;
    }
  });
  refreshIcons();
}

/** 移除任何舊版殘留之固定底部浮動採買列，改由買菜行情卡片內聯區塊承載 */
function cleanupFloatingCartHost() {
  const legacy = document.getElementById("market-cart-drawer-host");
  if (legacy) {
    legacy.remove();
  }
  cartBarHost = null;
}

/** 渲染區塊 C：今日採買清單與預算試算（僅內嵌於「今日買菜行情與比價」卡片內部，絕不懸浮於網頁底部） */
function renderCartBar() {
  cleanupFloatingCartHost();
  if (!currentContainer) return;
  const host = currentContainer.querySelector("#market-inline-cart-host");
  if (!host) return;

  // 若清單為空則不佔用畫面空間，避免底部或頁面多出常駐清單區塊
  if (shoppingList.length === 0) {
    host.innerHTML = "";
    return;
  }

  const totals = calculateShoppingListTotals(shoppingList);

  const itemsHtml = shoppingList
    .map((item) => {
      const subMin = Math.round(item.retailMin * item.qty);
      const subMax = Math.round(item.retailMax * item.qty);
      const checkedStyle = item.checked
        ? "opacity-55 bg-zinc-50/80 dark:bg-zinc-900/40"
        : "bg-white dark:bg-zinc-900";
      const titleDecoration = item.checked ? "line-through text-zinc-400" : "text-zinc-900 dark:text-zinc-100";
      return `
        <div class="rounded-xl border border-zinc-200/80 dark:border-zinc-800 p-3 flex items-center gap-2.5 ${checkedStyle} transition-opacity">
          <button
            type="button"
            data-cart-toggle="${escapeHtml(item.officialName)}"
            aria-label="標記${escapeHtml(item.displayName)}已購買"
            class="w-7 h-7 rounded-lg border-2 flex items-center justify-center shrink-0 transition-colors ${
              item.checked
                ? "bg-emerald-600 border-emerald-600 text-white"
                : "border-zinc-300 dark:border-zinc-600 hover:border-emerald-500"
            }"
          >
            ${item.checked ? '<i data-lucide="check" class="w-4 h-4"></i>' : ""}
          </button>

          <div class="min-w-0 flex-1">
            <div class="flex items-baseline gap-1.5 flex-wrap">
              <span class="text-sm font-bold truncate ${titleDecoration}">${escapeHtml(item.displayName)}</span>
              ${
                item.commonName && item.commonName !== item.officialName
                  ? `<span class="text-[11px] text-zinc-400">${escapeHtml(item.officialName)}</span>`
                  : ""
              }
            </div>
            <div class="text-xs text-zinc-500 dark:text-zinc-400 tabular-nums mt-0.5">
              單價 $${item.retailMin}~$${item.retailMax}/斤 ·
              <strong class="text-zinc-800 dark:text-zinc-200">小計 $${subMin}~$${subMax}</strong>
            </div>
          </div>

          <!-- 0.5 台斤步進按鈕（大觸控目標） -->
          <div class="flex items-center gap-1 shrink-0">
            <button
              type="button"
              data-cart-step="${escapeHtml(item.officialName)}"
              data-delta="-0.5"
              aria-label="減少 0.5 台斤"
              class="w-9 h-9 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-800 hover:bg-zinc-200 dark:hover:bg-zinc-700 flex items-center justify-center text-base font-bold text-zinc-800 dark:text-zinc-100 active:scale-95 transition-transform"
            >−</button>
            <span class="min-w-[46px] text-center text-xs font-bold tabular-nums text-zinc-900 dark:text-zinc-100">${formatQty(item.qty)}斤</span>
            <button
              type="button"
              data-cart-step="${escapeHtml(item.officialName)}"
              data-delta="0.5"
              aria-label="增加 0.5 台斤"
              class="w-9 h-9 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-800 hover:bg-zinc-200 dark:hover:bg-zinc-700 flex items-center justify-center text-base font-bold text-zinc-800 dark:text-zinc-100 active:scale-95 transition-transform"
            >＋</button>
            <button
              type="button"
              data-cart-remove="${escapeHtml(item.officialName)}"
              aria-label="移除品項"
              class="w-8 h-9 rounded-lg text-zinc-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 flex items-center justify-center transition-colors ml-0.5"
            >
              <i data-lucide="trash-2" class="w-4 h-4"></i>
            </button>
          </div>
        </div>
      `;
    })
    .join("");

  host.innerHTML = `
    <div
      id="market-inline-cart"
      class="mt-6 rounded-2xl border border-emerald-200/90 dark:border-emerald-900/80 bg-emerald-50/40 dark:bg-zinc-950/70 overflow-hidden"
      aria-label="今日採買預算試算"
    >
      <button
        type="button"
        id="btn-toggle-market-cart"
        class="w-full px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-emerald-50/80 dark:hover:bg-zinc-800/50 transition-colors cursor-pointer"
        aria-expanded="${isCartExpanded ? "true" : "false"}"
      >
        <div class="flex items-center gap-2.5 min-w-0">
          <div class="relative w-9 h-9 rounded-xl bg-emerald-600 text-white flex items-center justify-center shrink-0 shadow-sm">
            <i data-lucide="shopping-basket" class="w-4 h-4"></i>
            <span class="absolute -top-1.5 -right-1.5 min-w-[20px] h-5 px-1 rounded-full bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 text-[11px] font-extrabold flex items-center justify-center tabular-nums">${totals.count}</span>
          </div>
          <div class="min-w-0">
            <div class="text-xs font-semibold text-zinc-500 dark:text-zinc-400 flex items-center gap-1.5">
              <span>行情預算試算清單</span>
              <span class="text-emerald-600 dark:text-emerald-400">已買 ${totals.checkedCount}/${totals.count}</span>
            </div>
            <div class="text-sm sm:text-base font-extrabold text-zinc-900 dark:text-zinc-50 tabular-nums truncate">
              預估 $${totals.totalMin.toLocaleString("zh-TW")} ~ $${totals.totalMax.toLocaleString("zh-TW")}
            </div>
          </div>
        </div>

        <div class="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-white dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 text-xs font-semibold text-zinc-700 dark:text-zinc-200 shrink-0">
          <span>${isCartExpanded ? "收合" : "展開明細"}</span>
          <i data-lucide="${isCartExpanded ? "chevron-up" : "chevron-down"}" class="w-4 h-4"></i>
        </div>
      </button>

      ${
        isCartExpanded
          ? `
        <div class="border-t border-emerald-200/70 dark:border-zinc-800 px-3.5 py-3 space-y-3 bg-white/80 dark:bg-zinc-900/60">
          <div class="grid grid-cols-2 gap-2 text-xs">
            <div class="rounded-xl bg-emerald-50/80 dark:bg-emerald-950/30 border border-emerald-200/70 dark:border-emerald-900 px-3 py-2">
              <div class="text-[11px] text-emerald-700 dark:text-emerald-300">全部預估花費區間</div>
              <div class="text-sm font-extrabold text-emerald-900 dark:text-emerald-200 tabular-nums mt-0.5">$${totals.totalMin.toLocaleString("zh-TW")} ~ $${totals.totalMax.toLocaleString("zh-TW")}</div>
            </div>
            <div class="rounded-xl bg-sky-50/80 dark:bg-sky-950/30 border border-sky-200/70 dark:border-sky-900 px-3 py-2">
              <div class="text-[11px] text-sky-700 dark:text-sky-300">尚未購買 (${totals.remainingCount} 項)</div>
              <div class="text-sm font-extrabold text-sky-900 dark:text-sky-200 tabular-nums mt-0.5">$${totals.remainingMin.toLocaleString("zh-TW")} ~ $${totals.remainingMax.toLocaleString("zh-TW")}</div>
            </div>
          </div>

          <div class="max-h-[36vh] overflow-y-auto custom-scrollbar space-y-2 pr-0.5">
            ${itemsHtml}
          </div>

          <div class="pt-2 border-t border-zinc-200/80 dark:border-zinc-800 flex items-center justify-between gap-2">
            <button type="button" id="btn-cart-clear-checked" class="ui-btn-secondary !h-9 text-xs ${
              totals.checkedCount === 0 ? "opacity-45 pointer-events-none" : ""
            }">
              <i data-lucide="check-check" class="w-3.5 h-3.5"></i>
              <span>清除已買 (${totals.checkedCount})</span>
            </button>
            <button type="button" id="btn-cart-clear-all" class="text-xs font-semibold text-rose-600 dark:text-rose-400 hover:underline px-2 py-1.5">
              清空全部
            </button>
          </div>
        </div>
      `
          : ""
      }
    </div>
  `;

  // 綁定區塊 C 內聯事件
  const toggleBtn = host.querySelector("#btn-toggle-market-cart");
  if (toggleBtn) {
    toggleBtn.addEventListener("click", () => {
      isCartExpanded = !isCartExpanded;
      saveCartExpanded();
      renderCartBar();
    });
  }

  host.querySelectorAll("[data-cart-toggle]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const name = btn.getAttribute("data-cart-toggle");
      const target = shoppingList.find((i) => i.officialName === name);
      if (target) {
        target.checked = !target.checked;
        saveShoppingList();
        renderCartBar();
      }
    });
  });

  host.querySelectorAll("[data-cart-step]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const name = btn.getAttribute("data-cart-step");
      const delta = parseFloat(btn.getAttribute("data-delta") || "0");
      const target = shoppingList.find((i) => i.officialName === name);
      if (target) {
        const nextQty = Math.round((target.qty + delta) * 10) / 10;
        if (nextQty < 0.5) {
          shoppingList = shoppingList.filter((i) => i.officialName !== name);
          showToast(`已從清單移除「${target.displayName}」`);
        } else {
          target.qty = nextQty;
        }
        saveShoppingList();
        renderCartBar();
        syncAddButtonsState();
      }
    });
  });

  host.querySelectorAll("[data-cart-remove]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const name = btn.getAttribute("data-cart-remove");
      const target = shoppingList.find((i) => i.officialName === name);
      shoppingList = shoppingList.filter((i) => i.officialName !== name);
      saveShoppingList();
      if (target) showToast(`已移除「${target.displayName}」`);
      renderCartBar();
      syncAddButtonsState();
    });
  });

  const clearCheckedBtn = host.querySelector("#btn-cart-clear-checked");
  if (clearCheckedBtn) {
    clearCheckedBtn.addEventListener("click", () => {
      shoppingList = shoppingList.filter((i) => !i.checked);
      saveShoppingList();
      renderCartBar();
      syncAddButtonsState();
      showToast("已清除所有已購買品項");
    });
  }

  const clearAllBtn = host.querySelector("#btn-cart-clear-all");
  if (clearAllBtn) {
    clearAllBtn.addEventListener("click", () => {
      shoppingList = [];
      saveShoppingList();
      renderCartBar();
      syncAddButtonsState();
      showToast("已清空行情預算試算清單");
    });
  }

  refreshIcons();
}

/** 渲染區塊 B 的搜尋結果清單與攤商開價快算器（獨立更新，不影響搜尋輸入框焦點） */
function renderSearchResultsSection() {
  if (!currentContainer) return;
  const resultsWrap = currentContainer.querySelector("#market-search-results-wrap");
  if (!resultsWrap) return;

  if (!analyzedCrops.length) {
    resultsWrap.innerHTML = "";
    return;
  }

  const searchRes = searchCropsWithAlias(analyzedCrops, searchQuery, analyzedVarieties);
  const qtyByOfficial = new Map(shoppingList.map((i) => [i.officialName, i.qty]));

  if (!searchRes.query) {
    // 預設未搜尋時，提供單手快速引導提示 + 最熱門 2 項即時比價範例
    const featured = topSeasonalPicks.slice(0, 2);
    resultsWrap.innerHTML = `
      <div class="rounded-xl border border-dashed border-zinc-300 dark:border-zinc-700 bg-zinc-50/70 dark:bg-zinc-950/40 p-4 text-xs text-zinc-600 dark:text-zinc-400 space-y-2">
        <div class="flex items-center gap-2 font-semibold text-zinc-800 dark:text-zinc-200">
          <i data-lucide="scale" class="w-4 h-4 text-emerald-600 dark:text-emerald-400"></i>
          <span>站到菜攤前，點上方快選標籤或輸入俗名立即查價！</span>
        </div>
        <p class="leading-relaxed">
          支援台灣俗名自動轉換（例如輸入「高麗菜」→「甘藍」、「大陸妹」→「萵苣菜」、「地瓜葉」→「甘薯葉」、「四季豆」→「敏豆」），輸入攤商開價即可秒判是否買貴。
        </p>
        ${
          featured.length
            ? `<div class="pt-1 flex items-center gap-2 flex-wrap">
                <span class="text-[11px] text-zinc-500">試試即時比價：</span>
                ${featured
                  .map(
                    (c) => `
                  <button type="button" data-quick-search="${escapeHtml(c.commonName || c.officialName)}" class="px-2.5 py-1 rounded-lg bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 text-xs font-semibold text-zinc-800 dark:text-zinc-200 hover:border-emerald-500 transition-colors">
                    ${escapeHtml(c.displayName)}（$${c.retailMin}~$${c.retailMax}/斤）
                  </button>
                `
                  )
                  .join("")}
              </div>`
            : ""
        }
      </div>
    `;
    bindQuickSearchButtons(resultsWrap);
    refreshIcons();
    return;
  }

  const aliasBannerHtml = searchRes.matchedVarietyRule
    ? `
      <div class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200/80 dark:border-emerald-800 text-xs font-medium text-emerald-800 dark:text-emerald-300">
        <i data-lucide="tag" class="w-3.5 h-3.5 shrink-0"></i>
        <span>品種代碼精準比對：<strong>${escapeHtml(searchRes.matchedVarietyRule.label)}</strong></span>
      </div>
    `
    : searchRes.isFallbackMode
    ? `
      <div class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-amber-50 dark:bg-amber-950/50 border border-amber-200/80 dark:border-amber-800 text-xs font-medium text-amber-800 dark:text-amber-200">
        <i data-lucide="info" class="w-3.5 h-3.5 shrink-0"></i>
        <span>查無單一品種獨立代碼，已自動降級顯示<strong>${escapeHtml(searchRes.fallbackCategoryLabel || "水果大類")}</strong>通用批發參考價</span>
      </div>
    `
    : searchRes.matchedAlias
    ? `
      <div class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-sky-50 dark:bg-sky-950/50 border border-sky-200/80 dark:border-sky-800 text-xs font-medium text-sky-800 dark:text-sky-300">
        <i data-lucide="arrow-right-left" class="w-3.5 h-3.5 shrink-0"></i>
        <span>俗名自動轉換：<strong>${escapeHtml(searchRes.matchedAlias)}</strong> → <strong>${escapeHtml(searchRes.mappedOfficialNames.join(" / "))}</strong></span>
      </div>
    `
    : "";

  if (searchRes.results.length === 0) {
    resultsWrap.innerHTML = `
      ${aliasBannerHtml ? `<div class="mb-3">${aliasBannerHtml}</div>` : ""}
      <div class="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-950/40 p-5 text-center space-y-1.5">
        <div class="text-sm font-bold text-zinc-800 dark:text-zinc-200">「${escapeHtml(searchRes.query)}」在 ${escapeHtml(selectedMarket)} 近期查無交易紀錄</div>
        <p class="text-xs text-zinc-500 dark:text-zinc-400">可能因非產季、該批發市場無此品項成交，或嘗試切換上方市場（如「台北一」品項最齊全）。</p>
      </div>
    `;
    refreshIcons();
    return;
  }

  const resultLookup = new Map();
  const cardsHtml = searchRes.results
    .map((crop) => {
      const cardKey = crop.itemKey || crop.officialName;
      resultLookup.set(cardKey, crop);
      const st = getStatusStyles(crop.status);
      const savedQuote = vendorQuoteMap[cardKey] ?? "";
      const inCartQty = qtyByOfficial.get(crop.officialName);
      const varietyNote =
        crop.matchType === "exact_variety"
          ? `單一品種精準報價${crop.cropCode ? `（作物代號 ${crop.cropCode}）` : ""}`
          : crop.isFallbackCategory
          ? `大類替代參考（${crop.rawCropName || crop.officialName}${crop.cropCode ? ` · 代號 ${crop.cropCode}` : ""}）`
          : crop.varieties.length > 0
          ? `合併 ${crop.varieties.length} 品種：${crop.varieties.slice(0, 4).join("、")}${
              crop.varieties.length > 4 ? "…" : ""
            }`
          : "單一品項加權";

      const fallbackNoticeHtml = crop.isFallbackCategory
        ? `
          <div class="rounded-xl bg-amber-50/90 dark:bg-amber-950/40 border border-amber-200/90 dark:border-amber-800/80 px-3 py-2 text-[11px] leading-relaxed text-amber-900 dark:text-amber-200 space-y-0.5" data-fallback-notice="true">
            <p class="font-medium">${escapeHtml(crop.fallbackNotice || VARIETY_FALLBACK_NOTICE)}</p>
            <p class="text-[10px] text-amber-700/90 dark:text-amber-300/80">${escapeHtml(crop.priceBasisLabel || AUCTION_PRICE_BASIS_LABEL)}</p>
          </div>
        `
        : `
          <div class="text-[11px] text-zinc-500 dark:text-zinc-400 flex items-center justify-between gap-2 flex-wrap px-0.5">
            <span>${escapeHtml(crop.priceBasisLabel || AUCTION_PRICE_BASIS_LABEL)}</span>
            ${
              crop.cropCode
                ? `<span class="font-mono text-[10px] px-1.5 py-0.5 rounded bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300">作物代號 ${escapeHtml(crop.cropCode)}</span>`
                : ""
            }
          </div>
        `;

      return `
        <div class="rounded-2xl p-4 ${st.cardBorder} shadow-sm space-y-3.5" data-search-card="${escapeHtml(cardKey)}">
          <!-- 作物名稱與燈號 -->
          <div class="flex items-start justify-between gap-2.5">
            <div class="min-w-0">
              <div class="flex items-center gap-2 flex-wrap">
                <h4 class="text-lg font-extrabold tracking-tight text-zinc-900 dark:text-zinc-50">${escapeHtml(crop.displayName)}</h4>
                ${
                  crop.cropCode
                    ? `<span class="px-2 py-0.5 rounded-md bg-emerald-100 dark:bg-emerald-950/70 text-[11px] font-bold font-mono text-emerald-800 dark:text-emerald-300">代號 ${escapeHtml(crop.cropCode)}</span>`
                    : ""
                }
                ${
                  crop.commonName && crop.commonName !== crop.officialName && !crop.cropCode
                    ? `<span class="px-2 py-0.5 rounded-md bg-zinc-100 dark:bg-zinc-800 text-[11px] font-semibold text-zinc-600 dark:text-zinc-300">正式名：${escapeHtml(crop.officialName)}</span>`
                    : ""
                }
              </div>
              <p class="text-[11px] text-zinc-500 dark:text-zinc-400 mt-0.5 truncate">${escapeHtml(varietyNote)} · 交易量 ${formatVolume(crop.totalVolume)}</p>
            </div>
            <span class="shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-bold ${st.badgeClass}">
              <i data-lucide="${st.icon}" class="w-3.5 h-3.5"></i>
              <span>${escapeHtml(crop.badgeText)}</span>
            </span>
          </div>

          <!-- 價格摘要格 -->
          <div class="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
            <div class="col-span-2 sm:col-span-1 rounded-xl bg-zinc-900 dark:bg-zinc-950 text-white p-3">
              <div class="text-[11px] text-zinc-300">建議市場零售區間</div>
              <div class="text-xl font-extrabold tabular-nums mt-0.5 leading-tight">
                ${crop.retailMin} ~ ${crop.retailMax} <span class="text-xs font-medium text-zinc-300">元/台斤</span>
              </div>
            </div>
            <div class="rounded-xl bg-zinc-100/90 dark:bg-zinc-800/70 p-3">
              <div class="text-[11px] text-zinc-500 dark:text-zinc-400">當日平均價</div>
              <div class="text-base font-bold text-zinc-900 dark:text-zinc-100 tabular-nums mt-0.5">
                ${crop.wholesalePerCatty} <span class="text-xs font-normal text-zinc-500">元/台斤</span>
              </div>
              <div class="text-[11px] text-zinc-500 dark:text-zinc-400 tabular-nums">${crop.avgPricePerKg} 元/公斤</div>
            </div>
            <div class="rounded-xl bg-zinc-100/90 dark:bg-zinc-800/70 p-3">
              <div class="text-[11px] text-zinc-500 dark:text-zinc-400">近 ${crop.tradingDaysCount} 日基準均價</div>
              <div class="text-base font-bold text-zinc-900 dark:text-zinc-100 tabular-nums mt-0.5">
                ${crop.baseline7dPerCatty} <span class="text-xs font-normal text-zinc-500">元/台斤</span>
              </div>
              <div class="text-[11px] font-semibold ${st.accentText} tabular-nums">較均價 ${escapeHtml(crop.shortTrendText)}</div>
            </div>
          </div>

          <!-- 上／中／下價（農業部 ID: 037 批發早市拍賣明細） -->
          <div class="grid grid-cols-3 gap-2 text-center tabular-nums">
            <div class="rounded-xl border ${crop.isFallbackCategory ? "border-amber-300/90 dark:border-amber-700 bg-amber-50/70 dark:bg-amber-950/30" : "border-zinc-200/80 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-950/40"} px-2.5 py-2">
              <div class="text-[10px] font-semibold ${crop.isFallbackCategory ? "text-amber-700 dark:text-amber-300" : "text-zinc-500 dark:text-zinc-400"}">上價${crop.isFallbackCategory ? "（頂級指標）" : ""}</div>
              <div class="text-sm font-extrabold text-zinc-900 dark:text-zinc-100 mt-0.5">${crop.upperPricePerKg} <span class="text-[10px] font-normal text-zinc-500">元/kg</span></div>
              <div class="text-[10px] text-zinc-400">約 ${crop.upperPerCatty ?? Math.max(1, Math.round(crop.upperPricePerKg * 0.6))} 元/斤</div>
            </div>
            <div class="rounded-xl border border-zinc-200/80 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-950/40 px-2.5 py-2">
              <div class="text-[10px] font-semibold text-zinc-500 dark:text-zinc-400">中價</div>
              <div class="text-sm font-extrabold text-zinc-900 dark:text-zinc-100 mt-0.5">${crop.middlePricePerKg} <span class="text-[10px] font-normal text-zinc-500">元/kg</span></div>
              <div class="text-[10px] text-zinc-400">約 ${crop.middlePerCatty ?? Math.max(1, Math.round(crop.middlePricePerKg * 0.6))} 元/斤</div>
            </div>
            <div class="rounded-xl border border-zinc-200/80 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-950/40 px-2.5 py-2">
              <div class="text-[10px] font-semibold text-zinc-500 dark:text-zinc-400">下價</div>
              <div class="text-sm font-extrabold text-zinc-900 dark:text-zinc-100 mt-0.5">${crop.lowerPricePerKg} <span class="text-[10px] font-normal text-zinc-500">元/kg</span></div>
              <div class="text-[10px] text-zinc-400">約 ${crop.lowerPerCatty ?? Math.max(1, Math.round(crop.lowerPricePerKg * 0.6))} 元/斤</div>
            </div>
          </div>

          ${fallbackNoticeHtml}

          <!-- 攤商開價快算器（核心互動，手機大輸入框） -->
          <div class="rounded-xl bg-zinc-50 dark:bg-zinc-950/70 border border-zinc-200/90 dark:border-zinc-800 p-3.5 space-y-2.5">
            <label for="vendor-input-${escapeHtml(cardKey)}" class="flex items-center justify-between text-xs font-bold text-zinc-800 dark:text-zinc-200">
              <span class="flex items-center gap-1.5">
                <i data-lucide="calculator" class="w-4 h-4 text-emerald-600 dark:text-emerald-400"></i>
                <span>攤商開價快算器</span>
              </span>
              <span class="text-[11px] font-normal text-zinc-500">單位：元／台斤</span>
            </label>

            <div class="flex items-center gap-2">
              <div class="relative flex-1">
                <input
                  id="vendor-input-${escapeHtml(cardKey)}"
                  type="number"
                  inputmode="decimal"
                  min="1"
                  step="1"
                  value="${escapeHtml(savedQuote)}"
                  data-vendor-input="${escapeHtml(cardKey)}"
                  placeholder="輸入攤商開價（元/台斤），例如 ${crop.retailMax + 5}"
                  class="w-full h-12 pl-3.5 pr-16 rounded-xl border-2 border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-zinc-900 dark:text-zinc-50 text-lg font-extrabold tabular-nums focus:border-emerald-600 dark:focus:border-emerald-400 focus:outline-none transition-colors"
                />
                <span class="absolute right-3.5 top-1/2 -translate-y-1/2 text-xs font-semibold text-zinc-400 pointer-events-none">元/台斤</span>
              </div>
              <button
                type="button"
                data-vendor-clear="${escapeHtml(cardKey)}"
                class="h-12 px-3 rounded-xl border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 text-xs font-semibold shrink-0"
                title="清除輸入"
              >清除</button>
            </div>

            <div data-vendor-result="${escapeHtml(cardKey)}">
              ${renderVendorEvaluationHtml(savedQuote, crop)}
            </div>
          </div>

          <!-- 加入採買清單大按鈕 -->
          <div class="flex items-center gap-2">
            <button
              type="button"
              data-add-crop="${escapeHtml(crop.officialName)}"
              data-add-result-key="${escapeHtml(cardKey)}"
              class="flex-1 min-h-[44px] px-4 rounded-xl text-sm font-bold flex items-center justify-center gap-1.5 transition-colors active:scale-[0.99] ${
                inCartQty
                  ? "bg-emerald-600 hover:bg-emerald-700 text-white"
                  : "bg-zinc-900 hover:bg-zinc-800 text-white dark:bg-zinc-100 dark:text-zinc-900"
              }"
            >
              <i data-lucide="${inCartQty ? "check" : "plus"}" class="w-4 h-4"></i>
              <span>${inCartQty ? `已在清單 (${formatQty(inCartQty)}斤)` : "加入清單"}</span>
            </button>
          </div>
        </div>
      `;
    })
    .join("");

  resultsWrap.innerHTML = `
    <div class="flex items-center justify-between gap-2 flex-wrap mb-3">
      ${aliasBannerHtml}
      <span class="text-xs text-zinc-500 dark:text-zinc-400 ml-auto">共找到 ${searchRes.results.length} 筆品項</span>
    </div>
    <div class="grid grid-cols-1 lg:grid-cols-2 gap-4">
      ${cardsHtml}
    </div>
  `;

  // 綁定開價輸入即時回饋（局部更新 result 區塊，絕不失去鍵盤焦點）
  resultsWrap.querySelectorAll("[data-vendor-input]").forEach((inputEl) => {
    const key = inputEl.getAttribute("data-vendor-input");
    const crop = resultLookup.get(key);
    const resultBox = resultsWrap.querySelector(`[data-vendor-result="${CSS.escape(key)}"]`);

    inputEl.addEventListener("input", () => {
      const val = inputEl.value.trim();
      vendorQuoteMap[key] = val;
      if (resultBox && crop) {
        resultBox.innerHTML = renderVendorEvaluationHtml(val, crop);
        refreshIcons();
      }
    });
  });

  resultsWrap.querySelectorAll("[data-vendor-clear]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const key = btn.getAttribute("data-vendor-clear");
      const crop = resultLookup.get(key);
      const inputEl = resultsWrap.querySelector(`[data-vendor-input="${CSS.escape(key)}"]`);
      const resultBox = resultsWrap.querySelector(`[data-vendor-result="${CSS.escape(key)}"]`);
      vendorQuoteMap[key] = "";
      if (inputEl) {
        inputEl.value = "";
        inputEl.focus();
      }
      if (resultBox && crop) {
        resultBox.innerHTML = renderVendorEvaluationHtml("", crop);
        refreshIcons();
      }
    });
  });

  resultsWrap.querySelectorAll("[data-add-result-key]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const key = btn.getAttribute("data-add-result-key");
      const crop = resultLookup.get(key);
      addCropToShoppingList(crop);
    });
  });

  refreshIcons();
}

function bindQuickSearchButtons(scopeEl) {
  scopeEl.querySelectorAll("[data-quick-search]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const term = btn.getAttribute("data-quick-search") || "";
      applySearchQuery(term, { focusVendorInput: false });
    });
  });
}

/** 程式化套用搜尋關鍵字（點 Chip 或 Top 5 比價鈕時呼叫） */
function applySearchQuery(term, { focusVendorInput = false } = {}) {
  searchQuery = term;
  if (!currentContainer) return;

  const inputEl = currentContainer.querySelector("#market-crop-search-input");
  const clearBtn = currentContainer.querySelector("#btn-market-search-clear");
  if (inputEl && inputEl.value !== term) {
    inputEl.value = term;
  }
  if (clearBtn) {
    clearBtn.classList.toggle("hidden", !term);
  }

  // 高亮已選中的快選 Chip
  currentContainer.querySelectorAll("[data-chip-term]").forEach((chip) => {
    const isActive = chip.getAttribute("data-chip-term") === term;
    chip.classList.toggle("bg-emerald-600", isActive);
    chip.classList.toggle("text-white", isActive);
    chip.classList.toggle("border-emerald-600", isActive);
    chip.classList.toggle("bg-white", !isActive);
    chip.classList.toggle("dark:bg-zinc-900", !isActive);
    chip.classList.toggle("text-zinc-700", !isActive);
    chip.classList.toggle("dark:text-zinc-200", !isActive);
  });

  renderSearchResultsSection();

  if (focusVendorInput) {
    const sectionB = currentContainer.querySelector("#market-section-search");
    if (sectionB) {
      sectionB.scrollIntoView({ behavior: "smooth", block: "start" });
    }
    setTimeout(() => {
      const firstVendorInput = currentContainer.querySelector("[data-vendor-input]");
      if (firstVendorInput) firstVendorInput.focus();
    }, 280);
  }
}

export const MarketPriceWidget = {
  id: "market",
  name: "今日買菜行情與比價",
  description: "農業部批發市場行情、當季 Top 5 推薦、台斤合理價換算、攤商開價快算器與預算清單",
  slotSelector: "#widget-slot-market",

  async mount(container) {
    currentContainer = container;
    this.bindGlobalViewWatcher();
    this.bindGlobalLocationListener();
    await this.loadMarketData(selectedMarket, { forceRefresh: false });
  },

  bindGlobalLocationListener() {
    if (marketLocationListenerBound) return;
    marketLocationListenerBound = true;
    window.addEventListener("dashboard:location-changed", async (evt) => {
      const reason = evt?.detail?.reason;
      const locState = evt?.detail?.state || getLocationState();
      if (reason === "locating") {
        isMarketLocating = true;
        this.render();
        return;
      }
      isMarketLocating = false;
      if (locState.mode === "gps" && locState.gps) {
        const nearestProduce = locState.gps.nearestProduceMarket;
        const nearestPork = locState.gps.nearestPorkMarket;
        if (nearestPork && nearestPork.value) {
          selectedPorkMarket = nearestPork.value;
          saveSelectedPorkMarket(nearestPork.value);
          if (livestockDataset) {
            this.recomputeLivestockAnalysis();
          }
        }
        if (nearestProduce && nearestProduce.value) {
          nearestMarketHint = `距當前位置約 ${nearestProduce.distanceKm} km`;
          if (nearestProduce.value !== selectedMarket) {
            await this.loadMarketData(nearestProduce.value, { forceRefresh: false });
            return;
          }
        }
      } else if (reason === "home_selected") {
        nearestMarketHint = "";
      }
      this.render();
      emitMarketSummary();
    });
  },

  async refresh() {
    await this.loadMarketData(selectedMarket, { forceRefresh: true });
  },

  bindGlobalViewWatcher() {
    const mainEl = document.getElementById("dashboard-main");
    if (!mainEl || mainEl.dataset.marketViewObserved === "1") return;
    mainEl.dataset.marketViewObserved = "1";
    const observer = new MutationObserver(() => {
      renderCartBar();
    });
    observer.observe(mainEl, { attributes: true, attributeFilter: ["data-active-view"] });
  },

  async loadMarketData(marketName, { forceRefresh = false } = {}) {
    selectedMarket = marketName;
    saveSelectedMarket(marketName);
    isLoading = true;
    loadError = null;
    this.render();

    try {
      dataset = await fetchMarketPriceDataset(marketName, { forceRefresh });
      const currentMonth = new Date().getMonth() + 1;
      analyzedCrops = buildAnalyzedCrops(dataset.aggregated, currentMonth);
      analyzedVarieties = buildAnalyzedVarieties(dataset.aggregated, currentMonth);
      topSeasonalPicks = selectTopSeasonalPicks(analyzedCrops, 5);
      syncShoppingListPricesWithLatest();
      isLoading = false;
      this.render();
      emitMarketSummary();
      if (forceRefresh) {
        showToast(`已更新「${marketName}」最新行情（交易日 ${dataset.latestTradeDate}）`);
      }
    } catch (err) {
      isLoading = false;
      loadError = err?.message || "無法取得農業部農產品交易行情資料";
      dataset = null;
      analyzedCrops = [];
      analyzedVarieties = [];
      topSeasonalPicks = [];
      this.render();
      emitMarketSummary();
    }
  },

  loadOfflineDemo() {
    dataset = buildOfflinePreviewDataset(selectedMarket);
    const currentMonth = new Date().getMonth() + 1;
    analyzedCrops = buildAnalyzedCrops(dataset.aggregated, currentMonth);
    analyzedVarieties = buildAnalyzedVarieties(dataset.aggregated, currentMonth);
    topSeasonalPicks = selectTopSeasonalPicks(analyzedCrops, 5);
    syncShoppingListPricesWithLatest();
    loadError = null;
    isLoading = false;
    this.render();
    emitMarketSummary();
    showToast("已載入離線示範行情（僅供介面與試算預覽）");
  },

  async loadLivestockData({ forceRefresh = false } = {}) {
    isLivestockLoading = true;
    livestockError = null;
    this.render();

    try {
      livestockDataset = await fetchLivestockDataset({ forceRefresh });
      this.recomputeLivestockAnalysis();
      isLivestockLoading = false;
      this.render();
      if (forceRefresh && livestockDataset?.latestTradeDate) {
        showToast(`已更新畜產／家禽／雞蛋最新行情（交易日 ${livestockDataset.latestTradeDate}）`);
      }
    } catch (err) {
      isLivestockLoading = false;
      livestockError = err?.message || "無法取得農業部毛豬與家禽交易行情資料";
      livestockDataset = null;
      porkAnalysis = null;
      poultryItems = [];
      retailAnalysis = null;
      this.render();
    }
  },

  loadOfflineLivestockDemo() {
    livestockDataset = buildOfflineLivestockPreviewDataset();
    this.recomputeLivestockAnalysis();
    livestockError = null;
    isLivestockLoading = false;
    this.render();
    showToast("已載入離線畜產示範行情（僅供介面與試算預覽）");
  },

  recomputeLivestockAnalysis() {
    if (!livestockDataset) return;
    porkAnalysis = buildPorkAnalysis(livestockDataset.porkRecords, selectedPorkMarket);
    poultryItems = buildPoultryAndEggsAnalysis({
      boiledEggsRecords: livestockDataset.boiledEggsRecords,
      redFeatherRecords: livestockDataset.redFeatherRecords,
      blackFeatherRecords: livestockDataset.blackFeatherRecords,
    });
    retailAnalysis = buildRetailCutsAnalysis(
      livestockDataset.retail615Records,
      porkAnalysis?.nationalAvgPerKg || 94.5,
      poultryItems
    );
  },

  async switchMarketTab(tabName) {
    if (tabName !== "produce" && tabName !== "livestock") return;
    activeMarketTab = tabName;
    if (tabName === "livestock" && !livestockDataset && !isLivestockLoading) {
      await this.loadLivestockData({ forceRefresh: false });
      return;
    }
    this.render();
  },

  render() {
    if (!currentContainer) return;

    const currentMonth = new Date().getMonth() + 1;
    const marketOptionsHtml = MARKETS.map(
      (m) =>
        `<option value="${escapeHtml(m.value)}" ${
          m.value === selectedMarket ? "selected" : ""
        }>${escapeHtml(m.label)}</option>`
    ).join("");

    const activeDataset = activeMarketTab === "livestock" ? livestockDataset : dataset;
    // 右上角交易日明確標示（休市自動遞補時額外加註提示）
    let tradeDateBadgeHtml = "";
    if (activeDataset?.latestTradeDate) {
      tradeDateBadgeHtml = `
        <div class="inline-flex items-center gap-1.5 flex-wrap justify-end">
          <span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-zinc-100 dark:bg-zinc-800 border border-zinc-200/80 dark:border-zinc-700 text-xs font-bold text-zinc-800 dark:text-zinc-100 tabular-nums">
            <i data-lucide="calendar-days" class="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400"></i>
            <span>顯示最近交易日：${escapeHtml(activeDataset.latestTradeDate)}</span>
          </span>
          ${
            activeDataset.isFallbackDate
              ? `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-amber-100 dark:bg-amber-950/70 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800 text-[11px] font-semibold">休市自動遞補</span>`
              : ""
          }
          ${
            activeDataset.fromCache
              ? `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-sky-50 dark:bg-sky-950/50 text-sky-700 dark:text-sky-300 text-[11px] font-medium">本日快取</span>`
              : ""
          }
        </div>
      `;
    }

    // 載入中骨架畫面
    const loadingHtml = `
      <div class="space-y-4 animate-pulse">
        <div class="h-6 w-48 rounded-lg bg-zinc-200 dark:bg-zinc-800"></div>
        <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3.5">
          ${Array.from({ length: 5 })
            .map(
              () => `
            <div class="rounded-2xl border border-zinc-200 dark:border-zinc-800 p-4 space-y-3">
              <div class="h-5 w-24 rounded bg-zinc-200 dark:bg-zinc-800"></div>
              <div class="h-8 w-32 rounded bg-zinc-200 dark:bg-zinc-800"></div>
              <div class="h-4 w-full rounded bg-zinc-200 dark:bg-zinc-800"></div>
              <div class="h-10 w-full rounded-xl bg-zinc-200 dark:bg-zinc-800"></div>
            </div>
          `
            )
            .join("")}
        </div>
      </div>
    `;

    // 錯誤與離線預覽畫面
    const errorHtml = `
      <div class="rounded-2xl border border-rose-200 dark:border-rose-900 bg-rose-50/70 dark:bg-rose-950/30 p-5 text-center space-y-3">
        <div class="w-11 h-11 rounded-2xl bg-rose-100 dark:bg-rose-900/60 text-rose-600 dark:text-rose-300 mx-auto flex items-center justify-center">
          <i data-lucide="wifi-off" class="w-5 h-5"></i>
        </div>
        <div>
          <h3 class="text-sm sm:text-base font-bold text-rose-900 dark:text-rose-200">暫時無法連線至農業部農產品交易行情 API</h3>
          <p class="text-xs text-rose-700/90 dark:text-rose-300/80 mt-1">
            原因：${escapeHtml(loadError || "伺服器忙碌或無網路連線")}（清晨 7:00～8:30 為尖峰時段，可稍後重試或於 constants.js 設定 CUSTOM_JSON_URL 靜態快取）
          </p>
        </div>
        <div class="flex items-center justify-center gap-2.5 flex-wrap pt-1">
          <button type="button" id="btn-market-retry" class="ui-btn-primary !h-10 px-4">
            <i data-lucide="refresh-cw" class="w-4 h-4"></i>
            <span>重新抓取即時行情</span>
          </button>
          <button type="button" id="btn-market-demo" class="ui-btn-secondary !h-10 px-4">
            <i data-lucide="sparkles" class="w-4 h-4"></i>
            <span>載入示範行情預覽（離線模式）</span>
          </button>
        </div>
      </div>
    `;

    // 區塊 A：當季前五名推薦蔬果卡片
    const qtyByOfficial = new Map(shoppingList.map((i) => [i.officialName, i.qty]));
    const top5CardsHtml = topSeasonalPicks
      .map((crop, idx) => {
        const st = getStatusStyles(crop.status);
        const inCartQty = qtyByOfficial.get(crop.officialName);
        return `
          <div class="rounded-2xl p-4 flex flex-col justify-between gap-3 ${st.cardBorder} shadow-sm transition-transform">
            <div class="space-y-2.5">
              <!-- 排名 + 種類 + 燈號標籤 -->
              <div class="flex items-center justify-between gap-2">
                <div class="flex items-center gap-1.5">
                  <span class="inline-flex items-center justify-center w-6 h-6 rounded-lg bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 text-xs font-extrabold tabular-nums">
                    ${idx + 1}
                  </span>
                  <span class="inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-bold ${
                    crop.isFruit
                      ? "bg-amber-100 text-amber-800 dark:bg-amber-950/70 dark:text-amber-300"
                      : "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300"
                  }">
                    ${crop.isFruit ? "🍎 水果" : "🥬 蔬菜"}
                  </span>
                </div>
                <span class="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold ${st.badgeClass}">
                  <i data-lucide="${st.icon}" class="w-3 h-3"></i>
                  <span>${escapeHtml(crop.badgeText)}</span>
                </span>
              </div>

              <!-- 俗名 + 正式名 -->
              <div>
                <h4 class="text-base sm:text-lg font-extrabold tracking-tight text-zinc-900 dark:text-zinc-50 leading-snug">
                  ${escapeHtml(crop.displayName)}
                </h4>
                <div class="text-[11px] text-zinc-500 dark:text-zinc-400 flex items-center gap-1.5 flex-wrap mt-0.5">
                  ${
                    crop.commonName && crop.commonName !== crop.officialName
                      ? `<span>正式名：${escapeHtml(crop.officialName)}</span>`
                      : `<span>批發品項</span>`
                  }
                  ${
                    crop.varieties.length > 1
                      ? `<span>· 合併 ${crop.varieties.length} 品種</span>`
                      : ""
                  }
                </div>
              </div>

              <!-- 建議市場零售區間（重點突出） -->
              <div class="rounded-xl bg-zinc-900/95 dark:bg-zinc-950 text-white px-3 py-2.5">
                <div class="text-[10px] uppercase tracking-wider text-zinc-300">建議市場零售區間</div>
                <div class="text-xl font-extrabold tabular-nums leading-tight mt-0.5">
                  ${crop.retailMin} ~ ${crop.retailMax} <span class="text-xs font-medium text-zinc-300">元/台斤</span>
                </div>
              </div>

              <!-- 批發台斤價 + 交易量 -->
              <div class="flex items-center justify-between text-xs text-zinc-600 dark:text-zinc-400 tabular-nums px-0.5">
                <span>批發 <strong class="text-zinc-900 dark:text-zinc-100">${crop.wholesalePerCatty}</strong> 元/斤</span>
                <span>量 ${formatVolume(crop.totalVolume)}</span>
              </div>
            </div>

            <!-- 單手大按鈕：加入清單 + 快速比價 -->
            <div class="flex items-center gap-2 pt-1">
              <button
                type="button"
                data-add-crop="${escapeHtml(crop.officialName)}"
                class="flex-1 min-h-[44px] px-3 rounded-xl text-xs sm:text-sm font-bold flex items-center justify-center gap-1 transition-colors active:scale-[0.98] ${
                  inCartQty
                    ? "bg-emerald-600 hover:bg-emerald-700 text-white"
                    : "bg-zinc-900 hover:bg-zinc-800 text-white dark:bg-zinc-100 dark:text-zinc-900"
                }"
              >
                <i data-lucide="${inCartQty ? "check" : "plus"}" class="w-4 h-4"></i>
                <span>${inCartQty ? `已加 (${formatQty(inCartQty)}斤)` : "加入清單"}</span>
              </button>
              <button
                type="button"
                data-compare-crop="${escapeHtml(crop.commonName || crop.officialName)}"
                class="min-h-[44px] px-3 rounded-xl border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 hover:bg-zinc-100 dark:hover:bg-zinc-800 text-xs font-bold text-zinc-700 dark:text-zinc-200 shrink-0 active:scale-[0.98] transition-transform"
                title="帶入攤商開價快算器"
              >
                比價
              </button>
            </div>
          </div>
        `;
      })
      .join("");

    // 快選 Chips（支援手機橫滑或換行，大拇指好點）
    const chipsHtml = QUICK_SEARCH_CHIPS.map((chip) => {
      const isActive = searchQuery === chip;
      return `
        <button
          type="button"
          data-chip-term="${escapeHtml(chip)}"
          class="shrink-0 min-h-[38px] px-3.5 rounded-full text-xs sm:text-sm font-semibold border transition-colors active:scale-95 ${
            isActive
              ? "bg-emerald-600 text-white border-emerald-600 shadow-sm"
              : "bg-white dark:bg-zinc-900 text-zinc-700 dark:text-zinc-200 border-zinc-200 dark:border-zinc-700 hover:border-emerald-500"
          }"
        >${escapeHtml(chip)}</button>
      `;
    }).join("");

    const warningBannerHtml =
      dataset?.warningMessage || dataset?.isDemoPreview
        ? `
        <div class="rounded-xl border border-amber-300/80 dark:border-amber-800 bg-amber-50/90 dark:bg-amber-950/40 px-3.5 py-2.5 text-xs text-amber-900 dark:text-amber-200 flex items-center justify-between gap-2 flex-wrap">
          <div class="flex items-center gap-2">
            <i data-lucide="info" class="w-4 h-4 shrink-0"></i>
            <span>${escapeHtml(
              dataset.warningMessage ||
                "目前為「離線示範行情預覽」模式（非即時政府資料），恢復網路後點擊右上角更新即可抓取最新行情。"
            )}</span>
          </div>
          ${
            dataset.isDemoPreview
              ? `<button type="button" id="btn-market-exit-demo" class="font-bold underline shrink-0">嘗試連線即時行情</button>`
              : ""
          }
        </div>
      `
        : "";

    const bodyContentHtml = isLoading
      ? loadingHtml
      : loadError
      ? errorHtml
      : `
        <div class="space-y-6">
          ${warningBannerHtml}

          <!-- 區塊 A（黃金首屏置頂）：即時蔬果查價搜尋與「攤商開價快算器」 -->
          <section id="market-section-search" aria-label="即時蔬果搜尋與攤商開價快算器" class="space-y-4">
            <div class="ui-search-dock space-y-3" data-search-theme="emerald">
              <div class="flex items-center justify-between gap-2 flex-wrap">
                <div class="flex items-center gap-2 flex-wrap">
                  <span class="ui-search-dock-pill">
                    <i data-lucide="search" class="w-3.5 h-3.5"></i>
                    <span>菜攤現場查價與比價搜尋</span>
                  </span>
                  <span class="text-xs text-zinc-500 dark:text-zinc-400">俗名自動轉換 · 輸入攤商開價秒判便宜或買貴</span>
                </div>
                <kbd class="ui-search-kbd" title="按 / 快速聚焦搜尋欄">/</kbd>
              </div>

              <!-- 醒目統一 Search Shell（text-base 防止手機自動縮放） -->
              <div class="ui-search-shell">
                <span class="ui-search-icon-badge">
                  <i data-lucide="search" class="w-4 h-4"></i>
                </span>
                <input
                  id="market-crop-search-input"
                  data-module-search-input
                  type="search"
                  autocomplete="off"
                  value="${escapeHtml(searchQuery)}"
                  placeholder="輸入菜名或俗名立即查價，如：高麗菜、大陸妹、地瓜葉、芭樂..."
                  class="ui-search-input"
                />
                <button
                  type="button"
                  id="btn-market-search-clear"
                  aria-label="清除搜尋"
                  class="ui-search-clear-btn ${searchQuery ? "" : "hidden"}"
                >
                  <i data-lucide="x" class="w-3.5 h-3.5"></i>
                  <span>清除</span>
                </button>
              </div>

              <!-- 常用蔬菜快選標籤 Chips（手機橫向順滑捲動 + 桌機自動換行） -->
              <div class="flex items-center gap-2 overflow-x-auto sm:flex-wrap pb-0.5 market-chips-scroll" aria-label="常用蔬果快選">
                <span class="text-[11px] font-bold text-emerald-700 dark:text-emerald-300 shrink-0">熱門快搜：</span>
                ${chipsHtml}
              </div>
            </div>

            <!-- 搜尋結果與開價快算器卡片區 -->
            <div id="market-search-results-wrap"></div>
          </section>

          <hr class="border-zinc-200/80 dark:border-zinc-800" />

          <!-- 區塊 B：當季前五名推薦蔬果 (Top 5 Seasonal Picks) -->
          <section aria-label="當季前五名推薦蔬果" class="space-y-3.5">
            <div class="flex items-end justify-between gap-2 flex-wrap">
              <div>
                <div class="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-950/70 text-emerald-800 dark:text-emerald-300 text-[11px] font-bold">
                  <i data-lucide="award" class="w-3.5 h-3.5"></i>
                  <span>${currentMonth} 月當季盛產・CP 值 Top 5</span>
                </div>
                <h3 class="text-base sm:text-lg font-extrabold tracking-tight text-zinc-900 dark:text-zinc-50 mt-1">
                  今日最推薦入手蔬果
                </h3>
                <p class="text-xs text-zinc-500 dark:text-zinc-400">
                  依當日交易量大＋較近 7 日均價跌幅排序，必含至少 1 組當季水果，已自動合併多品種並排除辛香料
                </p>
              </div>
              <div class="flex items-center gap-2 text-[11px] text-zinc-500 dark:text-zinc-400">
                <span class="inline-flex items-center gap-1"><span class="w-2.5 h-2.5 rounded-full bg-emerald-600"></span>便宜 ≥10%</span>
                <span class="inline-flex items-center gap-1"><span class="w-2.5 h-2.5 rounded-full bg-slate-400"></span>平穩</span>
                <span class="inline-flex items-center gap-1"><span class="w-2.5 h-2.5 rounded-full bg-rose-600"></span>偏貴 ≥15%</span>
              </div>
            </div>

            <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3.5">
              ${
                top5CardsHtml ||
                `<div class="col-span-full text-sm text-zinc-500 py-4 text-center">此市場當日無符合條件之當季蔬果資料</div>`
              }
            </div>
          </section>
        </div>
      `;

    const livestockBodyHtml = renderLivestockTabHtml({
      isLoading: isLivestockLoading,
      loadError: livestockError,
      dataset: livestockDataset,
      porkAnalysis,
      poultryItems,
      retailAnalysis,
      selectedPorkMarket,
      porkUnitMode,
      shoppingList,
      livestockVendorQuoteMap,
      livestockSearchQuery,
    });

    const tabBarHtml = `
      <div class="mb-5 flex items-center justify-between gap-3 flex-wrap">
        <div class="seg-tabs" role="tablist" aria-label="行情分類切換">
          <button type="button" role="tab" aria-selected="${activeMarketTab === "produce"}" data-market-tab="produce" class="seg-tab ${activeMarketTab === "produce" ? "active" : ""}">
            <i data-lucide="sprout" class="w-3.5 h-3.5"></i>
            <span>蔬果行情（果菜批發）</span>
          </button>
          <button type="button" role="tab" aria-selected="${activeMarketTab === "livestock"}" data-market-tab="livestock" class="seg-tab ${activeMarketTab === "livestock" ? "active" : ""}">
            <i data-lucide="beef" class="w-3.5 h-3.5"></i>
            <span>肉類・家禽・雞蛋行情</span>
          </button>
        </div>
        <span class="text-[11px] text-zinc-500 dark:text-zinc-400">蔬果與肉品皆可一併加入下方採買清單試算總預算</span>
      </div>
    `;

    currentContainer.innerHTML = `
      <article class="ui-card">
        <div class="ui-card-header !items-start sm:!items-center">
          <div class="flex items-center gap-3 min-w-0">
            <div class="w-10 h-10 rounded-xl bg-emerald-50 dark:bg-emerald-950/60 text-emerald-600 dark:text-emerald-400 border border-emerald-200/70 dark:border-emerald-900 flex items-center justify-center shrink-0">
              <i data-lucide="${activeMarketTab === "livestock" ? "beef" : "sprout"}" class="w-5 h-5"></i>
            </div>
            <div class="min-w-0">
              <h2 class="text-base sm:text-lg font-extrabold tracking-tight truncate">今日買菜行情與比價</h2>
              <p class="text-xs text-zinc-500 dark:text-zinc-400 truncate">農業部批發市場即時行情 · 蔬果、肉類、家禽、雞蛋與台斤比價</p>
            </div>
          </div>

          <!-- 市場選擇 + 當前位置自動選最近市場 + 右上角交易日明確標示 -->
          <div class="flex flex-col items-stretch sm:items-end gap-2 w-full sm:w-auto">
            <div class="flex items-center gap-2 w-full sm:w-auto flex-wrap">
              <button
                type="button"
                id="btn-market-gps"
                class="ui-btn-secondary !h-10 !px-3 shrink-0 !text-xs ${nearestMarketHint ? "!border-emerald-400 !text-emerald-700 dark:!text-emerald-300" : ""}"
                title="依手機／裝置目前 GPS 位置自動切換最近市場"
                ${isMarketLocating ? "disabled" : ""}
              >
                <i data-lucide="${isMarketLocating ? "loader-2" : "locate-fixed"}" class="w-3.5 h-3.5 ${isMarketLocating ? "animate-spin" : ""}"></i>
                <span>${isMarketLocating ? "定位中" : "最近市場"}</span>
              </button>
              ${
                activeMarketTab === "produce"
                  ? `
                <select
                  id="market-selector"
                  aria-label="選擇果菜批發市場"
                  class="ui-input flex-1 sm:!w-auto !h-10 !text-sm font-semibold !px-3"
                >
                  ${marketOptionsHtml}
                </select>
              `
                  : ""
              }
              <button
                type="button"
                id="btn-market-refresh"
                class="ui-btn-secondary !h-10 !px-3 shrink-0"
                title="強制重新向農業部抓取最新行情"
                ${(activeMarketTab === "livestock" ? isLivestockLoading : isLoading) ? "disabled" : ""}
              >
                <i data-lucide="refresh-cw" class="w-4 h-4 ${(activeMarketTab === "livestock" ? isLivestockLoading : isLoading) ? "animate-spin" : ""}"></i>
                <span class="hidden sm:inline">更新行情</span>
              </button>
            </div>
            <div class="flex items-center gap-1.5 flex-wrap justify-end">
              ${
                nearestMarketHint
                  ? `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border border-emerald-200/80 dark:border-emerald-800 text-[11px] font-semibold">
                      <i data-lucide="locate-fixed" class="w-3 h-3"></i>
                      ${escapeHtml(nearestMarketHint)}
                    </span>`
                  : ""
              }
              ${tradeDateBadgeHtml}
            </div>
          </div>
        </div>

        <div class="ui-card-body">
          ${tabBarHtml}
          ${activeMarketTab === "livestock" ? livestockBodyHtml : bodyContentHtml}
          <div id="market-inline-cart-host"></div>
        </div>

        <div class="ui-card-footer">
          ${
            activeMarketTab === "livestock"
              ? `
            <span>資料來源：農業部資料開放平臺（PorkTransType · PoultryTransType · 資料集 ID 615）</span>
            <span class="tabular-nums">肉品市場 ${porkAnalysis?.allMarkets?.length || 0} 處 · 家禽／雞蛋 ${poultryItems.length} 項</span>
          `
              : `
            <span>資料來源：農業部開放資料平臺（${escapeHtml(dataset?.sourceLabel || "農產品交易行情 API")}）· 零售區間公式：批發台斤價 × 1.5 ~ 2.0</span>
            <span class="tabular-nums">共收錄 ${analyzedCrops.length} 種主作物 / ${analyzedVarieties.length} 獨立品種</span>
          `
          }
        </div>
      </article>
    `;

    this.bindEvents();
    if (activeMarketTab === "produce" && !isLoading && !loadError) {
      renderSearchResultsSection();
    }
    renderCartBar();
    refreshIcons();
  },

  bindEvents() {
    if (!currentContainer) return;

    // 蔬果／肉類家禽雞蛋分頁切換
    currentContainer.querySelectorAll("[data-market-tab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const nextTab = btn.getAttribute("data-market-tab");
        if (nextTab && nextTab !== activeMarketTab) {
          this.switchMarketTab(nextTab);
        }
      });
    });

    const marketGpsBtn = currentContainer.querySelector("#btn-market-gps");
    if (marketGpsBtn) {
      marketGpsBtn.addEventListener("click", async () => {
        try {
          const gps = await requestCurrentPosition({ activateMode: true, forceFresh: true });
          const targetLabel =
            activeMarketTab === "livestock"
              ? `${gps.nearestPorkMarket.value}（約 ${gps.nearestPorkMarket.distanceKm} km）`
              : `${gps.nearestProduceMarket.label}（約 ${gps.nearestProduceMarket.distanceKm} km）`;
          showToast(`已定位最近市場：${targetLabel}`);
        } catch (err) {
          showToast(err.message || "無法取得目前位置", 4500);
        }
      });
    }

    const marketSelect = currentContainer.querySelector("#market-selector");
    if (marketSelect) {
      marketSelect.addEventListener("change", () => {
        nearestMarketHint = "";
        this.loadMarketData(marketSelect.value, { forceRefresh: false });
      });
    }

    const refreshBtn = currentContainer.querySelector("#btn-market-refresh");
    if (refreshBtn) {
      refreshBtn.addEventListener("click", () => {
        if (activeMarketTab === "livestock") {
          this.loadLivestockData({ forceRefresh: true });
        } else {
          this.loadMarketData(selectedMarket, { forceRefresh: true });
        }
      });
    }

    if (activeMarketTab === "livestock") {
      bindLivestockTabEvents(currentContainer, {
        onChangePorkMarket: (marketName) => {
          selectedPorkMarket = marketName;
          saveSelectedPorkMarket(marketName);
          this.recomputeLivestockAnalysis();
          this.render();
        },
        onChangePorkUnit: (mode) => {
          porkUnitMode = mode;
          savePorkUnitMode(mode);
          this.render();
        },
        onRetry: () => this.loadLivestockData({ forceRefresh: true }),
        onLoadDemo: () => this.loadOfflineLivestockDemo(),
        onAddToCart: (item) => addCropToShoppingList(item),
        onSearchChange: (val) => {
          livestockSearchQuery = val;
        },
        porkAnalysis,
        poultryItems,
        retailAnalysis,
        shoppingList,
        livestockVendorQuoteMap,
        livestockSearchQuery,
      });
      return;
    }

    const retryBtn = currentContainer.querySelector("#btn-market-retry");
    if (retryBtn) {
      retryBtn.addEventListener("click", () => {
        this.loadMarketData(selectedMarket, { forceRefresh: true });
      });
    }

    const demoBtn = currentContainer.querySelector("#btn-market-demo");
    if (demoBtn) {
      demoBtn.addEventListener("click", () => this.loadOfflineDemo());
    }

    const exitDemoBtn = currentContainer.querySelector("#btn-market-exit-demo");
    if (exitDemoBtn) {
      exitDemoBtn.addEventListener("click", () => {
        this.loadMarketData(selectedMarket, { forceRefresh: true });
      });
    }

    // Top 5 加入清單 & 快速比價按鈕
    const cropByOfficial = new Map(analyzedCrops.map((c) => [c.officialName, c]));
    currentContainer.querySelectorAll("[data-add-crop]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const official = btn.getAttribute("data-add-crop");
        addCropToShoppingList(cropByOfficial.get(official));
      });
    });

    currentContainer.querySelectorAll("[data-compare-crop]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const term = btn.getAttribute("data-compare-crop") || "";
        applySearchQuery(term, { focusVendorInput: true });
      });
    });

    // 區塊 B 搜尋框
    const searchInput = currentContainer.querySelector("#market-crop-search-input");
    const clearBtn = currentContainer.querySelector("#btn-market-search-clear");
    if (searchInput) {
      searchInput.addEventListener("input", () => {
        const val = searchInput.value;
        searchQuery = val;
        if (clearBtn) clearBtn.classList.toggle("hidden", !val);
        // 更新 chip 狀態
        currentContainer.querySelectorAll("[data-chip-term]").forEach((chip) => {
          const isActive = chip.getAttribute("data-chip-term") === val.trim();
          chip.classList.toggle("bg-emerald-600", isActive);
          chip.classList.toggle("text-white", isActive);
          chip.classList.toggle("border-emerald-600", isActive);
          chip.classList.toggle("bg-white", !isActive);
          chip.classList.toggle("dark:bg-zinc-900", !isActive);
          chip.classList.toggle("text-zinc-700", !isActive);
          chip.classList.toggle("dark:text-zinc-200", !isActive);
        });
        renderSearchResultsSection();
      });
    }

    if (clearBtn) {
      clearBtn.addEventListener("click", () => {
        applySearchQuery("", { focusVendorInput: false });
        if (searchInput) searchInput.focus();
      });
    }

    // 區塊 B 快選 Chips
    currentContainer.querySelectorAll("[data-chip-term]").forEach((chip) => {
      chip.addEventListener("click", () => {
        const term = chip.getAttribute("data-chip-term") || "";
        // 再點一次相同 chip 可取消選取
        const nextTerm = searchQuery === term ? "" : term;
        applySearchQuery(nextTerm, { focusVendorInput: false });
      });
    });
  },
};
