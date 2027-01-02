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

function setHtmlIfChanged(el, nextHtml) {
  if (!el) return;
  if (el.innerHTML !== nextHtml) {
    el.innerHTML = nextHtml;
  }
}

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function renderMiniListHtml(rows, emptyText) {
  if (!rows || !rows.length) {
    return `<li class="text-xs text-slate-400 dark:text-slate-500 py-1">${escapeHtml(emptyText)}</li>`;
  }
  return rows
    .map(
      (r) => `
      <li class="flex items-center justify-between gap-2 py-1 border-b border-dashed border-slate-200/75 dark:border-slate-800/80 last:border-b-0 min-w-0">
        <div class="flex items-center gap-1.5 min-w-0 flex-1">
          ${r.prefixHtml || ""}
          <span class="text-xs font-semibold text-slate-700 dark:text-slate-200 truncate">${escapeHtml(r.label)}</span>
        </div>
        ${
          r.metaHtml
            ? `<div class="shrink-0 flex items-center gap-1.5">${r.metaHtml}</div>`
            : r.meta
            ? `<span class="text-[11px] font-medium text-slate-500 dark:text-slate-400 shrink-0 tabular-nums">${escapeHtml(r.meta)}</span>`
            : ""
        }
      </li>
    `
    )
    .join("");
}

function getNewsCategoryBadge(categoryKey) {
  switch (categoryKey) {
    case "ai_tech":
      return "bg-sky-100 text-sky-800 border-sky-200 dark:bg-sky-950/70 dark:text-sky-300 dark:border-sky-800";
    case "business":
      return "bg-emerald-100 text-emerald-800 border-emerald-200 dark:bg-emerald-950/70 dark:text-emerald-300 dark:border-emerald-800";
    case "major_event":
      return "bg-amber-100 text-amber-800 border-amber-200 dark:bg-amber-950/70 dark:text-amber-300 dark:border-amber-800";
    case "local":
      return "bg-violet-100 text-violet-800 border-violet-200 dark:bg-violet-950/70 dark:text-violet-300 dark:border-violet-800";
    default:
      return "bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700";
  }
}

function getCredibilityBadge(level) {
  switch (level) {
    case "high":
      return {
        cls: "bg-emerald-50 text-emerald-700 border-emerald-200/90 dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-800",
        dot: "bg-emerald-500",
      };
    case "medium_high":
      return {
        cls: "bg-sky-50 text-sky-700 border-sky-200/90 dark:bg-sky-950/60 dark:text-sky-300 dark:border-sky-800",
        dot: "bg-sky-500",
      };
    case "medium":
      return {
        cls: "bg-amber-50 text-amber-800 border-amber-200/90 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-800",
        dot: "bg-amber-500",
      };
    default:
      return {
        cls: "bg-rose-50 text-rose-700 border-rose-200/90 dark:bg-rose-950/60 dark:text-rose-300 dark:border-rose-800",
        dot: "bg-rose-500",
      };
  }
}

function renderNewsSkeletonHtml() {
  return Array.from({ length: 4 })
    .map(
      () => `
      <div class="rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900/90 p-4 space-y-2.5 animate-pulse">
        <div class="flex items-center justify-between gap-2">
          <div class="h-5 w-28 rounded-full bg-slate-200/80 dark:bg-slate-800"></div>
          <div class="h-5 w-24 rounded-full bg-slate-200/80 dark:bg-slate-800"></div>
        </div>
        <div class="h-4 w-11/12 rounded bg-slate-200/80 dark:bg-slate-800"></div>
        <div class="h-3 w-1/2 rounded bg-slate-200/70 dark:bg-slate-800/80"></div>
        <div class="h-12 w-full rounded-xl bg-slate-100 dark:bg-slate-800/60"></div>
      </div>
    `
    )
    .join("");
}

function renderNewsErrorHtml(errorMsg) {
  return `
    <div class="lg:col-span-2 rounded-2xl border border-amber-300/85 dark:border-amber-800/80 bg-amber-50/80 dark:bg-amber-950/35 p-5 text-xs sm:text-sm text-amber-900 dark:text-amber-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
      <div class="flex items-start gap-2.5 min-w-0">
        <i data-lucide="alert-circle" class="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5"></i>
        <div class="space-y-1 min-w-0">
          <div class="font-bold">無法取得即時焦點消息</div>
          <p class="text-xs text-amber-800/90 dark:text-amber-300/90 break-words">${escapeHtml(
            errorMsg || "連線異常，請點擊右側按鈕重新載入。"
          )}</p>
        </div>
      </div>
      <button
        type="button"
        data-news-retry-inline
        class="shrink-0 inline-flex items-center justify-center gap-1.5 h-8 px-3.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold transition-colors cursor-pointer"
      >
        <i data-lucide="refresh-cw" class="w-3.5 h-3.5"></i>
        <span>立即重試</span>
      </button>
    </div>
  `;
}

const EXCLUDED_NEWS_SOURCE_PATTERNS = [
  "三立",
  "setn",
  "set news",
  "setnews",
  "民視",
  "ftv",
  "自由時報",
  "自由新聞",
  "自由財經",
  "自由電子報",
  "自由健康",
  "自由娛樂",
  "自由體育",
  "自由汽車",
  "自由評論",
  "ltn",
  "鏡新聞",
  "鏡電視",
  "鏡週刊",
  "鏡周刊",
  "鏡傳媒",
  "鏡報",
  "mnews",
  "mirrormedia",
  "中央社",
  "中央通訊社",
  "focustaiwan",
  "focus taiwan",
];

