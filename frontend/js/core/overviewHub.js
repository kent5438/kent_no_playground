/**
 * 總覽主頁（Overview Hub）- 開頭簡單、點擊再深入細部功能的 Bento 總覽介面
 * - 頂部問候語 + 一鍵「當前位置 (GPS) / 住家」切換列
 * - 視覺焦點主卡：即時天氣摘要 + 每次開啟自動重抓之空氣品質監測（附獨立重抓鈕）
 * - 五大生活功能摘要卡（外食、自煮食譜、智慧採買、買菜行情、價值股息），每張卡僅呈現 1~2 項關鍵資訊，點擊平滑進入細部模組
 * - 採用「一次建立穩定骨架 + rAF 批次原地局部更新」，徹底避免開啟與資料回傳時的整頁重繪與動畫閃爍
 */
import { refreshIcons, showToast } from "./widgetRegistry.js";
import {
  getActiveLocation,
  getLocationState,
  requestCurrentPosition,
  switchToHomeLocation,
} from "./locationService.js";

function getGreeting() {
  const h = new Date().getHours();
  if (h < 5) return "夜深了";
  if (h < 11) return "早安";
  if (h < 14) return "午安";
  if (h < 18) return "下午好";
  return "晚安";
}

function getTodayLabel() {
  return new Date().toLocaleDateString("zh-TW", {
    month: "long",
    day: "numeric",
    weekday: "short",
  });
}

function getAqiBadgeClasses(level) {
  switch (level) {
    case "good":
      return {
        pill: "bg-emerald-500/20 text-emerald-200 border-emerald-400/35",
        dot: "bg-emerald-400",
        num: "text-emerald-300",
      };
    case "moderate":
      return {
        pill: "bg-amber-500/20 text-amber-200 border-amber-400/35",
        dot: "bg-amber-400",
        num: "text-amber-300",
      };
    case "sensitive":
      return {
        pill: "bg-orange-500/25 text-orange-200 border-orange-400/40",
        dot: "bg-orange-400",
        num: "text-orange-300",
      };
    case "unhealthy":
      return {
        pill: "bg-rose-500/25 text-rose-200 border-rose-400/40",
        dot: "bg-rose-400",
        num: "text-rose-300",
      };
    case "very_unhealthy":
      return {
        pill: "bg-purple-500/25 text-purple-200 border-purple-400/40",
        dot: "bg-purple-400",
        num: "text-purple-300",
      };
    default:
      return {
        pill: "bg-red-600/30 text-red-100 border-red-400/50",
        dot: "bg-red-400",
        num: "text-red-300",
      };
  }
}

const PERIOD_LABEL_MAP = {
  breakfast: "早餐推薦",
  lunch: "午餐推薦",
  dinner: "晚餐推薦",
};

function setTextIfChanged(el, nextText) {
  if (!el) return;
  const val = String(nextText ?? "");
  if (el.textContent !== val) {
    el.textContent = val;
  }
}

function setClassIfChanged(el, nextClass) {
  if (!el) return;
  if (el.className !== nextClass) {
    el.className = nextClass;
  }
}

export class OverviewHub {
  constructor({ container, onNavigate, onOpenSettings, onRefreshAqi, getSettings }) {
    this.container = container;
    this.onNavigate = onNavigate;
    this.onOpenSettings = onOpenSettings;
    this.onRefreshAqi = onRefreshAqi;
    this.getSettings = getSettings;

    this.summaries = {
      weather: null,
      weatherAqiRefreshing: false,
      dining: null,
      recipes: null,
      shopping: null,
      market: null,
      stocks: null,
    };

    this.initialized = false;
    this.refs = {};
    this._iconStates = {
      locBadge: null,
      gpsBtn: null,
      weatherLoc: null,
      aqiBtn: null,
    };
    this._rafId = null;

    this.bindListeners();
  }

  bindListeners() {
    window.addEventListener("dashboard:widget-data", (evt) => {
      const { id, data, isAqiRefreshing } = evt.detail || {};
      if (!id) return;
      this.summaries[id] = data;
      if (id === "weather") {
        this.summaries.weatherAqiRefreshing = Boolean(isAqiRefreshing);
      }
      this.updateMobileShoppingBadge();
      this.scheduleUpdate();
    });

    window.addEventListener("dashboard:location-changed", () => {
      this.scheduleUpdate();
    });
  }

