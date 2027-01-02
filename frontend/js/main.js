/**
 * 個人每日生活與飲食儀表板 - 前端主入口 (main.js)
 * - 每次開啟頁面一律從「總覽 (Overview Hub)」開始（不還原舊分頁）
 * - 開頭簡單、點擊卡片再深入細部功能的現代化行動導向架構
 * - 全域 GPS 當前位置定位與住家地點雙模式同步
 * - 淺色 / 深色模式切換、手機「更多」滑出選單、系統狀態 Modal
 */
import { widgetRegistry, showToast, refreshIcons } from "./core/widgetRegistry.js";
import { OverviewHub } from "./core/overviewHub.js";
import {
  getActiveLocation,
  getLocationState,
  requestCurrentPosition,
  switchToHomeLocation,
} from "./core/locationService.js";
import { WeatherWidget } from "./widgets/weatherWidget.js";
import { DiningWidget } from "./widgets/diningWidget.js";
import { RecipesWidget } from "./widgets/recipesWidget.js";
import { ShoppingWidget } from "./widgets/shoppingWidget.js";
import { MarketPriceWidget } from "./widgets/marketPriceWidget.js";
import { StocksWidget } from "./widgets/stocksWidget.js";

// 註冊六大核心模組
widgetRegistry.register(WeatherWidget);
widgetRegistry.register(StocksWidget);
widgetRegistry.register(DiningWidget);
widgetRegistry.register(RecipesWidget);
widgetRegistry.register(ShoppingWidget);
widgetRegistry.register(MarketPriceWidget);

const MODULE_TITLES = {
  overview: "今日總覽",
  weather: "天氣預報與空氣品質",
  dining: "周邊外食三選一",
  recipes: "自煮食譜與三菜一湯",
  shopping: "全方位智慧採買",
  market: "今日買菜行情與比價",
  stocks: "每日價值股息 Top 10",
};

const MORE_SHEET_MODULES = new Set(["recipes", "market", "stocks"]);

let overviewHub = null;
let navigateToView = () => {};

let globalContext = {
  settings: null,
  locations: {},
  systemStatus: null,
  onSettingsUpdated: async () => {
    await refreshAllContextAndWidgets();
  },
};

function updateHeaderLocationLabel() {
  const el = document.getElementById("header-location-label");
  const gpsBtn = document.getElementById("btn-header-gps");
  const activeLoc = getActiveLocation(globalContext.settings);
  const locState = getLocationState();

  if (el) {
    el.textContent = activeLoc.isGps
      ? `📍 當前位置 · ${activeLoc.shortLabel}`
      : `🏠 ${activeLoc.shortLabel} · ${(activeLoc.radius / 1000).toFixed(1)} km`;
  }

  if (gpsBtn) {
    gpsBtn.classList.toggle("gps-active", activeLoc.isGps);
    gpsBtn.disabled = locState.isLocating;
    const currentIconState = gpsBtn.dataset.iconState || "idle";
    const nextIconState = locState.isLocating ? "locating" : "idle";
    gpsBtn.dataset.iconState = nextIconState;
    if (currentIconState !== nextIconState) {
      gpsBtn.innerHTML = `<i data-lucide="${locState.isLocating ? "loader-2" : "locate-fixed"}" class="w-4 h-4 ${
        locState.isLocating ? "animate-spin" : ""
      }"></i>`;
      refreshIcons();
    }
  }
}

async function fetchInitialContext() {
  const [settingsRes, statusRes] = await Promise.all([
    fetch("/api/settings"),
    fetch("/api/system/status"),
  ]);
  const settingsData = await settingsRes.json();
  const statusData = await statusRes.json();

  globalContext.settings = settingsData.settings;
  globalContext.locations = settingsData.locations;
  globalContext.systemStatus = statusData;

  updateHeaderLocationLabel();

  const pluginCountEl = document.getElementById("plugin-count");
  if (pluginCountEl) {
    pluginCountEl.textContent = String(widgetRegistry.listWidgets().length);
  }

  // 若 LocalStorage 尚無紀錄，寫入預設值（新竹縣竹東鎮）
  if (!localStorage.getItem("pref_county")) {
    localStorage.setItem("pref_county", globalContext.settings.county);
    localStorage.setItem("pref_town", globalContext.settings.town);
    localStorage.setItem("pref_lat", String(globalContext.settings.lat));
    localStorage.setItem("pref_lng", String(globalContext.settings.lng));
    localStorage.setItem("pref_radius", String(globalContext.settings.radius));
  }

  // 清除舊版曾自動記憶為「全聯」的殘留預設值
  if (localStorage.getItem("pref_shopping_location") === "全聯") {
    localStorage.removeItem("pref_shopping_location");
  }
}