function isClientExcludedNews(item) {
  if (!item) return true;
  const src = String(item.source || "").trim().toLowerCase();
  const url = String(item.url || "").trim().toLowerCase();
  const title = String(item.title || "").trim();
  if (src === "自由" || src === "自由網" || /(^|[^a-z])cna([^a-z]|$)/.test(src)) {
    return true;
  }
  if (EXCLUDED_NEWS_SOURCE_PATTERNS.some((kw) => src.includes(kw))) {
    return true;
  }
  if (
    ["setn.com", "ftvnews.com.tw", "ltn.com.tw", "mnews.tw", "mirrormedia.mg", "cna.com.tw"].some((dom) =>
      url.includes(dom)
    )
  ) {
    return true;
  }
  if (
    ["（中央社", "(中央社", "【中央社", "中央社記者", "三立新聞", "民視新聞", "自由時報", "自由財經", "鏡新聞"].some(
      (tag) => title.includes(tag)
    )
  ) {
    return true;
  }
  return false;
}

function renderNewsItemsHtml(items = [], activeFilter = "all") {
  const cleanItems = items.filter((it) => !isClientExcludedNews(it));
  const filtered =
    activeFilter === "all"
      ? cleanItems
      : cleanItems.filter((it) => it.category_key === activeFilter);

  if (!filtered.length) {
    return `
      <div class="lg:col-span-2 rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 p-6 text-center text-xs text-slate-500 dark:text-slate-400">
        目前此分類暫無快報項目，請切換「全部」或點擊右上角重整更新。
      </div>
    `;
  }

  return filtered
    .map((item) => {
      const catCls = getNewsCategoryBadge(item.category_key);
      const cred = getCredibilityBadge(item.credibility_level);
      const scoreVal = Number(item.credibility_score || 0);
      return `
        <article class="rounded-2xl border border-slate-200/85 dark:border-slate-800/90 bg-white dark:bg-slate-900/90 p-4 shadow-xs hover:shadow-card hover:border-sky-300/80 dark:hover:border-sky-700/80 transition-all flex flex-col justify-between gap-3">
          <div class="space-y-2">
            <!-- 頂部標籤列：序號 + 優先級分類 + 可信度評級 -->
            <div class="flex items-center justify-between gap-2 flex-wrap">
              <div class="flex items-center gap-1.5 min-w-0">
                <span class="inline-flex items-center justify-center min-w-[22px] h-5 px-1.5 rounded-md bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-950 text-[10px] font-extrabold tabular-nums shrink-0">#${escapeHtml(item.rank)}</span>
                <span class="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold border ${catCls} truncate">
                  ${escapeHtml(item.priority_label || "焦點消息")}
                </span>
              </div>
              <span
                class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold border tabular-nums shrink-0 ${cred.cls}"
                title="${escapeHtml(item.credibility_reason || "")}"
              >
                <span class="w-1.5 h-1.5 rounded-full ${cred.dot}"></span>
                <span>可信度 ${scoreVal}% · ${escapeHtml(item.credibility_label || "")}</span>
              </span>
            </div>

            <!-- 標題（點擊另開原文） -->
            <a
              href="${escapeHtml(item.url || "#")}"
              target="_blank"
              rel="noopener noreferrer"
              class="group/link block text-sm font-bold leading-snug text-slate-900 dark:text-slate-50 hover:text-sky-700 dark:hover:text-sky-400 transition-colors"
            >
              <span>${escapeHtml(item.title || "")}</span>
              <i data-lucide="external-link" class="inline-block w-3 h-3 ml-1 -mt-0.5 text-slate-400 group-hover/link:text-sky-500"></i>
            </a>

            <!-- 來源、時間與可信度依據 -->
            <div class="flex items-center gap-1.5 flex-wrap text-[11px] text-slate-500 dark:text-slate-400">
              <span class="font-semibold text-slate-700 dark:text-slate-300">${escapeHtml(item.source || "媒體來源")}</span>
              <span>·</span>
              <span class="tabular-nums">${escapeHtml(item.published_display || "")}</span>
              ${
                item.credibility_reason
                  ? `<span class="hidden sm:inline">·</span><span class="text-[10px] text-slate-400 dark:text-slate-500 truncate max-w-full">${escapeHtml(item.credibility_reason)}</span>`
                  : ""
              }
            </div>
          </div>

          <!-- 簡評區塊 -->
          <div class="rounded-xl bg-slate-50/95 dark:bg-slate-950/70 border border-slate-200/75 dark:border-slate-800/80 px-3 py-2.5 text-xs leading-relaxed text-slate-700 dark:text-slate-200">
            <div class="flex items-start gap-1.5">
              <span class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-sky-100 dark:bg-sky-950 text-sky-800 dark:text-sky-300 text-[10px] font-extrabold shrink-0 mt-0.5">
                <i data-lucide="sparkles" class="w-2.5 h-2.5"></i>
                <span>簡評</span>
              </span>
              <p class="min-w-0 flex-1">${escapeHtml(item.commentary || "")}</p>
            </div>
          </div>
        </article>
      `;
    })
    .join("");
}

export class OverviewHub {
  constructor({ container, onNavigate, onOpenSettings, onRefreshAqi, onRefreshWeatherAll, getSettings }) {
    this.container = container;
    this.onNavigate = onNavigate;
    this.onOpenSettings = onOpenSettings;
    this.onRefreshAqi = onRefreshAqi;
    this.onRefreshWeatherAll = onRefreshWeatherAll;
    this.getSettings = getSettings;

    this.summaries = {
      weather: null,
      weatherAqiRefreshing: false,
      weatherRefreshing: false,
      dining: null,
      recipes: null,
      shopping: null,
      market: null,
      stocks: null,
      news: null,
      newsError: null,
      newsRefreshing: false,
      newsFilter: "all",
    };

    this.initialized = false;
    this.refs = {};
    this._iconStates = {
      locBadge: null,
      gpsBtn: null,
      weatherLoc: null,
      weatherRefreshBtn: null,
      aqiBtn: null,
      newsBtn: null,
    };
    this._rafId = null;
    this._newsFetchSeq = 0;
    this._newsLlmPollTimer = null;

    this.bindListeners();
  }