  updateMobileShoppingBadge() {
    const badge = document.getElementById("mobile-nav-shopping-badge");
    if (!badge) return;
    const pendingCount = Number(this.summaries.shopping?.stats?.pending_count || 0);
    if (pendingCount > 0) {
      setTextIfChanged(badge, pendingCount > 99 ? "99+" : String(pendingCount));
      badge.classList.remove("hidden");
    } else {
      badge.classList.add("hidden");
    }
  }

  /**
   * 使用 requestAnimationFrame 合併同一幀內的多筆模組更新，
   * 確保多個 API 幾乎同時回來時只執行一次原地 DOM 修補。
   */
  scheduleUpdate() {
    if (!this.initialized) {
      this.render();
      return;
    }
    if (this._rafId !== null) return;
    this._rafId = window.requestAnimationFrame(() => {
      this._rafId = null;
      this.patchDom();
    });
  }

  render() {
    if (!this.container) return;
    if (!this.initialized) {
      this.mountSkeleton();
      this.initialized = true;
    }
    this.patchDom();
  }

  mountSkeleton() {
    this.container.innerHTML = `
      <div class="space-y-4 sm:space-y-6">
        <!-- 1. 頂部問候與一鍵定位列 -->
        <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <p data-hub="today-label" class="text-xs font-semibold text-slate-500 dark:text-slate-400 tracking-wide"></p>
            <h2 data-hub="greeting" class="text-2xl sm:text-3xl font-extrabold tracking-tight text-slate-900 dark:text-white mt-0.5"></h2>
          </div>

          <!-- 地點膠囊：顯示住家或當前位置，並提供手機單手一鍵 GPS 定位 -->
          <div class="flex items-center gap-2 flex-wrap">
            <div class="inline-flex items-center gap-1.5 pl-3 pr-1.5 py-1.5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/85 dark:border-slate-800 shadow-xs max-w-full">
              <span data-hub="loc-icon-wrap" class="inline-flex items-center justify-center shrink-0"></span>
              <button
                type="button"
                id="btn-overview-open-settings"
                class="text-xs font-semibold text-slate-800 dark:text-slate-100 truncate max-w-[165px] sm:max-w-[220px] hover:underline cursor-pointer"
                title="管理地點與搜尋半徑"
              ></button>
              <button
                type="button"
                id="btn-overview-switch-home"
                class="hidden inline-flex items-center px-2 py-1 rounded-xl text-[11px] font-semibold bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700 transition-colors cursor-pointer"
                title="切換回住家預設地點"
              >切回住家</button>
            </div>

            <button
              type="button"
              id="btn-overview-gps"
              class="inline-flex items-center justify-center gap-1.5 h-10 px-3.5 rounded-2xl text-xs font-bold transition-colors cursor-pointer shadow-xs bg-slate-900 hover:bg-slate-800 dark:bg-white dark:hover:bg-slate-200 text-white dark:text-slate-900"
            >
              <span data-hub="gps-icon-wrap" class="inline-flex items-center justify-center"></span>
              <span data-hub="gps-btn-label">目前位置</span>
            </button>
          </div>
        </div>

        <!-- 2. 主視覺焦點卡：即時天氣 + 開啟即時重抓空氣品質監測（點擊進入完整氣象頁） -->
        <div
          role="button"
          tabindex="0"
          data-overview-nav="weather"
          class="overview-hero-card group relative rounded-3xl overflow-hidden bg-gradient-to-br from-slate-900 via-sky-950 to-indigo-950 text-white p-5 sm:p-6 shadow-elevated cursor-pointer transition-shadow hover:shadow-xl active:scale-[0.995]"
        >
          <div class="pointer-events-none absolute -right-14 -top-14 w-56 h-56 rounded-full bg-sky-400/15 blur-3xl"></div>
          <div class="pointer-events-none absolute -left-10 -bottom-16 w-48 h-48 rounded-full bg-teal-400/10 blur-3xl"></div>

          <div class="relative grid grid-cols-1 lg:grid-cols-12 gap-4 sm:gap-5 items-center">
            <!-- 左側：天氣概覽 -->
            <div class="lg:col-span-7 flex items-center justify-between gap-4">
              <div class="min-w-0">
                <div class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-white/10 border border-white/15 text-[11px] font-semibold text-sky-100">
                  <span data-hub="weather-loc-icon-wrap" class="inline-flex items-center justify-center"></span>
                  <span data-hub="weather-location" class="truncate max-w-[220px]"></span>
                </div>

                <div class="mt-3 flex items-baseline gap-3">
                  <span data-hub="weather-temp" class="text-5xl sm:text-6xl font-extrabold tracking-tight tabular-nums leading-none">--°</span>
                  <div class="min-w-0">
                    <div data-hub="weather-condition" class="text-sm sm:text-base font-bold text-white truncate">讀取即時天氣...</div>
                    <div data-hub="weather-range" class="text-xs text-sky-200/85 tabular-nums mt-0.5">正在同步氣象資料</div>
                  </div>
                </div>
              </div>

              <div class="flex flex-col items-end gap-2 shrink-0">
                <div data-hub="weather-icon" class="text-5xl sm:text-6xl leading-none select-none drop-shadow">🌤️</div>
                <span class="inline-flex items-center gap-1 text-[11px] font-semibold text-sky-200/90 group-hover:translate-x-0.5 transition-transform">
                  <span>詳細預報</span>
                  <i data-lucide="chevron-right" class="w-3.5 h-3.5"></i>
                </span>
              </div>
            </div>

            <!-- 右側：空氣品質監測即時摘要條 -->
            <div class="lg:col-span-5 rounded-2xl bg-white/10 border border-white/15 backdrop-blur-md p-3.5 sm:p-4 flex items-center justify-between gap-3">
              <div class="flex items-center gap-3 min-w-0">
                <div class="w-12 h-12 rounded-2xl bg-slate-950/45 border border-white/15 flex flex-col items-center justify-center shrink-0">
                  <span class="text-[9px] font-bold uppercase tracking-wider text-sky-200/75">AQI</span>
                  <span data-hub="aqi-value" class="text-xl font-black tabular-nums leading-none mt-0.5 text-emerald-300">--</span>
                </div>
                <div class="min-w-0">
                  <div class="flex items-center gap-1.5 flex-wrap">
                    <span class="text-xs font-bold text-white">空氣品質</span>
                    <span data-hub="aqi-pill" class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold border bg-emerald-500/20 text-emerald-200 border-emerald-400/35">
                      <span data-hub="aqi-dot" class="w-1.5 h-1.5 rounded-full bg-emerald-400"></span>
                      <span data-hub="aqi-label">同步中</span>
                    </span>
                  </div>
                  <div data-hub="aqi-detail" class="text-[11px] text-sky-100/85 mt-1 truncate tabular-nums">每次開啟自動即時重抓</div>
                </div>
              </div>

              <button
                type="button"
                id="btn-overview-refresh-aqi"
                class="shrink-0 w-9 h-9 rounded-xl bg-white/15 hover:bg-white/25 border border-white/15 text-white flex items-center justify-center transition-colors cursor-pointer"
                title="立即重抓最新空氣品質"
                aria-label="立即重抓最新空氣品質"
              >
                <span data-hub="aqi-icon-wrap" class="inline-flex items-center justify-center"></span>
              </button>
            </div>
          </div>
        </div>

        <!-- 3. 精簡模組入口 Bento Grid（開頭簡單，點擊深入各功能） -->
        <div class="space-y-3">
          <div class="flex items-center justify-between px-0.5">
            <h3 class="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">生活功能導覽</h3>
            <span class="text-[11px] text-slate-400 dark:text-slate-500">點選卡片進入完整功能</span>
          </div>

          <div class="grid grid-cols-2 lg:grid-cols-3 gap-3 sm:gap-4">
            <!-- 卡片 1：今日外食 -->
            <button type="button" data-overview-nav="dining" class="bento-tile group text-left">
              <div class="flex items-center justify-between gap-2 w-full">
                <div class="w-10 h-10 rounded-2xl bg-amber-50 dark:bg-amber-950/60 text-amber-600 dark:text-amber-400 border border-amber-200/70 dark:border-amber-900/80 flex items-center justify-center shrink-0">
                  <i data-lucide="utensils" class="w-5 h-5"></i>
                </div>
                <span data-hub="dining-period" class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100/80 dark:bg-amber-950 text-amber-800 dark:text-amber-300">午餐推薦</span>
              </div>
              <div class="mt-3.5 min-w-0 w-full">
                <div class="flex items-center justify-between gap-1">
                  <span class="text-sm sm:text-base font-bold text-slate-900 dark:text-white">周邊外食</span>
                  <i data-lucide="chevron-right" class="w-4 h-4 text-slate-400 group-hover:translate-x-0.5 transition-transform shrink-0"></i>
                </div>
                <p data-hub="dining-highlight" class="text-xs font-medium text-slate-600 dark:text-slate-300 mt-1 line-clamp-1">探索附近 4.0★+ 好店</p>
                <p data-hub="dining-sub" class="text-[11px] text-slate-400 dark:text-slate-500 mt-0.5 truncate">🏠 住家周邊</p>
              </div>
            </button>

            <!-- 卡片 2：自煮食譜 -->
            <button type="button" data-overview-nav="recipes" class="bento-tile group text-left">
              <div class="flex items-center justify-between gap-2 w-full">
                <div class="w-10 h-10 rounded-2xl bg-rose-50 dark:bg-rose-950/60 text-rose-600 dark:text-rose-400 border border-rose-200/70 dark:border-rose-900/80 flex items-center justify-center shrink-0">
                  <i data-lucide="chef-hat" class="w-5 h-5"></i>
                </div>
                <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-100/80 dark:bg-rose-950 text-rose-800 dark:text-rose-300">三菜一湯</span>
              </div>
              <div class="mt-3.5 min-w-0 w-full">
                <div class="flex items-center justify-between gap-1">
                  <span class="text-sm sm:text-base font-bold text-slate-900 dark:text-white">自煮食譜</span>
                  <i data-lucide="chevron-right" class="w-4 h-4 text-slate-400 group-hover:translate-x-0.5 transition-transform shrink-0"></i>
                </div>
                <p data-hub="recipes-highlight" class="text-xs font-medium text-slate-600 dark:text-slate-300 mt-1 line-clamp-1">載入今日家常菜推薦...</p>
                <p data-hub="recipes-sub" class="text-[11px] text-slate-400 dark:text-slate-500 mt-0.5 truncate tabular-nums">每 2 小時更新</p>
              </div>
            </button>

            <!-- 卡片 3：智慧採買 -->
            <button type="button" data-overview-nav="shopping" class="bento-tile group text-left">
              <div class="flex items-center justify-between gap-2 w-full">
                <div class="w-10 h-10 rounded-2xl bg-indigo-50 dark:bg-indigo-950/60 text-indigo-600 dark:text-indigo-400 border border-indigo-200/70 dark:border-indigo-900/80 flex items-center justify-center shrink-0">
                  <i data-lucide="shopping-bag" class="w-5 h-5"></i>
                </div>
                <span data-hub="shopping-badge" class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-indigo-100/80 dark:bg-indigo-950 text-indigo-700 dark:text-indigo-300 tabular-nums">待買 0</span>
              </div>
              <div class="mt-3.5 min-w-0 w-full">
                <div class="flex items-center justify-between gap-1">
                  <span class="text-sm sm:text-base font-bold text-slate-900 dark:text-white">智慧採買</span>
                  <i data-lucide="chevron-right" class="w-4 h-4 text-slate-400 group-hover:translate-x-0.5 transition-transform shrink-0"></i>
                </div>
                <p data-hub="shopping-highlight" class="text-xs font-medium text-slate-600 dark:text-slate-300 mt-1 line-clamp-1">目前沒有待買品項</p>
                <p data-hub="shopping-sub" class="text-[11px] text-slate-400 dark:text-slate-500 mt-0.5 truncate tabular-nums">清單清爽已清空</p>
              </div>
            </button>

            <!-- 卡片 4：買菜行情 -->
            <button type="button" data-overview-nav="market" class="bento-tile group text-left">
              <div class="flex items-center justify-between gap-2 w-full">
                <div class="w-10 h-10 rounded-2xl bg-emerald-50 dark:bg-emerald-950/60 text-emerald-600 dark:text-emerald-400 border border-emerald-200/70 dark:border-emerald-900/80 flex items-center justify-center shrink-0">
                  <i data-lucide="sprout" class="w-5 h-5"></i>
                </div>
                <span data-hub="market-name" class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100/80 dark:bg-emerald-950 text-emerald-800 dark:text-emerald-300">果菜市場</span>
              </div>
              <div class="mt-3.5 min-w-0 w-full">
                <div class="flex items-center justify-between gap-1">
                  <span class="text-sm sm:text-base font-bold text-slate-900 dark:text-white">買菜行情</span>
                  <i data-lucide="chevron-right" class="w-4 h-4 text-slate-400 group-hover:translate-x-0.5 transition-transform shrink-0"></i>
                </div>
                <p data-hub="market-highlight" class="text-xs font-medium text-slate-600 dark:text-slate-300 mt-1 line-clamp-1 tabular-nums">查看當季菜價與開價快算</p>
                <p data-hub="market-sub" class="text-[11px] text-slate-400 dark:text-slate-500 mt-0.5 truncate">當季蔬果、肉品與攤商開價比價</p>
              </div>
            </button>

            <!-- 卡片 5：價值股息（手機版滿版橫式排版，避免 2 欄留白） -->
            <button type="button" data-overview-nav="stocks" class="bento-tile group text-left col-span-2 lg:col-span-2">
              <div class="flex items-center justify-between gap-3 w-full">
                <div class="flex items-center gap-3 min-w-0">
                  <div class="w-10 h-10 rounded-2xl bg-teal-50 dark:bg-teal-950/60 text-teal-600 dark:text-teal-400 border border-teal-200/70 dark:border-teal-900/80 flex items-center justify-center shrink-0">
                    <i data-lucide="trending-up" class="w-5 h-5"></i>
                  </div>
                  <div class="min-w-0">
                    <div class="flex items-center gap-2 flex-wrap">
                      <span class="text-sm sm:text-base font-bold text-slate-900 dark:text-white">價值股息 Top 10</span>
                      <span data-hub="stocks-status-pill" class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                        <span data-hub="stocks-status-dot" class="w-1.5 h-1.5 rounded-full bg-slate-400"></span>
                        <span data-hub="stocks-status-text">休市收盤</span>
                      </span>
                    </div>
                    <p data-hub="stocks-highlight" class="text-xs font-semibold text-slate-700 dark:text-slate-200 mt-0.5 truncate tabular-nums">載入每日穩健價值股息精選...</p>
                    <p data-hub="stocks-sub" class="text-[11px] text-slate-400 dark:text-slate-500 mt-0.5 truncate">自選收藏 0 檔</p>
                  </div>
                </div>
                <i data-lucide="chevron-right" class="w-5 h-5 text-slate-400 group-hover:translate-x-0.5 transition-transform shrink-0"></i>
              </div>
            </button>
          </div>
        </div>
      </div>
    `;

    // 快取節點參照，後續更新只做原地修補不重查整個 DOM
    this.refs = {};
    this.container.querySelectorAll("[data-hub]").forEach((el) => {
      this.refs[el.getAttribute("data-hub")] = el;
    });
    this.refs.openSettingsBtn = this.container.querySelector("#btn-overview-open-settings");
    this.refs.switchHomeBtn = this.container.querySelector("#btn-overview-switch-home");
    this.refs.gpsBtn = this.container.querySelector("#btn-overview-gps");
    this.refs.aqiRefreshBtn = this.container.querySelector("#btn-overview-refresh-aqi");

    this.bindEvents();
    refreshIcons();
  }