async function refreshAllContextAndWidgets() {
  await fetchInitialContext();
  overviewHub?.refreshNews({ silent: true });
  await widgetRegistry.mountAll(globalContext);
  overviewHub?.render();
}

function startLiveClock() {
  const el = document.getElementById("clock-text");
  if (!el) return;
  const update = () => {
    const now = new Date();
    const dateStr = now.toLocaleDateString("zh-TW", {
      month: "2-digit",
      day: "2-digit",
      weekday: "short",
    });
    const timeStr = now.toLocaleTimeString("zh-TW", {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
    el.textContent = `${dateStr} ${timeStr}`;
  };
  update();
  setInterval(update, 10000);
}

function initViewNavigation() {
  const mainEl = document.getElementById("dashboard-main");
  const navButtons = document.querySelectorAll("[data-view-nav]");
  const titleEl = document.getElementById("drilldown-module-title");
  const moreBtn = document.getElementById("btn-open-more-sheet");
  const backBtn = document.getElementById("btn-back-to-overview");
  const brandBtn = document.getElementById("btn-brand-home");

  // 移除舊版殘留的分頁記憶，確保每次開啟一律從總覽開始
  localStorage.removeItem("dashboard_active_view");

  const applyView = (viewName, { scroll = true } = {}) => {
    if (!mainEl) return;
    const validView = MODULE_TITLES[viewName] ? viewName : "overview";
    mainEl.setAttribute("data-active-view", validView);

    if (titleEl) {
      titleEl.textContent = MODULE_TITLES[validView] || "功能檢視";
    }

    navButtons.forEach((btn) => {
      btn.classList.toggle("active", btn.getAttribute("data-view-nav") === validView);
    });

    if (moreBtn) {
      moreBtn.classList.toggle("active", MORE_SHEET_MODULES.has(validView));
    }

    if (scroll) {
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
    refreshIcons();
  };

  navigateToView = (viewName) => applyView(viewName, { scroll: true });

  // 每次開啟頁面永遠從總覽開始
  applyView("overview", { scroll: false });

  navButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      const target = btn.getAttribute("data-view-nav");
      if (target) applyView(target);
    });
  });

  if (backBtn) {
    backBtn.addEventListener("click", () => applyView("overview"));
  }

  if (brandBtn) {
    brandBtn.addEventListener("click", () => applyView("overview"));
  }
}

function toggleTheme() {
  const isDark = document.documentElement.classList.toggle("dark");
  localStorage.setItem("theme_mode", isDark ? "dark" : "light");
  refreshIcons();
}

function initThemeToggle() {
  const btn = document.getElementById("btn-toggle-theme");
  if (!btn) return;
  btn.addEventListener("click", toggleTheme);
}

function initHeaderGpsButton() {
  const gpsBtn = document.getElementById("btn-header-gps");
  if (gpsBtn) {
    gpsBtn.addEventListener("click", async () => {
      try {
        const gps = await requestCurrentPosition({ activateMode: true, forceFresh: true });
        showToast(`已定位至目前位置：${gps.detailLabel || gps.fullName}`);
      } catch (err) {
        showToast(err.message || "無法取得目前位置", 4500);
      }
    });
  }

  window.addEventListener("dashboard:location-changed", () => {
    updateHeaderLocationLabel();
  });
}