  bindListeners() {
    window.addEventListener("dashboard:widget-data", (evt) => {
      const { id, data, isAqiRefreshing, isWeatherRefreshing } = evt.detail || {};
      if (!id) return;
      this.summaries[id] = data;
      if (id === "weather") {
        this.summaries.weatherAqiRefreshing = Boolean(isAqiRefreshing);
        this.summaries.weatherRefreshing = Boolean(isWeatherRefreshing);
      }
      this.updateMobileShoppingBadge();
      this.scheduleUpdate();
    });

    window.addEventListener("dashboard:location-changed", (evt) => {
      const reason = evt.detail?.reason || "";
      this.scheduleUpdate();
      if (["gps_located", "gps_reused", "gps_selected", "home_selected"].includes(reason)) {
        this.refreshNews({ silent: true });
      }
    });
  }

  _clearNewsLlmPoll() {
    if (this._newsLlmPollTimer) {
      clearTimeout(this._newsLlmPollTimer);
      this._newsLlmPollTimer = null;
    }
  }

  _scheduleNewsLlmPoll(reqSeq, county, town, attempt = 1) {
    this._clearNewsLlmPoll();
    if (attempt > 3) return;
    this._newsLlmPollTimer = setTimeout(async () => {
      if (reqSeq !== this._newsFetchSeq) return;
      try {
        const params = new URLSearchParams({
          county: county || "",
          town: town || "",
          refresh: "false",
          _ts: String(Date.now()),
        });
        const res = await fetch(`/api/modules/news?${params.toString()}`, {
          cache: "no-store",
        });
        if (!res.ok || reqSeq !== this._newsFetchSeq) return;
        const upgraded = await res.json();
        if (reqSeq !== this._newsFetchSeq) return;
        this.summaries.news = upgraded;
        this.scheduleUpdate();
        if (upgraded.llm_enriching) {
          this._scheduleNewsLlmPoll(reqSeq, county, town, attempt + 1);
        }
      } catch {
        // 背景升級失敗時靜默保留既有即時新聞與領域簡評
      }
    }, 4500);
  }

  /**
   * 每次開啟、重整頁面或定位變更時即時抓取 10 則 AI 與國內外焦點消息（9 秒前端逾時保護 + 背景 AI 簡評自動升級）
   */
  async refreshNews({ silent = false } = {}) {
    const reqSeq = ++this._newsFetchSeq;
    this._clearNewsLlmPoll();
    const settings = this.getSettings ? this.getSettings() : null;
    const activeLoc = getActiveLocation(settings);

    this.summaries.newsRefreshing = true;
    this.summaries.newsError = null;
    this.scheduleUpdate();

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 9000);