  /**
   * 僅在動態 icon 狀態有實際變化時才替換該處 icon，避免每次資料回來閃爍 SVG。
   */
  syncDynamicIcon(key, hostEl, stateKey, iconHtml) {
    if (!hostEl) return false;
    if (this._iconStates[key] === stateKey) return false;
    this._iconStates[key] = stateKey;
    hostEl.innerHTML = iconHtml;
    return true;
  }

  patchDom() {
    if (!this.container || !this.initialized) return;

    const settings = this.getSettings ? this.getSettings() : null;
    const activeLoc = getActiveLocation(settings);
    const locState = getLocationState();
    const isLocating = locState.isLocating;
    let needsIconRefresh = false;

    // 1. 問候與地點
    setTextIfChanged(this.refs["today-label"], getTodayLabel());
    setTextIfChanged(this.refs["greeting"], `${getGreeting()}，今天想看什麼？`);

    if (
      this.syncDynamicIcon(
        "locBadge",
        this.refs["loc-icon-wrap"],
        activeLoc.isGps ? "gps" : "home",
        `<i data-lucide="${activeLoc.isGps ? "locate-fixed" : "home"}" class="w-3.5 h-3.5 shrink-0 ${
          activeLoc.isGps ? "text-sky-600 dark:text-sky-400" : "text-slate-500 dark:text-slate-400"
        }"></i>`
      )
    ) {
      needsIconRefresh = true;
    }

    setTextIfChanged(
      this.refs.openSettingsBtn,
      activeLoc.isGps ? `當前位置 · ${activeLoc.shortLabel}` : activeLoc.shortLabel
    );
    this.refs.switchHomeBtn?.classList.toggle("hidden", !activeLoc.isGps);

    if (this.refs.gpsBtn) {
      this.refs.gpsBtn.disabled = isLocating;
      setClassIfChanged(
        this.refs.gpsBtn,
        `inline-flex items-center justify-center gap-1.5 h-10 px-3.5 rounded-2xl text-xs font-bold transition-colors cursor-pointer shadow-xs ${
          activeLoc.isGps
            ? "bg-sky-600 hover:bg-sky-700 text-white"
            : "bg-slate-900 hover:bg-slate-800 dark:bg-white dark:hover:bg-slate-200 text-white dark:text-slate-900"
        }`
      );
    }

    if (
      this.syncDynamicIcon(
        "gpsBtn",
        this.refs["gps-icon-wrap"],
        isLocating ? "locating" : "idle",
        `<i data-lucide="${isLocating ? "loader-2" : "locate-fixed"}" class="w-3.5 h-3.5 ${
          isLocating ? "animate-spin" : ""
        }"></i>`
      )
    ) {
      needsIconRefresh = true;
    }
    setTextIfChanged(
      this.refs["gps-btn-label"],
      isLocating ? "定位中..." : activeLoc.isGps ? "更新定位" : "目前位置"
    );

    // 2. 天氣與空氣品質主卡
    const w = this.summaries.weather;
    const aqi = w?.air_quality;
    const cur = w?.current;
    const aqiStyle = getAqiBadgeClasses(aqi?.level || "good");
    const aqiTimeStr = aqi?.updated_at
      ? new Date(aqi.updated_at).toLocaleTimeString("zh-TW", {
          hour: "2-digit",
          minute: "2-digit",
          hour12: false,
        })
      : "";

    if (
      this.syncDynamicIcon(
        "weatherLoc",
        this.refs["weather-loc-icon-wrap"],
        activeLoc.isGps ? "gps" : "home",
        `<i data-lucide="${activeLoc.isGps ? "locate-fixed" : "map-pin"}" class="w-3 h-3 text-sky-300"></i>`
      )
    ) {
      needsIconRefresh = true;
    }

    setTextIfChanged(this.refs["weather-location"], w?.location?.full_name || activeLoc.label);
    setTextIfChanged(this.refs["weather-temp"], cur ? `${cur.temp}°` : "--°");
    setTextIfChanged(this.refs["weather-condition"], cur?.condition || "讀取即時天氣...");
    setTextIfChanged(
      this.refs["weather-range"],
      cur ? `${cur.min_temp}° ~ ${cur.max_temp}° · 降雨 ${cur.pop}%` : "正在同步氣象資料"
    );
    setTextIfChanged(this.refs["weather-icon"], cur?.icon || "🌤️");

    const aqiStationShort = aqi?.station_name
      ? String(aqi.station_name).replace(/^環境部\s*/, "").split("（")[0].trim()
      : "";
    setTextIfChanged(this.refs["aqi-value"], aqi?.aqi != null ? String(aqi.aqi) : "--");
    setClassIfChanged(
      this.refs["aqi-value"],
      `text-xl font-black tabular-nums leading-none mt-0.5 ${aqiStyle.num}`
    );
    setClassIfChanged(
      this.refs["aqi-pill"],
      `inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold border ${aqiStyle.pill}`
    );
    setClassIfChanged(this.refs["aqi-dot"], `w-1.5 h-1.5 rounded-full ${aqiStyle.dot}`);
    setTextIfChanged(this.refs["aqi-label"], aqi?.label || "同步中");
    setTextIfChanged(
      this.refs["aqi-detail"],
      aqi
        ? `${aqiStationShort ? `${aqiStationShort} · ` : ""}PM2.5 ${aqi.pm2_5 ?? "--"} · PM10 ${aqi.pm10 ?? "--"}${aqiTimeStr ? ` · ${aqiTimeStr}` : ""}`
        : "每次開啟自動即時重抓"
    );

    if (this.refs.aqiRefreshBtn) {
      this.refs.aqiRefreshBtn.disabled = Boolean(this.summaries.weatherAqiRefreshing);
    }
    if (
      this.syncDynamicIcon(
        "aqiBtn",
        this.refs["aqi-icon-wrap"],
        this.summaries.weatherAqiRefreshing ? "refreshing" : "idle",
        `<i data-lucide="${this.summaries.weatherAqiRefreshing ? "loader-2" : "refresh-cw"}" class="w-4 h-4 ${
          this.summaries.weatherAqiRefreshing ? "animate-spin" : ""
        }"></i>`
      )
    ) {
      needsIconRefresh = true;
    }

    // 3. 外食卡片
    const dining = this.summaries.dining;
    const activePeriodKey = dining?.active_period || "lunch";
    const diningPlaces = dining?.periods?.[activePeriodKey]?.places || [];
    const topDiningNames = diningPlaces.slice(0, 2).map((p) => p.name).join(" · ");
    const firstDiningDist = diningPlaces[0]?.distance_text || "";

    setTextIfChanged(this.refs["dining-period"], PERIOD_LABEL_MAP[activePeriodKey] || "外食");
    setTextIfChanged(this.refs["dining-highlight"], topDiningNames || "探索附近 4.0★+ 好店");
    setTextIfChanged(
      this.refs["dining-sub"],
      `${activeLoc.isGps ? "📍 當前位置" : "🏠 住家周邊"}${firstDiningDist ? ` · 最近 ${firstDiningDist}` : ""}`
    );

    // 4. 自煮食譜卡片
    const recipes = this.summaries.recipes;
    const dailySet = recipes?.daily_meal_set;
    const latestRecipes = recipes?.latest?.recipes || [];
    const totalFavRecipes =
      (recipes?.favorites?.length || 0) + (recipes?.favorite_meal_sets?.length || 0);
    const recipeHighlight =
      dailySet?.title ||
      latestRecipes
        .slice(0, 2)
        .map((r) => r.title)
        .join(" · ") ||
      "載入今日家常菜推薦...";

    setTextIfChanged(this.refs["recipes-highlight"], recipeHighlight);
    setTextIfChanged(
      this.refs["recipes-sub"],
      `${latestRecipes.length ? `最新 ${latestRecipes.length} 道推薦` : "每 2 小時更新"}${
        totalFavRecipes ? ` · 收藏 ${totalFavRecipes}` : ""
      }`
    );

    // 5. 智慧採買卡片
    const shopping = this.summaries.shopping;
    const pendingCount = Number(shopping?.stats?.pending_count ?? 0);
    const urgentCount = Number(shopping?.stats?.urgent_count ?? 0);
    const pendingItems = shopping?.pending_items || [];
    const shoppingPreview =
      pendingItems.length > 0
        ? pendingItems
            .slice(0, 2)
            .map((i) => i.name)
            .join("、") + (pendingItems.length > 2 ? ` 等 ${pendingItems.length} 項` : "")
        : "目前沒有待買品項";

    setTextIfChanged(
      this.refs["shopping-badge"],
      urgentCount > 0 ? `${urgentCount} 項緊急` : `待買 ${pendingCount}`
    );
    setClassIfChanged(
      this.refs["shopping-badge"],
      urgentCount > 0
        ? "inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-100 dark:bg-rose-950 text-rose-700 dark:text-rose-300 tabular-nums"
        : "inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-indigo-100/80 dark:bg-indigo-950 text-indigo-700 dark:text-indigo-300 tabular-nums"
    );
    setTextIfChanged(this.refs["shopping-highlight"], shoppingPreview);
    setTextIfChanged(
      this.refs["shopping-sub"],
      pendingCount > 0 ? `共 ${pendingCount} 項待購買` : "清單清爽已清空"
    );

    // 6. 買菜行情卡片
    const market = this.summaries.market;
    const topPick = market?.topSeasonalPicks?.[0];
    const marketName = market?.selectedMarket || "果菜市場";
    const marketHighlight = topPick
      ? `${topPick.displayName} $${topPick.retailMin}~${topPick.retailMax}/斤`
      : "查看當季菜價與開價快算";

    setTextIfChanged(this.refs["market-name"], marketName);
    setTextIfChanged(this.refs["market-highlight"], marketHighlight);
    setTextIfChanged(
      this.refs["market-sub"],
      market?.nearestMarketHint || "當季蔬果、肉品與攤商開價比價"
    );

    // 7. 價值股息卡片
    const stocks = this.summaries.stocks;
    const topStock = stocks?.items?.[0];
    const topStock2 = stocks?.items?.[1];
    const stockHighlight = topStock
      ? `${topStock.code} ${topStock.name} · 殖利率 ${Number(topStock.est_yield_pct || 0).toFixed(1)}%`
      : "載入每日穩健價值股息精選...";
    const stockSub = topStock2
      ? `次選 ${topStock2.code} ${topStock2.name} · 共精選 ${stocks?.totalItems || 10} 檔`
      : `自選收藏 ${stocks?.favoritesCount || 0} 檔`;

    setClassIfChanged(
      this.refs["stocks-status-pill"],
      `inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold ${
        stocks?.marketOpen
          ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300"
          : "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300"
      }`
    );
    setClassIfChanged(
      this.refs["stocks-status-dot"],
      `w-1.5 h-1.5 rounded-full ${stocks?.marketOpen ? "bg-emerald-500 animate-pulse" : "bg-slate-400"}`
    );
    setTextIfChanged(this.refs["stocks-status-text"], stocks?.marketOpen ? "盤中即時" : "休市收盤");
    setTextIfChanged(this.refs["stocks-highlight"], stockHighlight);
    setTextIfChanged(this.refs["stocks-sub"], stockSub);

    if (needsIconRefresh) {
      refreshIcons();
    }
  }