function initMobileMoreSheet() {
  const sheet = document.getElementById("mobile-more-sheet");
  const openBtn = document.getElementById("btn-open-more-sheet");
  const closeBtn = document.getElementById("btn-close-more-sheet");
  const gpsBtn = document.getElementById("btn-more-gps");
  const settingsBtn = document.getElementById("btn-more-settings");
  const themeBtn = document.getElementById("btn-more-theme");
  const statusBtn = document.getElementById("btn-more-status");

  if (!sheet || !openBtn) return;

  const closeSheet = () => sheet.classList.add("hidden");

  openBtn.addEventListener("click", () => {
    sheet.classList.remove("hidden");
    refreshIcons();
  });

  closeBtn?.addEventListener("click", closeSheet);
  sheet.addEventListener("click", (e) => {
    if (e.target === sheet) closeSheet();
  });

  sheet.querySelectorAll("[data-more-nav]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const target = btn.getAttribute("data-more-nav");
      closeSheet();
      if (target) navigateToView(target);
    });
  });

  gpsBtn?.addEventListener("click", async () => {
    closeSheet();
    try {
      const gps = await requestCurrentPosition({ activateMode: true, forceFresh: true });
      showToast(`已定位至目前位置：${gps.detailLabel || gps.fullName}`);
    } catch (err) {
      showToast(err.message || "無法取得目前位置", 4500);
    }
  });

  settingsBtn?.addEventListener("click", () => {
    closeSheet();
    document.getElementById("btn-open-settings")?.click();
  });

  themeBtn?.addEventListener("click", () => {
    toggleTheme();
    closeSheet();
  });

  statusBtn?.addEventListener("click", () => {
    closeSheet();
    document.getElementById("btn-open-plugin-modal")?.click();
  });
}

function initSettingsModal() {
  const modal = document.getElementById("settings-modal");
  const openBtn = document.getElementById("btn-open-settings");
  const closeBtn = document.getElementById("btn-close-settings-modal");
  const form = document.getElementById("settings-form");
  const countySelect = document.getElementById("setting-county");
  const townSelect = document.getElementById("setting-town");
  const latInput = document.getElementById("setting-lat");
  const lngInput = document.getElementById("setting-lng");
  const radiusInput = document.getElementById("setting-radius");
  const resetBtn = document.getElementById("btn-reset-zhudong");
  const fillGpsBtn = document.getElementById("btn-settings-fill-gps");

  const populateTowns = (county, selectedTown) => {
    const towns = globalContext.locations[county] || [];
    townSelect.innerHTML = towns
      .map((t) => `<option value="${t.town}" ${t.town === selectedTown ? "selected" : ""}>${t.town}</option>`)
      .join("");
  };

  const openModal = () => {
    const s = globalContext.settings;
    if (!s) return;
    const counties = Object.keys(globalContext.locations);
    countySelect.innerHTML = counties
      .map((c) => `<option value="${c}" ${c === s.county ? "selected" : ""}>${c}</option>`)
      .join("");
    populateTowns(s.county, s.town);
    latInput.value = s.lat;
    lngInput.value = s.lng;
    radiusInput.value = s.radius;
    modal.classList.remove("hidden");
    refreshIcons();
  };

  openBtn.addEventListener("click", openModal);

  closeBtn.addEventListener("click", () => modal.classList.add("hidden"));
  modal.addEventListener("click", (e) => {
    if (e.target === modal) modal.classList.add("hidden");
  });

  countySelect.addEventListener("change", () => {
    const county = countySelect.value;
    const towns = globalContext.locations[county] || [];
    const first = towns[0] || { town: "", lat: 24.7376, lng: 121.0887 };
    populateTowns(county, first.town);
    latInput.value = first.lat;
    lngInput.value = first.lng;
  });

  townSelect.addEventListener("change", () => {
    const county = countySelect.value;
    const town = townSelect.value;
    const found = (globalContext.locations[county] || []).find((t) => t.town === town);
    if (found) {
      latInput.value = found.lat;
      lngInput.value = found.lng;
    }
  });

  if (fillGpsBtn) {
    fillGpsBtn.addEventListener("click", async () => {
      const originalHtml = fillGpsBtn.innerHTML;
      fillGpsBtn.disabled = true;
      fillGpsBtn.innerHTML = `<i data-lucide="loader-2" class="w-3.5 h-3.5 animate-spin"></i><span>定位中...</span>`;
      refreshIcons();
      try {
        const gps = await requestCurrentPosition({ activateMode: false, forceFresh: true });
        if (globalContext.locations[gps.county]) {
          countySelect.value = gps.county;
          populateTowns(gps.county, gps.town);
        }
        latInput.value = gps.lat.toFixed(4);
        lngInput.value = gps.lng.toFixed(4);
        showToast(`已帶入目前座標：${gps.detailLabel || gps.fullName}，點擊儲存即可套用`);
      } catch (err) {
        showToast(err.message || "無法取得目前位置", 4500);
      } finally {
        fillGpsBtn.disabled = false;
        fillGpsBtn.innerHTML = originalHtml;
        refreshIcons();
      }
    });
  }

  resetBtn.addEventListener("click", () => {
    countySelect.value = "新竹縣";
    populateTowns("新竹縣", "竹東鎮");
    latInput.value = 24.7376;
    lngInput.value = 121.0887;
    radiusInput.value = 2500;
  });

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const payload = {
      county: countySelect.value,
      town: townSelect.value,
      lat: parseFloat(latInput.value),
      lng: parseFloat(lngInput.value),
      radius: parseInt(radiusInput.value, 10),
      refresh_modules: true,
    };

    switchToHomeLocation();
    localStorage.setItem("pref_county", payload.county);
    localStorage.setItem("pref_town", payload.town);
    localStorage.setItem("pref_lat", String(payload.lat));
    localStorage.setItem("pref_lng", String(payload.lng));
    localStorage.setItem("pref_radius", String(payload.radius));

    await fetch("/api/settings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });

    modal.classList.add("hidden");
    await refreshAllContextAndWidgets();
    showToast(`已更新住家地點設定：${payload.county}${payload.town} (半徑 ${payload.radius}m)`);
  });

  return openModal;
}

