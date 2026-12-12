/**
 * 模組 2：住家周邊 / 當前位置外食三選一（Google Maps / OSM 串接）UI 元件
 * - 支援「🏠 住家周邊」與「📍 當前位置 (GPS)」一鍵切換，手機外出時直接推薦附近 4.0★+ 營業中餐廳
 * - 同步推送摘要事件供總覽頁即時顯示
 */
import { showToast, refreshIcons } from "../core/widgetRegistry.js";
import {
  getActiveLocation,
  requestCurrentPosition,
  switchToHomeLocation,
} from "../core/locationService.js";

let currentContainer = null;
let currentContext = null;
let diningData = null;
let selectedPeriod = null; // 'breakfast' | 'lunch' | 'dinner'
let bootstrapPollTimer = null;
let bootstrapPollAttempts = 0;
let isLocating = false;
let isLoading = false;
let locationListenerBound = false;

function emitDiningSummary() {
  if (!diningData) return;
  window.dispatchEvent(
    new CustomEvent("dashboard:widget-data", {
      detail: {
        id: "dining",
        data: diningData,
      },
    })
  );
}

export const DiningWidget = {
  id: "dining",
  name: "周邊外食三選一",
  description: "依據住家或手機當前 GPS 位置，挑選周邊 4.0★ 以上營業中餐廳 3 間",
  slotSelector: "#widget-slot-left",

  async mount(container, context) {
    currentContainer = container;
    currentContext = context;
    this.bindGlobalLocationListener();
    await this.loadData();
  },

  bindGlobalLocationListener() {
    if (locationListenerBound) return;
    locationListenerBound = true;
    window.addEventListener("dashboard:location-changed", async (evt) => {
      const reason = evt?.detail?.reason;
      if (reason === "locating" || reason === "gps_error") {
        isLocating = reason === "locating";
        this.render();
        return;
      }
      isLocating = false;
      await this.loadData();
    });
  },

  async refresh() {
    await this.loadData();
  },

  async loadData() {
    if (bootstrapPollTimer) {
      clearTimeout(bootstrapPollTimer);
      bootstrapPollTimer = null;
    }
    const activeLoc = getActiveLocation(currentContext?.settings);
    isLoading = true;
    if (diningData) this.render();

    const params = new URLSearchParams();
    if (activeLoc.isGps) {
      params.set("lat", String(activeLoc.lat));
      params.set("lng", String(activeLoc.lng));
      params.set("county", activeLoc.county);
      params.set("town", activeLoc.town);
      params.set("radius", String(activeLoc.radius));
      params.set("label", activeLoc.label);
    }

    const qs = params.toString();
    const res = await fetch(`/api/modules/dining${qs ? `?${qs}` : ""}`);
    diningData = await res.json();
    isLoading = false;
    if (!selectedPeriod) {
      selectedPeriod = diningData.active_period || "lunch";
    }
    this.render();
    emitDiningSummary();

    // 若背景正在同步 Google Maps / OSM 即時資料，自動靜默補抓最新結果並更新畫面
    if (diningData.cache_layer === "bootstrap_local" && bootstrapPollAttempts < 6) {
      bootstrapPollAttempts += 1;
      bootstrapPollTimer = setTimeout(() => {
        this.loadData();
      }, 1500);
    } else {
      bootstrapPollAttempts = 0;
    }
  },

  async rerollCurrentPeriod() {
    const period = selectedPeriod || "lunch";
    const activeLoc = getActiveLocation(currentContext?.settings);
    const body = { period };
    if (activeLoc.isGps) {
      body.lat = activeLoc.lat;
      body.lng = activeLoc.lng;
      body.county = activeLoc.county;
      body.town = activeLoc.town;
      body.radius = activeLoc.radius;
      body.label = activeLoc.label;
    }

    const res = await fetch("/api/modules/dining/refresh", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    diningData = await res.json();
    this.render();
    emitDiningSummary();
    const periodObj = diningData.periods[period];
    showToast(`已為「${periodObj.label}」重新挑選 3 間周邊餐廳`);
  },

  render() {
    if (!currentContainer || !diningData) return;
    const loc = diningData.location;
    const activeLoc = getActiveLocation(currentContext?.settings);
    const isGpsMode = Boolean(loc.is_gps || activeLoc.isGps);
    const periodObj = diningData.periods[selectedPeriod] || diningData.periods.lunch;
    const places = periodObj.places || [];
    const updatedStr = periodObj.updated_at
      ? new Date(periodObj.updated_at).toLocaleTimeString("zh-TW", { hour: "2-digit", minute: "2-digit", hour12: false })
      : "";
    const locTitle = loc.label || `${loc.county}${loc.town}`;

    currentContainer.innerHTML = `
      <article class="ui-card">
        <div class="ui-card-header">
          <div class="flex items-center gap-3 min-w-0">
            <div class="w-10 h-10 rounded-2xl bg-amber-50 dark:bg-amber-950/60 text-amber-600 dark:text-amber-400 border border-amber-200/70 dark:border-amber-900 flex items-center justify-center shrink-0">
              <i data-lucide="utensils" class="w-5 h-5"></i>
            </div>
            <div class="min-w-0">
              <div class="flex items-center gap-2 flex-wrap">
                <h2 class="text-base font-bold tracking-tight truncate">今日三餐外食三選一</h2>
                ${
                  isGpsMode
                    ? `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300">
                        <i data-lucide="locate-fixed" class="w-3 h-3"></i>
                        當前位置
                      </span>`
                    : ""
                }
              </div>
              <p class="text-xs text-slate-500 dark:text-slate-400 truncate mt-0.5">${locTitle} • 半徑 ${(loc.radius / 1000).toFixed(1)} km 內</p>
            </div>
          </div>

          <button type="button" class="ui-btn-secondary !h-9 !px-3.5" id="btn-dining-reroll" title="重新抽選本餐期 3 間餐廳" ${isLoading ? "disabled" : ""}>
            <i data-lucide="${isLoading ? "loader-2" : "dices"}" class="w-3.5 h-3.5 ${isLoading ? "animate-spin" : ""}"></i>
            <span>${isLoading ? "載入中" : "換一組"}</span>
          </button>
        </div>

        <div class="ui-card-body space-y-4">
          <!-- 定位模式切換列（專為手機外出覓食設計） -->
          <div class="flex items-center justify-between gap-2 flex-wrap rounded-2xl bg-slate-50/90 dark:bg-slate-900/70 border border-slate-200/75 dark:border-slate-800 p-2">
            <div class="inline-flex items-center gap-1.5 flex-1 min-w-0">
              <button
                type="button"
                id="btn-dining-mode-home"
                class="flex-1 sm:flex-none inline-flex items-center justify-center gap-1.5 h-9 px-3 rounded-xl text-xs font-semibold transition-all cursor-pointer ${
                  !isGpsMode
                    ? "bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-sm border border-slate-200/80 dark:border-slate-700"
                    : "text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200"
                }"
              >
                <i data-lucide="home" class="w-3.5 h-3.5"></i>
                <span>住家周邊</span>
              </button>
              <button
                type="button"
                id="btn-dining-mode-gps"
                class="flex-1 sm:flex-none inline-flex items-center justify-center gap-1.5 h-9 px-3 rounded-xl text-xs font-semibold transition-all cursor-pointer ${
                  isGpsMode
                    ? "bg-amber-500 text-white shadow-sm"
                    : "text-slate-600 dark:text-slate-300 hover:bg-white/70 dark:hover:bg-slate-800/70"
                }"
                ${isLocating ? "disabled" : ""}
              >
                <i data-lucide="${isLocating ? "loader-2" : "locate-fixed"}" class="w-3.5 h-3.5 ${isLocating ? "animate-spin" : ""}"></i>
                <span>${isLocating ? "GPS 定位中..." : isGpsMode ? "重新定位當前位置" : "找我附近餐廳"}</span>
              </button>
            </div>
            <span class="hidden sm:inline-flex items-center gap-1 text-[11px] text-slate-500 dark:text-slate-400 px-2">
              <i data-lucide="shield-check" class="w-3.5 h-3.5 text-emerald-500"></i>
              嚴格篩選 ${loc.radius}m 內
            </span>
          </div>

          <!-- 三餐時段切換 -->
          <div class="seg-tabs !grid grid-cols-3 w-full">
            <button type="button" class="seg-tab !py-2 ${selectedPeriod === "breakfast" ? "active" : ""}" data-dining-period="breakfast">
              <i data-lucide="sunrise" class="w-3.5 h-3.5"></i>
              <span>早餐</span>
            </button>
            <button type="button" class="seg-tab !py-2 ${selectedPeriod === "lunch" ? "active" : ""}" data-dining-period="lunch">
              <i data-lucide="sun" class="w-3.5 h-3.5"></i>
              <span>午餐</span>
            </button>
            <button type="button" class="seg-tab !py-2 ${selectedPeriod === "dinner" ? "active" : ""}" data-dining-period="dinner">
              <i data-lucide="moon" class="w-3.5 h-3.5"></i>
              <span>晚餐</span>
            </button>
          </div>

          <div class="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400 px-1">
            <span>${isGpsMode ? "依您目前的 GPS 座標即時篩選" : `排程每日 ${periodObj.scheduled_time} 更新`}</span>
            <span class="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400 font-medium">
              <i data-lucide="navigation" class="w-3 h-3"></i>
              半徑 ${(loc.radius / 1000).toFixed(1)} km
            </span>
          </div>

          <!-- 餐廳清單 -->
          <div class="space-y-3">
            ${
              places.length === 0
                ? `
                <div class="rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 p-6 text-center space-y-2">
                  <i data-lucide="map-pin-off" class="w-6 h-6 mx-auto text-slate-400"></i>
                  <div class="text-sm font-semibold">半徑 ${loc.radius}m 內找不到符合餐廳</div>
                  <p class="text-xs text-slate-500">可點擊上方「地點設定」調大搜尋半徑，或改用「換一組」重試。</p>
                </div>
              `
                : places
                    .map(
                      (place, idx) => `
                  <div class="group rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/50 hover:border-amber-300/80 dark:hover:border-amber-800/70 hover:bg-white dark:hover:bg-slate-900 p-4 transition-all space-y-2.5">
                    <div class="flex items-start justify-between gap-3">
                      <div class="flex items-start gap-3 min-w-0">
                        <span class="w-7 h-7 rounded-xl bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-xs font-bold flex items-center justify-center shrink-0 mt-0.5">${idx + 1}</span>
                        <div class="min-w-0">
                          <h3 class="text-sm sm:text-base font-bold text-slate-900 dark:text-slate-100 truncate">${place.name}</h3>
                          <p class="text-xs text-slate-500 dark:text-slate-400 mt-0.5">${place.category || "在地餐廳"}</p>
                        </div>
                      </div>
                      ${
                        place.rating != null
                          ? `<span class="shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-xl bg-amber-100/90 dark:bg-amber-950/80 text-amber-800 dark:text-amber-300 text-xs font-bold tabular-nums">
                              <i data-lucide="star" class="w-3 h-3 fill-current"></i>
                              ${Number(place.rating).toFixed(1)}
                            </span>`
                          : `<span class="shrink-0 text-[11px] font-medium px-2 py-0.5 rounded-lg bg-slate-200/70 dark:bg-slate-800 text-slate-600 dark:text-slate-300">真實店家</span>`
                      }
                    </div>

                    <div class="flex items-center flex-wrap gap-x-3 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
                      <span class="inline-flex items-center gap-1 ${place.is_open === false ? "text-slate-500 dark:text-slate-400" : "text-emerald-600 dark:text-emerald-400"} font-medium">
                        <span class="w-1.5 h-1.5 rounded-full ${place.is_open === false ? "bg-slate-400" : "bg-emerald-500"}"></span>
                        ${place.open_status_text || "營業中"}
                      </span>
                      <span class="inline-flex items-center gap-1 font-medium text-slate-700 dark:text-slate-300">
                        <i data-lucide="navigation" class="w-3 h-3 text-amber-500"></i>
                        ${place.distance_text}
                      </span>
                      <span class="inline-flex items-center gap-1">
                        <i data-lucide="clock" class="w-3 h-3"></i>
                        ${place.open_hours}
                      </span>
                    </div>

                    <div class="pt-2.5 border-t border-slate-200/70 dark:border-slate-800/80 flex items-center justify-between gap-2 flex-wrap">
                      <span class="text-[11px] text-slate-500 dark:text-slate-400 truncate max-w-[200px]" title="${place.address}">${place.address}</span>
                      <div class="flex items-center gap-1.5">
                        ${
                          place.maps_search_url
                            ? `<a href="${place.maps_search_url}" target="_blank" rel="noopener noreferrer" class="ui-btn-secondary !h-8 !px-3 !text-xs">
                                <i data-lucide="search" class="w-3 h-3"></i>
                                <span>評價</span>
                              </a>`
                            : ""
                        }
                        <a href="${place.maps_url}" target="_blank" rel="noopener noreferrer" class="ui-btn-primary !h-8 !px-3 !text-xs">
                          <i data-lucide="map-pin" class="w-3 h-3"></i>
                          <span>導航</span>
                        </a>
                      </div>
                    </div>
                  </div>
                `
                    )
                    .join("")
            }
          </div>
        </div>

        <div class="ui-card-footer">
          <span class="truncate max-w-[70%]">${periodObj.source}</span>
          <span class="tabular-nums">生成於 ${updatedStr}</span>
        </div>
      </article>
    `;

    this.bindEvents();
    refreshIcons();
  },

  bindEvents() {
    currentContainer.querySelectorAll("[data-dining-period]").forEach((btn) => {
      btn.addEventListener("click", () => {
        selectedPeriod = btn.getAttribute("data-dining-period");
        this.render();
      });
    });

    const homeBtn = currentContainer.querySelector("#btn-dining-mode-home");
    if (homeBtn) {
      homeBtn.addEventListener("click", () => {
        switchToHomeLocation();
        showToast("已切換回住家周邊餐廳");
      });
    }

    const gpsBtn = currentContainer.querySelector("#btn-dining-mode-gps");
    if (gpsBtn) {
      gpsBtn.addEventListener("click", async () => {
        try {
          const gps = await requestCurrentPosition({ activateMode: true, forceFresh: true });
          showToast(`已依當前位置尋找餐廳：${gps.detailLabel || gps.fullName}`);
        } catch (err) {
          showToast(err.message || "無法取得目前位置", 4500);
        }
      });
    }

    const rerollBtn = currentContainer.querySelector("#btn-dining-reroll");
    if (rerollBtn) {
      rerollBtn.addEventListener("click", async () => {
        rerollBtn.disabled = true;
        rerollBtn.innerHTML = `<i data-lucide="loader-2" class="w-3.5 h-3.5 animate-spin"></i><span>挑選中</span>`;
        refreshIcons();
        await this.rerollCurrentPeriod();
      });
    }
  },
};