  bindEvents() {
    this.container.querySelectorAll("[data-overview-nav]").forEach((el) => {
      el.addEventListener("click", (e) => {
        if (e.target.closest("#btn-overview-refresh-aqi")) return;
        const target = el.getAttribute("data-overview-nav");
        if (target && this.onNavigate) {
          this.onNavigate(target);
        }
      });
      el.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          const target = el.getAttribute("data-overview-nav");
          if (target && this.onNavigate) {
            this.onNavigate(target);
          }
        }
      });
    });

    if (this.refs.aqiRefreshBtn) {
      this.refs.aqiRefreshBtn.addEventListener("click", async (e) => {
        e.stopPropagation();
        if (this.onRefreshAqi) {
          await this.onRefreshAqi();
        }
      });
    }

    if (this.refs.gpsBtn) {
      this.refs.gpsBtn.addEventListener("click", async () => {
        try {
          const gps = await requestCurrentPosition({ activateMode: true, forceFresh: true });
          showToast(`已定位至目前位置：${gps.detailLabel || gps.fullName}`);
        } catch (err) {
          showToast(err.message || "無法取得目前位置", 4500);
        }
      });
    }

    if (this.refs.switchHomeBtn) {
      this.refs.switchHomeBtn.addEventListener("click", () => {
        switchToHomeLocation();
        showToast("已切換回住家預設地點");
      });
    }

    if (this.refs.openSettingsBtn) {
      this.refs.openSettingsBtn.addEventListener("click", () => {
        if (this.onOpenSettings) this.onOpenSettings();
      });
    }
  }
}