function initPluginModal() {
  const modal = document.getElementById("plugin-modal");
  const openBtn = document.getElementById("btn-open-plugin-modal");
  const closeBtn = document.getElementById("btn-close-plugin-modal");
  const bodyEl = document.getElementById("plugin-modal-body");

  openBtn.addEventListener("click", async () => {
    try {
      const freshStatus = await fetch("/api/system/status").then((r) => r.json());
      globalContext.systemStatus = freshStatus;
    } catch {
      // fallback to initial status
    }
    const activeWidgets = widgetRegistry.listWidgets();
    const apiStatus = globalContext.systemStatus?.api_keys_configured || {};
    const llmCfg = globalContext.systemStatus?.llm_config || {};
    const netInfo = globalContext.systemStatus?.network || {};
    const perfInfo = globalContext.systemStatus?.performance || {};
    const cacheInfo = perfInfo.cache || {};
    const sseInfo = perfInfo.sse || {};
    const lanUrlsHtml = (netInfo.lan_urls || []).length
      ? netInfo.lan_urls
          .map((u) => `<code class="px-1.5 py-0.5 rounded bg-slate-200/80 dark:bg-slate-800 text-xs">${u}</code>`)
          .join(" ")
      : `<code class="px-1.5 py-0.5 rounded bg-slate-200/80 dark:bg-slate-800 text-xs">${netInfo.bind_url || "http://0.0.0.0:8000"}</code>`;

    bodyEl.innerHTML = `
      <div class="rounded-2xl border border-sky-200/80 dark:border-sky-900 bg-sky-50/70 dark:bg-sky-950/30 p-4 text-xs space-y-1.5">
        <div class="flex items-center gap-2 font-semibold text-sky-900 dark:text-sky-300">
          <i data-lucide="gauge" class="w-4 h-4"></i>
          <span>效能與即時架構狀態（Gzip · RAM/磁碟快取 · 盤中 SSE）</span>
        </div>
        <div class="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-1 text-slate-700 dark:text-slate-300">
          <div class="rounded-xl bg-white/85 dark:bg-slate-900 px-3 py-2">
            <div class="text-[11px] text-slate-500">HTTP 壓縮與並發</div>
            <div class="font-bold mt-0.5">${perfInfo.server_mode || "ThreadingHTTPServer"} · Gzip ${perfInfo.gzip_enabled ? "ON" : "OFF"}</div>
          </div>
          <div class="rounded-xl bg-white/85 dark:bg-slate-900 px-3 py-2">
            <div class="text-[11px] text-slate-500">RAM 記憶體快取</div>
            <div class="font-bold mt-0.5 tabular-nums">命中 ${cacheInfo.ram_hits ?? 0} 次 · ${cacheInfo.ram_entries ?? 0} 項常駐</div>
          </div>
          <div class="rounded-xl bg-white/85 dark:bg-slate-900 px-3 py-2">
            <div class="text-[11px] text-slate-500">SSE 報價串流</div>
            <div class="font-bold mt-0.5 tabular-nums">連線中 ${sseInfo.active_sse_clients ?? 0} · ${sseInfo.market_open ? "開盤推播中" : "休市待命"}</div>
          </div>
        </div>
      </div>

      <div class="rounded-2xl border border-emerald-200/80 dark:border-emerald-900 bg-emerald-50/70 dark:bg-emerald-950/30 p-4 text-xs space-y-1.5">
        <div class="flex items-center gap-2 font-semibold text-emerald-900 dark:text-emerald-300">
          <i data-lucide="wifi" class="w-4 h-4"></i>
          <span>區網跨裝置連線資訊</span>
        </div>
        <div class="text-slate-600 dark:text-slate-400">Host 綁定：<code class="px-1.5 py-0.5 rounded bg-white/80 dark:bg-slate-900">${netInfo.host || "0.0.0.0"}:${netInfo.port || 8000}</code></div>
        <div class="text-slate-600 dark:text-slate-400 flex items-center gap-1.5 flex-wrap">手機 / 平板連線：${lanUrlsHtml}</div>
      </div>

      <div>
        <h4 class="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-2.5">外部 API 狀態</h4>
        <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div class="rounded-xl border border-slate-200 dark:border-slate-800 p-3.5 bg-slate-50/70 dark:bg-slate-950/50">
            <div class="text-xs text-slate-500">CWA 氣象資料</div>
            <div class="mt-1 text-xs font-semibold flex items-center gap-1.5 ${apiStatus.cwa ? "text-emerald-600 dark:text-emerald-400" : "text-sky-600 dark:text-sky-400"}">
              <span class="w-2 h-2 rounded-full ${apiStatus.cwa ? "bg-emerald-500" : "bg-sky-500"}"></span>
              ${apiStatus.cwa ? "Live API 已連線" : "Open-Meteo 即時預報"}
            </div>
          </div>
          <div class="rounded-xl border border-slate-200 dark:border-slate-800 p-3.5 bg-slate-50/70 dark:bg-slate-950/50">
            <div class="text-xs text-slate-500">Google Maps Places</div>
            <div class="mt-1 text-xs font-semibold flex items-center gap-1.5 ${apiStatus.google_maps ? "text-emerald-600 dark:text-emerald-400" : "text-sky-600 dark:text-sky-400"}">
              <span class="w-2 h-2 rounded-full ${apiStatus.google_maps ? "bg-emerald-500" : "bg-sky-500"}"></span>
              ${apiStatus.google_maps ? "Live API 已連線" : "OSM / 精選在地餐廳庫"}
            </div>
          </div>
          <div class="rounded-xl border border-slate-200 dark:border-slate-800 p-3.5 bg-slate-50/70 dark:bg-slate-950/50">
            <div class="text-xs text-slate-500">LLM 食譜研發</div>
            <div class="mt-1 text-xs font-semibold flex items-center gap-1.5 ${apiStatus.llm ? "text-emerald-600 dark:text-emerald-400" : "text-sky-600 dark:text-sky-400"}">
              <span class="w-2 h-2 rounded-full ${apiStatus.llm ? "bg-emerald-500" : "bg-sky-500"}"></span>
              ${apiStatus.llm ? `Live AI (${llmCfg.model || "gemini-4-hydrogen"})` : "智慧食譜引擎"}
            </div>
            ${apiStatus.llm ? `<div class="mt-1 text-[11px] text-slate-500 dark:text-slate-400">思考深度：${llmCfg.thinking_level || "medium"}</div>` : ""}
          </div>
        </div>
      </div>

      <div>
        <h4 class="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-2.5">已載入核心模組 (${activeWidgets.length})</h4>
        <div class="space-y-2">
          ${activeWidgets
            .map(
              (w) => `
            <div class="rounded-xl border border-slate-200 dark:border-slate-800 px-4 py-3 flex items-center justify-between gap-3">
              <div class="min-w-0">
                <div class="flex items-center gap-2">
                  <strong class="text-sm font-semibold">${w.name}</strong>
                  <code class="text-[11px] px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">${w.id}</code>
                </div>
                <p class="text-xs text-slate-500 dark:text-slate-400 mt-0.5 truncate">${w.description || ""}</p>
              </div>
              <span class="shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300">運作中</span>
            </div>
          `
            )
            .join("")}
        </div>
      </div>
    `;
    modal.classList.remove("hidden");
    refreshIcons();
  });

  closeBtn.addEventListener("click", () => modal.classList.add("hidden"));
  modal.addEventListener("click", (e) => {
    if (e.target === modal) modal.classList.add("hidden");
  });
}