    try {
      const params = new URLSearchParams({
        county: activeLoc.county || "",
        town: activeLoc.town || "",
        refresh: "true",
        _ts: String(Date.now()),
      });
      const res = await fetch(`/api/modules/news?${params.toString()}`, {
        cache: "no-store",
        signal: controller.signal,
      });
      if (!res.ok) {
        if (res.status === 404) {
          throw new Error(
            "後端服務尚未重啟載入新版新聞 API（HTTP 404）。請於 Docker 主機執行：docker restart kent-no-playground 後重新整理頁面。"
          );
        }
        throw new Error(`後端回應 HTTP ${res.status}`);
      }
      const data = await res.json();
      if (reqSeq !== this._newsFetchSeq) return;
      this.summaries.news = data;
      this.summaries.newsError = null;

      if (data.llm_enriching) {
        this._scheduleNewsLlmPoll(reqSeq, activeLoc.county, activeLoc.town, 1);
      }

      if (!silent) {
        showToast(
          data.is_live
            ? `📰 已即時更新 ${data.total || 10} 則焦點消息（含 ${data.location?.label || activeLoc.shortLabel}）`
            : data.fetch_note || "已載入備援新聞快報"
        );
      }
    } catch (err) {
      if (reqSeq !== this._newsFetchSeq) return;
      const errMsg =
        err?.name === "AbortError"
          ? "讀取即時新聞逾時（超過 9 秒），請確認後端容器連線正常後點擊重試。"
          : err?.message || "無法連線至新聞 API，請點擊重試。";
      this.summaries.newsError = errMsg;
      if (!silent) {
        showToast(errMsg, 4500);
      }
    } finally {
      clearTimeout(timeoutId);
      if (reqSeq === this._newsFetchSeq) {
        this.summaries.newsRefreshing = false;
        this.scheduleUpdate();
      }
    }
  }

  updateMobileShoppingBadge() {
    const badge = document.getElementById("mobile-nav-shopping-badge");
    if (!badge) return;
    const shopping = this.summaries.shopping;
    const itemsList = Array.isArray(shopping?.items)
      ? shopping.items
      : shopping?.pending_items || [];
    const pendingCount = Number(
      shopping?.stats?.pending_total ?? shopping?.stats?.pending_count ?? itemsList.length ?? 0
    );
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

          <!-- 最外層頂部列：地點膠囊 + 全部同步按鈕 -->
          <div class="relative flex items-center justify-between gap-2 mb-3">
            <div class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-white/10 border border-white/15 text-[11px] font-semibold text-sky-100 min-w-0">
              <span data-hub="weather-loc-icon-wrap" class="inline-flex items-center justify-center shrink-0"></span>
              <span data-hub="weather-location" class="truncate max-w-[190px] sm:max-w-[260px]"></span>
            </div>

            <button
              type="button"
              id="btn-overview-refresh-weather"
              class="shrink-0 inline-flex items-center gap-1.5 h-8 px-3 rounded-full bg-white/15 hover:bg-white/25 border border-white/20 text-xs font-bold text-white backdrop-blur-sm transition-colors cursor-pointer"
              title="全部同步最新氣象預報與空氣品質"
              aria-label="全部同步最新氣象預報與空氣品質"
            >
              <span data-hub="weather-refresh-icon-wrap" class="inline-flex items-center justify-center"></span>
              <span data-hub="weather-refresh-label">全部同步</span>
            </button>
          </div>

          <div class="relative grid grid-cols-1 lg:grid-cols-12 gap-4 sm:gap-5 items-center">
            <!-- 左側：天氣概覽 -->
            <div class="lg:col-span-7 flex items-center justify-between gap-4">
              <div class="min-w-0">
                <div class="flex items-baseline gap-3">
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

          <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 sm:gap-4">
            <!-- 卡片 1：今日外食 -->
            <button type="button" data-overview-nav="dining" class="bento-tile group text-left">
              <div class="w-full space-y-2.5">
                <div class="flex items-center justify-between gap-2 w-full">
                  <div class="flex items-center gap-2.5 min-w-0">
                    <div class="w-9 h-9 rounded-2xl bg-amber-50 dark:bg-amber-950/60 text-amber-600 dark:text-amber-400 border border-amber-200/70 dark:border-amber-900/80 flex items-center justify-center shrink-0">
                      <i data-lucide="utensils" class="w-4 h-4"></i>
                    </div>
                    <span class="text-sm sm:text-base font-bold text-slate-900 dark:text-white truncate">周邊外食</span>
                  </div>
                  <div class="flex items-center gap-1 shrink-0">
                    <span data-hub="dining-period" class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100/80 dark:bg-amber-950 text-amber-800 dark:text-amber-300">午餐推薦</span>
                    <i data-lucide="chevron-right" class="w-4 h-4 text-slate-400 group-hover:translate-x-0.5 transition-transform"></i>
                  </div>
                </div>
                <ul data-hub="dining-list" class="w-full">
                  <li class="text-xs text-slate-400 dark:text-slate-500 py-1">載入周邊 4.0★+ 好店中...</li>
                </ul>
              </div>
              <p data-hub="dining-sub" class="text-[11px] text-slate-400 dark:text-slate-500 mt-2.5 pt-2 border-t border-slate-100 dark:border-slate-800/80 w-full truncate">🏠 住家周邊</p>
            </button>

            <!-- 卡片 2：自煮食譜 -->
            <button type="button" data-overview-nav="recipes" class="bento-tile group text-left">
              <div class="w-full space-y-2.5">
                <div class="flex items-center justify-between gap-2 w-full">
                  <div class="flex items-center gap-2.5 min-w-0">
                    <div class="w-9 h-9 rounded-2xl bg-rose-50 dark:bg-rose-950/60 text-rose-600 dark:text-rose-400 border border-rose-200/70 dark:border-rose-900/80 flex items-center justify-center shrink-0">
                      <i data-lucide="chef-hat" class="w-4 h-4"></i>
                    </div>
                    <span class="text-sm sm:text-base font-bold text-slate-900 dark:text-white truncate">自煮食譜</span>
                  </div>
                  <div class="flex items-center gap-1 shrink-0">
                    <span data-hub="recipes-badge" class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-100/80 dark:bg-rose-950 text-rose-800 dark:text-rose-300">三菜一湯</span>
                    <i data-lucide="chevron-right" class="w-4 h-4 text-slate-400 group-hover:translate-x-0.5 transition-transform"></i>
                  </div>
                </div>
                <ul data-hub="recipes-list" class="w-full">
                  <li class="text-xs text-slate-400 dark:text-slate-500 py-1">載入今日家常菜推薦...</li>
                </ul>
              </div>
              <p data-hub="recipes-sub" class="text-[11px] text-slate-400 dark:text-slate-500 mt-2.5 pt-2 border-t border-slate-100 dark:border-slate-800/80 w-full truncate tabular-nums">每 2 小時更新</p>
            </button>

            <!-- 卡片 3：智慧採買 -->
            <button type="button" data-overview-nav="shopping" class="bento-tile group text-left">
              <div class="w-full space-y-2.5">
                <div class="flex items-center justify-between gap-2 w-full">
                  <div class="flex items-center gap-2.5 min-w-0">
                    <div class="w-9 h-9 rounded-2xl bg-indigo-50 dark:bg-indigo-950/60 text-indigo-600 dark:text-indigo-400 border border-indigo-200/70 dark:border-indigo-900/80 flex items-center justify-center shrink-0">
                      <i data-lucide="shopping-bag" class="w-4 h-4"></i>
                    </div>
                    <span class="text-sm sm:text-base font-bold text-slate-900 dark:text-white truncate">智慧採買</span>
                  </div>
                  <div class="flex items-center gap-1 shrink-0">
                    <span data-hub="shopping-badge" class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-indigo-100/80 dark:bg-indigo-950 text-indigo-700 dark:text-indigo-300 tabular-nums">待買 0</span>
                    <i data-lucide="chevron-right" class="w-4 h-4 text-slate-400 group-hover:translate-x-0.5 transition-transform"></i>
                  </div>
                </div>
                <ul data-hub="shopping-list" class="w-full">
                  <li class="text-xs text-slate-400 dark:text-slate-500 py-1">同步待買清單中...</li>
                </ul>
              </div>
              <p data-hub="shopping-sub" class="text-[11px] text-slate-400 dark:text-slate-500 mt-2.5 pt-2 border-t border-slate-100 dark:border-slate-800/80 w-full truncate tabular-nums">清單載入中</p>
            </button>

            <!-- 卡片 4：買菜行情 -->
            <button type="button" data-overview-nav="market" class="bento-tile group text-left">
              <div class="w-full space-y-2.5">
                <div class="flex items-center justify-between gap-2 w-full">
                  <div class="flex items-center gap-2.5 min-w-0">
                    <div class="w-9 h-9 rounded-2xl bg-emerald-50 dark:bg-emerald-950/60 text-emerald-600 dark:text-emerald-400 border border-emerald-200/70 dark:border-emerald-900/80 flex items-center justify-center shrink-0">
                      <i data-lucide="sprout" class="w-4 h-4"></i>
                    </div>
                    <span class="text-sm sm:text-base font-bold text-slate-900 dark:text-white truncate">買菜行情</span>
                  </div>
                  <div class="flex items-center gap-1 shrink-0">
                    <span data-hub="market-name" class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100/80 dark:bg-emerald-950 text-emerald-800 dark:text-emerald-300">果菜市場</span>
                    <i data-lucide="chevron-right" class="w-4 h-4 text-slate-400 group-hover:translate-x-0.5 transition-transform"></i>
                  </div>
                </div>
                <ul data-hub="market-list" class="w-full">
                  <li class="text-xs text-slate-400 dark:text-slate-500 py-1">載入當季 CP 值推薦蔬果...</li>
                </ul>
              </div>
              <p data-hub="market-sub" class="text-[11px] text-slate-400 dark:text-slate-500 mt-2.5 pt-2 border-t border-slate-100 dark:border-slate-800/80 w-full truncate">當季蔬果、肉品與攤商開價比價</p>
            </button>

            <!-- 卡片 5：價值股息（寬幅 2 欄條列摘要卡） -->
            <button type="button" data-overview-nav="stocks" class="bento-tile group text-left sm:col-span-2 lg:col-span-2">
              <div class="w-full space-y-2.5">
                <div class="flex items-center justify-between gap-2 w-full">
                  <div class="flex items-center gap-2.5 min-w-0">
                    <div class="w-9 h-9 rounded-2xl bg-teal-50 dark:bg-teal-950/60 text-teal-600 dark:text-teal-400 border border-teal-200/70 dark:border-teal-900/80 flex items-center justify-center shrink-0">
                      <i data-lucide="trending-up" class="w-4 h-4"></i>
                    </div>
                    <div class="flex items-center gap-2 flex-wrap min-w-0">
                      <span class="text-sm sm:text-base font-bold text-slate-900 dark:text-white truncate">價值股息 Top 10</span>
                      <span data-hub="stocks-status-pill" class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                        <span data-hub="stocks-status-dot" class="w-1.5 h-1.5 rounded-full bg-slate-400"></span>
                        <span data-hub="stocks-status-text">休市收盤</span>
                      </span>
                    </div>
                  </div>
                  <i data-lucide="chevron-right" class="w-4 h-4 text-slate-400 group-hover:translate-x-0.5 transition-transform shrink-0"></i>
                </div>
                <ul data-hub="stocks-list" class="w-full">
                  <li class="text-xs text-slate-400 dark:text-slate-500 py-1">載入每日穩健價值股息精選...</li>
                </ul>
              </div>
              <p data-hub="stocks-sub" class="text-[11px] text-slate-400 dark:text-slate-500 mt-2.5 pt-2 border-t border-slate-100 dark:border-slate-800/80 w-full truncate tabular-nums">自選收藏 0 檔</p>
            </button>
          </div>
        </div>

        <!-- 4. AI 與國內外即時焦點 Top 10（每次開啟／重整自動更新，附可信度與簡評） -->
        <section class="space-y-3 pt-1" aria-label="AI 與國內外即時焦點消息">
          <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 px-0.5">
            <div class="min-w-0 space-y-0.5">
              <div class="flex items-center gap-2 flex-wrap">
                <div class="w-7 h-7 rounded-xl bg-sky-100 dark:bg-sky-950/70 text-sky-700 dark:text-sky-300 flex items-center justify-center shrink-0">
                  <i data-lucide="newspaper" class="w-4 h-4"></i>
                </div>
                <h3 class="text-sm sm:text-base font-extrabold tracking-tight text-slate-900 dark:text-white">AI 與國內外即時焦點 Top 10</h3>
                <span data-hub="news-live-pill" class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-sky-100 text-sky-800 dark:bg-sky-950 dark:text-sky-300">每次開啟即時更新</span>
              </div>
              <p data-hub="news-meta" class="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                主要：AI 科技與商業 · 次要：國內外重大事件 · 三要：目前定位地區
              </p>
            </div>

            <div class="flex items-center gap-2 shrink-0">
              <span data-hub="news-updated" class="text-[11px] text-slate-400 dark:text-slate-500 tabular-nums">同步中...</span>
              <button
                type="button"
                id="btn-overview-refresh-news"
                class="inline-flex items-center justify-center gap-1.5 h-8 px-3 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:border-sky-400 dark:hover:border-sky-600 text-xs font-bold text-slate-700 dark:text-slate-200 transition-colors shadow-xs cursor-pointer"
                title="立即重新抓取最新 10 則消息"
              >
                <span data-hub="news-btn-icon-wrap" class="inline-flex items-center justify-center"></span>
                <span>重整消息</span>
              </button>
            </div>
          </div>

          <!-- 分類快篩膠囊 -->
          <div class="flex items-center gap-1.5 overflow-x-auto market-chips-scroll pb-0.5" role="tablist" aria-label="焦點消息篩選">
            <button type="button" data-news-filter="all" class="news-filter-pill px-3 py-1.5 rounded-full text-xs font-bold border transition-colors cursor-pointer shrink-0 bg-slate-900 text-white border-slate-900 dark:bg-white dark:text-slate-950 dark:border-white">全部 (10)</button>
            <button type="button" data-news-filter="ai_tech" class="news-filter-pill px-3 py-1.5 rounded-full text-xs font-semibold border transition-colors cursor-pointer shrink-0 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-800">主要 · AI 科技</button>
            <button type="button" data-news-filter="business" class="news-filter-pill px-3 py-1.5 rounded-full text-xs font-semibold border transition-colors cursor-pointer shrink-0 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-800">主要 · 商業財經</button>
            <button type="button" data-news-filter="major_event" class="news-filter-pill px-3 py-1.5 rounded-full text-xs font-semibold border transition-colors cursor-pointer shrink-0 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-800">次要 · 國內外重大</button>
            <button type="button" data-news-filter="local" data-hub="news-local-filter-btn" class="news-filter-pill px-3 py-1.5 rounded-full text-xs font-semibold border transition-colors cursor-pointer shrink-0 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-800">三要 · 在地焦點</button>
          </div>

          <!-- 10 則消息卡片網格 -->
          <div data-hub="news-grid" class="grid grid-cols-1 lg:grid-cols-2 gap-3">
            ${renderNewsSkeletonHtml()}
          </div>
        </section>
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
    this.refs.weatherRefreshBtn = this.container.querySelector("#btn-overview-refresh-weather");
    this.refs.aqiRefreshBtn = this.container.querySelector("#btn-overview-refresh-aqi");
    this.refs.newsRefreshBtn = this.container.querySelector("#btn-overview-refresh-news");
    this.refs.newsFilterBtns = Array.from(this.container.querySelectorAll("[data-news-filter]"));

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

    const isWeatherSyncing = Boolean(this.summaries.weatherRefreshing);
    if (this.refs.weatherRefreshBtn) {
      this.refs.weatherRefreshBtn.disabled = isWeatherSyncing;
    }
    if (
      this.syncDynamicIcon(
        "weatherRefreshBtn",
        this.refs["weather-refresh-icon-wrap"],
        isWeatherSyncing ? "refreshing" : "idle",
        `<i data-lucide="${isWeatherSyncing ? "loader-2" : "refresh-cw"}" class="w-3.5 h-3.5 ${
          isWeatherSyncing ? "animate-spin" : ""
        }"></i>`
      )
    ) {
      needsIconRefresh = true;
    }
    setTextIfChanged(this.refs["weather-refresh-label"], isWeatherSyncing ? "同步中..." : "全部同步");

    if (this.refs.aqiRefreshBtn) {
      this.refs.aqiRefreshBtn.disabled = Boolean(this.summaries.weatherAqiRefreshing) || isWeatherSyncing;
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

    // 3. 外食卡片（簡易條列 3 間精選）
    const dining = this.summaries.dining;
    const activePeriodKey = dining?.active_period || "lunch";
    const diningPlaces = dining?.periods?.[activePeriodKey]?.places || [];
    const firstDiningDist = diningPlaces[0]?.distance_text || "";

    const diningRows = diningPlaces.slice(0, 3).map((p, idx) => {
      const ratingStr = p.rating ? `★${Number(p.rating).toFixed(1)}` : "";
      const distStr = p.distance_text || "";
      const metaParts = [ratingStr, distStr].filter(Boolean).join(" · ");
      return {
        prefixHtml: `<span class="w-4 h-4 rounded-md bg-amber-100 dark:bg-amber-950 text-amber-700 dark:text-amber-300 text-[10px] font-bold flex items-center justify-center shrink-0">${idx + 1}</span>`,
        label: p.name || "在地推薦餐廳",
        meta: metaParts,
      };
    });

    setTextIfChanged(this.refs["dining-period"], PERIOD_LABEL_MAP[activePeriodKey] || "外食");
    setHtmlIfChanged(
      this.refs["dining-list"],
      renderMiniListHtml(diningRows, dining ? "目前時段尚無推薦餐廳" : "載入周邊 4.0★+ 好店中...")
    );
    setTextIfChanged(
      this.refs["dining-sub"],
      `${activeLoc.isGps ? "📍 當前位置" : "🏠 住家周邊"}${firstDiningDist ? ` · 最近 ${firstDiningDist}` : ""}`
    );

    // 4. 自煮食譜卡片（簡易條列三菜一湯或最新推薦料理）
    const recipes = this.summaries.recipes;
    const dailySet = recipes?.daily_meal_set;
    const dailyDishes = dailySet?.dishes || [];
    const latestRecipes = recipes?.latest?.recipes || [];
    const totalFavRecipes =
      (recipes?.favorites?.length || 0) + (recipes?.favorite_meal_sets?.length || 0);

    const roleColorMap = {
      主菜: "bg-amber-100 dark:bg-amber-950 text-amber-800 dark:text-amber-300",
      配菜: "bg-sky-100 dark:bg-sky-950 text-sky-800 dark:text-sky-300",
      時蔬: "bg-emerald-100 dark:bg-emerald-950 text-emerald-800 dark:text-emerald-300",
      湯品: "bg-teal-100 dark:bg-teal-950 text-teal-800 dark:text-teal-300",
    };

    const recipeRows = dailyDishes.length
      ? dailyDishes.slice(0, 4).map((d) => ({
          prefixHtml: `<span class="px-1.5 py-0.2 rounded text-[10px] font-bold shrink-0 ${
            roleColorMap[d.role] || "bg-rose-100 dark:bg-rose-950 text-rose-700 dark:text-rose-300"
          }">${escapeHtml(d.role || "菜")}</span>`,
          label: d.title || "",
          meta: d.prep_time_min ? `${d.prep_time_min}分` : "",
        }))
      : latestRecipes.slice(0, 3).map((r, idx) => ({
          prefixHtml: `<span class="w-4 h-4 rounded-md bg-rose-100 dark:bg-rose-950 text-rose-700 dark:text-rose-300 text-[10px] font-bold flex items-center justify-center shrink-0">${idx + 1}</span>`,
          label: r.title || "",
          meta: r.prep_time_min ? `${r.prep_time_min}分` : "",
        }));

    setTextIfChanged(this.refs["recipes-badge"], dailyDishes.length ? "今日三菜一湯" : "最新推薦");
    setHtmlIfChanged(
      this.refs["recipes-list"],
      renderMiniListHtml(recipeRows, "載入今日家常菜推薦...")
    );
    setTextIfChanged(
      this.refs["recipes-sub"],
      `${latestRecipes.length ? `最新 ${latestRecipes.length} 道推薦` : "每 2 小時更新"}${
        totalFavRecipes ? ` · 收藏 ${totalFavRecipes}` : ""
      }`
    );

    // 5. 智慧採買卡片（修正：正確讀取 shopping.items 與 stats.pending_total，並以簡易條列顯示前 3 項）
    const shopping = this.summaries.shopping;
    const pendingItems = Array.isArray(shopping?.items)
      ? shopping.items
      : shopping?.pending_items || [];
    const pendingCount = Number(
      shopping?.stats?.pending_total ?? shopping?.stats?.pending_count ?? pendingItems.length ?? 0
    );
    const urgentCount = Number(shopping?.stats?.urgent_count ?? 0);
    const normalCount = Number(shopping?.stats?.normal_count ?? 0);

    const urgDotMap = {
      urgent: "bg-rose-500",
      normal: "bg-amber-400",
      low: "bg-emerald-500",
    };

    const shoppingRows = pendingItems.slice(0, 3).map((it) => {
      const dotCls = urgDotMap[it.urgency] || "bg-slate-400";
      const metaText = it.location || it.quantity_note || "";
      return {
        prefixHtml: `<span class="w-2 h-2 rounded-full ${dotCls} shrink-0"></span>`,
        label: it.name || "",
        meta: metaText.length > 10 ? `${metaText.slice(0, 10)}…` : metaText,
      };
    });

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
    setHtmlIfChanged(
      this.refs["shopping-list"],
      renderMiniListHtml(
        shoppingRows,
        shopping ? "目前沒有待買品項 🎉" : "同步待買清單中..."
      )
    );
    setTextIfChanged(
      this.refs["shopping-sub"],
      pendingCount > 0
        ? `共 ${pendingCount} 項待買${urgentCount > 0 ? ` · 緊急 ${urgentCount}` : ""}${
            normalCount > 0 ? ` · 一般 ${normalCount}` : ""
          }`
        : shopping
        ? "清單清爽已清空"
        : "清單載入中"
    );

    // 6. 買菜行情卡片（簡易條列當季前 3 名 CP 值蔬果）
    const market = this.summaries.market;
    const topPicks = market?.topSeasonalPicks || [];
    const marketName = market?.selectedMarket || "果菜市場";

    const marketStatusDot = (status) => {
      if (status === "cheap") return "bg-emerald-500";
      if (status === "expensive") return "bg-rose-500";
      return "bg-slate-400";
    };

    const marketRows = topPicks.slice(0, 3).map((crop) => ({
      prefixHtml: `<span class="w-2 h-2 rounded-full ${marketStatusDot(crop.status)} shrink-0"></span>`,
      label: crop.displayName || crop.officialName || "",
      metaHtml: `<span class="text-[11px] font-bold text-emerald-700 dark:text-emerald-300 tabular-nums">$${escapeHtml(crop.retailMin)}~${escapeHtml(crop.retailMax)}/斤</span>`,
    }));

    setTextIfChanged(this.refs["market-name"], marketName);
    setHtmlIfChanged(
      this.refs["market-list"],
      renderMiniListHtml(marketRows, "載入當季 CP 值推薦蔬果...")
    );
    setTextIfChanged(
      this.refs["market-sub"],
      market?.nearestMarketHint ||
        (market?.latestTradeDate ? `最近交易日 ${market.latestTradeDate} · 點擊快速查價` : "當季蔬果、肉品與攤商開價比價")
    );

    // 7. 價值股息卡片（修正：正確讀取 live_yield_pct 並以簡易條列顯示 Top 3 精選）
    const stocks = this.summaries.stocks;
    const stockItems = stocks?.items || [];

    const stockRows = stockItems.slice(0, 3).map((st, idx) => {
      const yieldVal = Number(st.live_yield_pct ?? st.est_yield_pct ?? 0);
      const priceVal = Number(st.price ?? st.close_price ?? 0);
      const yieldStr = yieldVal > 0 ? `殖利率 ${yieldVal.toFixed(2)}%` : "殖利率 --";
      const priceStr = priceVal > 0 ? `$${priceVal.toFixed(1)}` : "";
      return {
        prefixHtml: `<span class="px-1.5 py-0.2 rounded bg-teal-100 dark:bg-teal-950 text-teal-800 dark:text-teal-300 text-[10px] font-extrabold tabular-nums shrink-0">#${st.rank || idx + 1}</span>`,
        label: `${st.code || ""} ${st.name || ""}`.trim(),
        metaHtml: `
          ${priceStr ? `<span class="text-[11px] font-semibold text-slate-600 dark:text-slate-300 tabular-nums">${escapeHtml(priceStr)}</span>` : ""}
          <span class="px-1.5 py-0.5 rounded-md bg-emerald-50 dark:bg-emerald-950/70 text-emerald-700 dark:text-emerald-300 text-[11px] font-bold tabular-nums">${escapeHtml(yieldStr)}</span>
        `,
      };
    });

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
    setHtmlIfChanged(
      this.refs["stocks-list"],
      renderMiniListHtml(stockRows, "載入每日穩健價值股息精選...")
    );
    setTextIfChanged(
      this.refs["stocks-sub"],
      `共精選 ${stocks?.totalItems || 10} 檔 · 自選收藏 ${stocks?.favoritesCount || 0} 檔${
        stocks?.updatedAt ? ` · 更新 ${stocks.updatedAt}` : ""
      }`
    );

    // 8. 總覽 10 則 AI 與國內外即時焦點消息
    const news = this.summaries.news;
    const isNewsRefreshing = Boolean(this.summaries.newsRefreshing);
    const activeFilter = this.summaries.newsFilter || "all";
    const newsLocLabel = news?.location?.label || activeLoc.shortLabel;

    if (this.refs.newsRefreshBtn) {
      this.refs.newsRefreshBtn.disabled = isNewsRefreshing;
    }
    if (
      this.syncDynamicIcon(
        "newsBtn",
        this.refs["news-btn-icon-wrap"],
        isNewsRefreshing ? "refreshing" : "idle",
        `<i data-lucide="${isNewsRefreshing ? "loader-2" : "refresh-cw"}" class="w-3.5 h-3.5 ${
          isNewsRefreshing ? "animate-spin" : ""
        }"></i>`
      )
    ) {
      needsIconRefresh = true;
    }

    setTextIfChanged(
      this.refs["news-local-filter-btn"],
      `三要 · ${activeLoc.county || "在地"}`
    );

    if (this.refs.newsFilterBtns) {
      this.refs.newsFilterBtns.forEach((btn) => {
        const key = btn.getAttribute("data-news-filter");
        const isActive = key === activeFilter;
        setClassIfChanged(
          btn,
          isActive
            ? "news-filter-pill px-3 py-1.5 rounded-full text-xs font-bold border transition-colors cursor-pointer shrink-0 bg-slate-900 text-white border-slate-900 dark:bg-white dark:text-slate-950 dark:border-white"
            : "news-filter-pill px-3 py-1.5 rounded-full text-xs font-semibold border transition-colors cursor-pointer shrink-0 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-800 hover:border-sky-400"
        );
      });
    }

    if (news) {
      const engLabel =
        news.commentary_engine === "llm"
          ? "AI 深評"
          : news.llm_enriching
          ? "即時焦點 · AI 深評生成中"
          : "即時焦點";
      setTextIfChanged(
        this.refs["news-live-pill"],
        news.is_live ? `${engLabel} · ${news.total || 10} 則` : "離線備援"
      );
      setClassIfChanged(
        this.refs["news-live-pill"],
        news.is_live
          ? "inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300"
          : "inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300"
      );
      const bd = news.priority_breakdown || {};
      setTextIfChanged(
        this.refs["news-meta"],
        `主要：科技商業 ${bd.primary_tech_biz ?? 5} 則 · 次要：國內外重大 ${bd.secondary_major ?? 3} 則 · 三要：${newsLocLabel} ${bd.tertiary_local ?? 2} 則`
      );
      setTextIfChanged(
        this.refs["news-updated"],
        isNewsRefreshing
          ? "即時更新中..."
          : `更新 ${(news.updated_at_display || "").slice(11, 19) || news.updated_at_display || ""}`
      );
      const nextNewsHtml = renderNewsItemsHtml(news.items || [], activeFilter);
      if (this.refs["news-grid"] && this.refs["news-grid"].innerHTML !== nextNewsHtml) {
        this.refs["news-grid"].innerHTML = nextNewsHtml;
        needsIconRefresh = true;
      }
    } else {
      setTextIfChanged(
        this.refs["news-meta"],
        `主要：AI 科技與商業 · 次要：國內外重大事件 · 三要：${newsLocLabel}`
      );
      setTextIfChanged(
        this.refs["news-updated"],
        isNewsRefreshing
          ? "即時抓取最新 10 則中..."
          : this.summaries.newsError
          ? "讀取失敗"
          : "待同步"
      );
      const fallbackGridHtml = isNewsRefreshing
        ? renderNewsSkeletonHtml()
        : renderNewsErrorHtml(this.summaries.newsError);
      if (this.refs["news-grid"] && this.refs["news-grid"].innerHTML !== fallbackGridHtml) {
        this.refs["news-grid"].innerHTML = fallbackGridHtml;
        needsIconRefresh = true;
      }
    }

    if (needsIconRefresh) {
      refreshIcons();
    }
  }

  bindEvents() {
    this.container.querySelectorAll("[data-overview-nav]").forEach((el) => {
      el.addEventListener("click", (e) => {
        if (e.target.closest("#btn-overview-refresh-aqi, #btn-overview-refresh-weather")) return;
        const target = el.getAttribute("data-overview-nav");
        if (target && this.onNavigate) {
          this.onNavigate(target);
        }
      });
      el.addEventListener("keydown", (e) => {
        if (e.target.closest("#btn-overview-refresh-aqi, #btn-overview-refresh-weather")) return;
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          const target = el.getAttribute("data-overview-nav");
          if (target && this.onNavigate) {
            this.onNavigate(target);
          }
        }
      });
    });

    if (this.refs.weatherRefreshBtn) {
      this.refs.weatherRefreshBtn.addEventListener("click", async (e) => {
        e.stopPropagation();
        if (this.onRefreshWeatherAll) {
          await this.onRefreshWeatherAll();
        }
      });
    }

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

    if (this.refs.newsRefreshBtn) {
      this.refs.newsRefreshBtn.addEventListener("click", async () => {
        await this.refreshNews({ silent: false });
      });
    }

    if (this.refs["news-grid"]) {
      this.refs["news-grid"].addEventListener("click", async (e) => {
        if (e.target.closest("[data-news-retry-inline]")) {
          await this.refreshNews({ silent: false });
        }
      });
    }

    if (this.refs.newsFilterBtns) {
      this.refs.newsFilterBtns.forEach((btn) => {
        btn.addEventListener("click", () => {
          const nextFilter = btn.getAttribute("data-news-filter") || "all";
          if (this.summaries.newsFilter === nextFilter) return;
          this.summaries.newsFilter = nextFilter;
          this.scheduleUpdate();
        });
      });
    }
  }
}