function initGlobalKeyboardShortcuts() {
  document.addEventListener("keydown", (e) => {
    const activeEl = document.activeElement;
    const isTyping =
      activeEl &&
      (activeEl.tagName === "INPUT" ||
        activeEl.tagName === "TEXTAREA" ||
        activeEl.tagName === "SELECT" ||
        activeEl.isContentEditable);

    if (e.key === "/" && !isTyping && !e.metaKey && !e.ctrlKey && !e.altKey) {
      const visibleSearchInputs = Array.from(
        document.querySelectorAll("[data-module-search-input]")
      ).filter((el) => el.offsetParent !== null);
      if (visibleSearchInputs.length > 0) {
        e.preventDefault();
        const target = visibleSearchInputs[0];
        target.scrollIntoView({ behavior: "smooth", block: "center" });
        target.focus();
        if (typeof target.select === "function") target.select();
      }
      return;
    }

    if (e.key === "Escape") {
      if (activeEl && activeEl.hasAttribute("data-module-search-input")) {
        if (activeEl.value) {
          activeEl.value = "";
          activeEl.dispatchEvent(new Event("input", { bubbles: true }));
        } else {
          activeEl.blur();
        }
        return;
      }
      ["recipe-modal", "meal-set-modal", "settings-modal", "plugin-modal", "mobile-more-sheet"].forEach((id) => {
        document.getElementById(id)?.classList.add("hidden");
      });
    }
  });
}

async function bootstrap() {
  startLiveClock();
  initViewNavigation();
  initThemeToggle();
  initHeaderGpsButton();
  initMobileMoreSheet();
  initGlobalKeyboardShortcuts();

  const openSettingsModal = initSettingsModal();
  initPluginModal();

  // 初始化精簡總覽中心（先渲染骨架讓畫面秒開）
  const overviewEl = document.getElementById("overview-hub");
  overviewHub = new OverviewHub({
    container: overviewEl,
    onNavigate: (viewName) => navigateToView(viewName),
    onOpenSettings: () => openSettingsModal(),
    onRefreshAqi: async () => {
      await WeatherWidget.refreshAirQuality({ silent: false });
    },
    onRefreshWeatherAll: async () => {
      await WeatherWidget.refreshAll({ silent: false });
    },
    getSettings: () => globalContext.settings,
  });
  overviewHub.render();

  await fetchInitialContext();
  overviewHub.render();
  // 每次開啟或重新整理頁面皆即時抓取最新 10 則 AI 與國內外焦點消息（非阻塞並發執行）
  overviewHub.refreshNews({ silent: true });
  await widgetRegistry.mountAll(globalContext);
  refreshIcons();
}

document.addEventListener("DOMContentLoaded", bootstrap);
