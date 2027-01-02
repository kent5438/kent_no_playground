/**
 * 模組 1：中央氣象署 (CWA) 天氣預報與即時空氣品質監測 UI 元件
 * - 每次開啟頁面自動重抓最新空氣品質 (AQI / PM2.5 / PM10 / O3)
 * - 支援「📍 當前位置 (GPS)」與「🏠 住家預設」一鍵切換（手機行動友善）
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
let activeView = "hourly"; // 'hourly' | 'weekly'
let weatherData = null;
let isAqiRefreshing = false;
let isWeatherRefreshing = false;
let isLocating = false;
let locationListenerBound = false;
let savedHourlyScrollLeft = 0;
let lastLocationKey = "";
let hourlyCleanupFn = null;

function emitWeatherSummary() {
  if (!weatherData) return;
  window.dispatchEvent(
    new CustomEvent("dashboard:widget-data", {
      detail: {
        id: "weather",
        data: weatherData,
        isAqiRefreshing,
        isWeatherRefreshing,
      },
    })
  );
}

export const WeatherWidget = {
  id: "weather",
  name: "中央氣象署 (CWA) 天氣預報",
  description: "逐時 (36hr) 與每週 (7天) 預報、開啟即時重抓空氣品質監測、GPS 當前位置定位",
  slotSelector: "#widget-slot-top",

  async mount(container, context) {
    currentContainer = container;
    currentContext = context;
    this.bindGlobalLocationListener();
    // 1. 先極速載入氣象快取讓畫面秒開
    await this.loadData(false);
    // 2. 每次開啟頁面皆自動即時重抓最新空氣品質（不阻塞初次繪製）
    this.refreshAirQuality({ silent: true });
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
      await this.loadData(false);
      this.refreshAirQuality({ silent: true });
    });
  },

  async refresh() {
    await this.refreshAll({ silent: true });
  },

  /** 強制同步最新氣象預報與空氣品質（可供總覽頁與天氣詳細頁共用） */
  async refreshAll({ silent = false } = {}) {
    if (isWeatherRefreshing) return;
    isWeatherRefreshing = true;
    this.render();
    emitWeatherSummary();
    try {
      await this.loadData(true);
      if (!silent && weatherData?.location?.full_name) {
        showToast(`已全部同步 ${weatherData.location.full_name} 最新氣象與空氣品質`);
      }
    } catch {
      if (!silent) {
        showToast("同步氣象與空氣品質失敗，請稍後再試");
      }
    } finally {
      isWeatherRefreshing = false;
      this.render();
      emitWeatherSummary();
    }
  },

  async loadData(forceRefresh = false) {
    const activeLoc = getActiveLocation(currentContext?.settings);
    const locKey = activeLoc.isGps
      ? `gps:${activeLoc.lat},${activeLoc.lng}`
      : `${activeLoc.county}:${activeLoc.town}`;
    if (forceRefresh || locKey !== lastLocationKey) {
      savedHourlyScrollLeft = 0;
      lastLocationKey = locKey;
    }

    const params = new URLSearchParams({
      county: activeLoc.county,
      town: activeLoc.town,
      refresh: String(Boolean(forceRefresh)),
    });
    if (activeLoc.isGps) {
      params.set("lat", String(activeLoc.lat));
      params.set("lng", String(activeLoc.lng));
      params.set("label", activeLoc.label);
    }

    const res = await fetch(`/api/modules/weather?${params.toString()}`);
    weatherData = await res.json();
    this.render();
    emitWeatherSummary();
  },

  /** 強制向環境部 / Open-Meteo 重抓最新空氣品質（每次開啟與手動點擊皆會觸發） */
  async refreshAirQuality({ silent = false } = {}) {
    if (isAqiRefreshing) return;
    isAqiRefreshing = true;
    this.render();
    emitWeatherSummary();

    try {
      const activeLoc = getActiveLocation(currentContext?.settings);
      const params = new URLSearchParams({
        county: activeLoc.county,
        town: activeLoc.town,
        refresh: "true",
      });
      if (activeLoc.isGps) {
        params.set("lat", String(activeLoc.lat));
        params.set("lng", String(activeLoc.lng));
      }
      const res = await fetch(`/api/modules/weather/aqi?${params.toString()}`);
      const payload = await res.json();
      if (payload?.ok && payload.air_quality && weatherData) {
        weatherData.air_quality = payload.air_quality;
        if (!silent) {
          showToast(`已重抓最新空氣品質：AQI ${payload.air_quality.aqi}（${payload.air_quality.label}）`);
        }
      }
    } catch {
      if (!silent) {
        showToast("空氣品質重抓失敗，暫時顯示既有快取");
      }
    } finally {
      isAqiRefreshing = false;
      this.render();
      emitWeatherSummary();
    }
  },

  render() {
    if (!currentContainer || !weatherData) return;
    const existingScroller = currentContainer.querySelector("#hourly-scroll-track");
    if (existingScroller && existingScroller.clientWidth > 0) {
      savedHourlyScrollLeft = existingScroller.scrollLeft;
    }
    if (hourlyCleanupFn) {
      hourlyCleanupFn();
      hourlyCleanupFn = null;
    }

    const loc = weatherData.location;
    const cur = weatherData.current;
    const activeLoc = getActiveLocation(currentContext?.settings);
    const isGpsMode = activeLoc.isGps;

    const locationsMap = currentContext?.locations || { 新竹縣: [{ town: "竹東鎮", lat: 24.7376, lng: 121.0887 }] };
    const counties = Object.keys(locationsMap);
    const selectedCounty = counties.includes(loc.county) ? loc.county : counties[0];
    const townsForCounty = locationsMap[selectedCounty] || [{ town: loc.town }];

    const countyOptionsHtml = counties
      .map((c) => `<option value="${c}" ${c === selectedCounty ? "selected" : ""}>${c}</option>`)
      .join("");

    const townOptionsHtml = townsForCounty
      .map((t) => `<option value="${t.town}" ${t.town === loc.town ? "selected" : ""}>${t.town}</option>`)
      .join("");

    const updatedTimeStr = weatherData.updated_at
      ? new Date(weatherData.updated_at).toLocaleTimeString("zh-TW", { hour: "2-digit", minute: "2-digit", hour12: false })
      : "";

    const aqi = weatherData.air_quality || {
      aqi: 38,
      pm2_5: 10.5,
      pm10: 18.2,
      ozone: 48,
      level: "good",
      label: "良好",
      advice: "空氣品質清新，適合戶外活動與開窗通風",
    };

    const aqiThemeMap = {
      good: {
        box: "border-emerald-300/80 dark:border-emerald-800/80 bg-gradient-to-r from-emerald-50/90 via-teal-50/60 to-white dark:from-emerald-950/45 dark:via-teal-950/30 dark:to-slate-900",
        badge: "bg-emerald-600 text-white",
        num: "text-emerald-700 dark:text-emerald-300",
        bar: "bg-emerald-500",
      },
      moderate: {
        box: "border-amber-300/80 dark:border-amber-800/80 bg-gradient-to-r from-amber-50/90 via-yellow-50/60 to-white dark:from-amber-950/45 dark:via-yellow-950/25 dark:to-slate-900",
        badge: "bg-amber-500 text-white",
        num: "text-amber-700 dark:text-amber-300",
        bar: "bg-amber-500",
      },
      sensitive: {
        box: "border-orange-300/90 dark:border-orange-800/80 bg-gradient-to-r from-orange-50/90 via-amber-50/60 to-white dark:from-orange-950/45 dark:via-amber-950/25 dark:to-slate-900",
        badge: "bg-orange-600 text-white",
        num: "text-orange-700 dark:text-orange-300",
        bar: "bg-orange-500",
      },
      unhealthy: {
        box: "border-rose-300/90 dark:border-rose-800/80 bg-gradient-to-r from-rose-50/90 via-red-50/60 to-white dark:from-rose-950/45 dark:via-red-950/25 dark:to-slate-900",
        badge: "bg-rose-600 text-white",
        num: "text-rose-700 dark:text-rose-300",
        bar: "bg-rose-500",
      },
      very_unhealthy: {
        box: "border-purple-300/90 dark:border-purple-800/80 bg-gradient-to-r from-purple-50/90 via-fuchsia-50/60 to-white dark:from-purple-950/45 dark:via-fuchsia-950/25 dark:to-slate-900",
        badge: "bg-purple-600 text-white",
        num: "text-purple-700 dark:text-purple-300",
        bar: "bg-purple-500",
      },
      hazardous: {
        box: "border-red-400/90 dark:border-red-900 bg-gradient-to-r from-red-100/90 via-rose-50/60 to-white dark:from-red-950/60 dark:via-rose-950/35 dark:to-slate-900",
        badge: "bg-red-800 text-white",
        num: "text-red-800 dark:text-red-300",
        bar: "bg-red-700",
      },
    };
    const aqiUpdatedStr = aqi.updated_at
      ? new Date(aqi.updated_at).toLocaleString("zh-TW", {
          month: "2-digit",
          day: "2-digit",
          hour: "2-digit",
          minute: "2-digit",
          hour12: false,
        })
      : "";
    const aqiScheduleText = aqi.update_schedule || "開啟即重抓 · 每日 06:00 / 16:00 排程";
    const aqiSourceText = aqi.source || "";
    const aqiStationText = aqi.station_name || "";
    const aqiPollutantText = aqi.pollutant || "";
    const aqiOzoneUnit = aqi.ozone_unit || "ppb";
    const fmtAqiVal = (v) => (v !== null && v !== undefined && v !== "" ? v : "--");
    const aqiTheme = aqiThemeMap[aqi.level] || aqiThemeMap.good;
    const aqiBarPct = Math.max(6, Math.min(100, Math.round((Number(aqi.aqi) / 200) * 100)));

    currentContainer.innerHTML = `
      <article class="ui-card">
        <div class="ui-card-header">
          <div class="flex items-center gap-3 min-w-0">
            <div class="w-10 h-10 rounded-2xl bg-sky-50 dark:bg-sky-950/60 text-sky-600 dark:text-sky-400 border border-sky-200/70 dark:border-sky-900 flex items-center justify-center shrink-0">
              <i data-lucide="cloud-sun" class="w-5 h-5"></i>
            </div>
            <div class="min-w-0">
              <div class="flex items-center gap-2 flex-wrap">
                <h2 class="text-base font-bold tracking-tight truncate">天氣預報與空氣品質</h2>
                ${
                  isGpsMode
                    ? `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-sky-100 text-sky-700 dark:bg-sky-950 dark:text-sky-300">
                        <i data-lucide="locate-fixed" class="w-3 h-3"></i>
                        當前位置
                      </span>`
                    : ""
                }
              </div>
              <p class="text-xs text-slate-500 dark:text-slate-400 truncate mt-0.5">${loc.full_name}${isGpsMode && activeLoc.accuracy ? ` (±${activeLoc.accuracy}m)` : ""} • 即時與未來天氣</p>
            </div>
          </div>

          <div class="flex items-center gap-2 flex-wrap w-full sm:w-auto">
            <button
              type="button"
              id="btn-weather-gps"
              class="${isGpsMode ? "ui-btn-primary !bg-sky-600 hover:!bg-sky-700 !text-white" : "ui-btn-secondary"} !h-9 !px-3 !text-xs flex-1 sm:flex-none"
              title="使用手機／裝置目前 GPS 位置"
              ${isLocating ? "disabled" : ""}
            >
              <i data-lucide="${isLocating ? "loader-2" : "locate-fixed"}" class="w-3.5 h-3.5 ${isLocating ? "animate-spin" : ""}"></i>
              <span>${isLocating ? "定位中..." : isGpsMode ? "重新定位" : "當前位置"}</span>
            </button>
            ${
              isGpsMode
                ? `<button type="button" id="btn-weather-home" class="ui-btn-secondary !h-9 !px-3 !text-xs" title="切回住家預設地點">
                    <i data-lucide="home" class="w-3.5 h-3.5"></i>
                    <span>住家</span>
                  </button>`
                : `
                  <select id="weather-quick-county" class="ui-input !w-auto !h-9 !text-xs !px-2.5" aria-label="選擇縣市">
                    ${countyOptionsHtml}
                  </select>
                  <select id="weather-quick-town" class="ui-input !w-auto !h-9 !text-xs !px-2.5" aria-label="選擇鄉鎮市區">
                    ${townOptionsHtml}
                  </select>
                `
            }
            <button type="button" class="ui-btn-secondary !h-9 !px-3 !text-xs" id="btn-weather-refresh" title="全部同步最新氣象與空品" ${isWeatherRefreshing ? "disabled" : ""}>
              <i data-lucide="${isWeatherRefreshing ? "loader-2" : "refresh-cw"}" class="w-3.5 h-3.5 ${isWeatherRefreshing ? "animate-spin" : ""}"></i>
              <span class="hidden sm:inline">${isWeatherRefreshing ? "同步中..." : "全部同步"}</span>
            </button>
          </div>
        </div>

        <div class="ui-card-body">
          <div class="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
            <!-- 左側：當前天氣摘要 -->
            <div class="lg:col-span-4 rounded-2xl bg-gradient-to-br from-slate-900 via-sky-950 to-cyan-950 text-white p-5 flex flex-col justify-between gap-4 shadow-sm">
              <div>
                <div class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-white/10 border border-white/10 text-xs font-medium max-w-full">
                  <i data-lucide="${isGpsMode ? "locate-fixed" : "map-pin"}" class="w-3 h-3 text-sky-300 shrink-0"></i>
                  <span class="truncate">${loc.full_name}</span>
                </div>

                <div class="mt-4 flex items-center justify-between gap-3">
                  <div>
                    <div class="text-4xl sm:text-5xl font-extrabold tracking-tight tabular-nums leading-none">${cur.temp}°C</div>
                    <div class="mt-1.5 text-sm text-sky-100/90 font-medium">${cur.condition} • ${cur.comfort}</div>
                  </div>
                  <div class="text-5xl leading-none select-none" aria-hidden="true">${cur.icon}</div>
                </div>
              </div>

              <div class="grid grid-cols-2 gap-2.5 pt-3 border-t border-white/10 text-xs">
                <div class="rounded-xl bg-white/10 px-3 py-2">
                  <div class="text-sky-200/75 text-[11px]">今日溫度</div>
                  <div class="font-semibold mt-0.5 tabular-nums">${cur.min_temp}° ~ ${cur.max_temp}°C</div>
                </div>
                <div class="rounded-xl bg-white/10 px-3 py-2">
                  <div class="text-sky-200/75 text-[11px]">降雨機率 / 雨量</div>
                  <div class="font-semibold mt-0.5 tabular-nums">${cur.pop}% · ${cur.rainfall_mm} mm</div>
                </div>
                <div class="rounded-xl bg-white/10 px-3 py-2">
                  <div class="text-sky-200/75 text-[11px]">風向 / 風級</div>
                  <div class="font-semibold mt-0.5">${cur.wind_dir} (${cur.wind_scale})</div>
                </div>
                <div class="rounded-xl bg-white/10 px-3 py-2">
                  <div class="text-sky-200/75 text-[11px]">平均風速</div>
                  <div class="font-semibold mt-0.5 tabular-nums">${cur.wind_speed_ms} m/s</div>
                </div>
              </div>
            </div>

            <!-- 右側：逐時 / 7日預報 -->
            <div class="lg:col-span-8 min-w-0 flex flex-col">
              <div class="flex items-center justify-between gap-2 mb-3 flex-wrap">
                <div class="seg-tabs" role="tablist">
                  <button type="button" class="seg-tab ${activeView === "hourly" ? "active" : ""}" data-weather-tab="hourly">
                    <i data-lucide="clock" class="w-3.5 h-3.5"></i>
                    <span>未來 36 小時</span>
                  </button>
                  <button type="button" class="seg-tab ${activeView === "weekly" ? "active" : ""}" data-weather-tab="weekly">
                    <i data-lucide="calendar-days" class="w-3.5 h-3.5"></i>
                    <span>未來 7 天</span>
                  </button>
                </div>
                <span class="text-[11px] text-slate-400 dark:text-slate-500">
                  ${activeView === "hourly" ? "可拉動下方拉桿、拖曳卡片或滾輪左右滑動" : "氣溫 · 降雨機率 · 風速風向"}
                </span>
              </div>

              <div class="flex-1">
                ${activeView === "hourly" ? this.renderHourlyHtml(weatherData.hourly) : this.renderWeeklyHtml(weatherData.weekly)}
              </div>
            </div>
          </div>

          <!-- 空氣品質監測放大專區 (每次開啟即時重抓 + 手動重抓鈕) -->
          <div class="mt-5 rounded-2xl border-2 ${aqiTheme.box} p-4 sm:p-5 shadow-sm">
            <div class="flex flex-col md:flex-row md:items-center justify-between gap-4">
              <!-- 左側：放大顯示 AQI 主數值與狀態燈號 -->
              <div class="flex items-start sm:items-center gap-3.5 sm:gap-4">
                <div class="w-14 h-14 sm:w-16 sm:h-16 rounded-2xl bg-white/95 dark:bg-slate-900/95 border border-slate-200/80 dark:border-slate-700 flex flex-col items-center justify-center shadow-sm shrink-0">
                  <span class="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">AQI</span>
                  <span class="text-2xl sm:text-3xl font-black tabular-nums leading-none mt-0.5 ${aqiTheme.num}">${fmtAqiVal(aqi.aqi)}</span>
                </div>
                <div class="min-w-0 flex-1">
                  <div class="flex items-center gap-2 flex-wrap">
                    <span class="text-base sm:text-lg font-extrabold tracking-tight text-slate-900 dark:text-slate-50 flex items-center gap-1.5">
                      <i data-lucide="wind" class="w-4 h-4 sm:w-5 sm:h-5 ${aqiTheme.num}"></i>
                      <span>空氣品質監測</span>
                    </span>
                    <span class="inline-flex items-center px-3 py-0.5 rounded-full text-xs sm:text-sm font-bold shadow-sm ${aqiTheme.badge}">
                      ${aqi.label}
                    </span>
                    ${
                      aqiStationText
                        ? `<span class="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-white/85 dark:bg-slate-900/85 text-slate-700 dark:text-slate-200 border border-slate-200/80 dark:border-slate-700">
                            <i data-lucide="radio" class="w-3 h-3 text-sky-500"></i>
                            <span>${aqiStationText}</span>
                          </span>`
                        : ""
                    }
                    ${
                      aqiPollutantText
                        ? `<span class="inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-slate-900/5 dark:bg-white/10 text-slate-700 dark:text-slate-200">
                            指標污染物：${aqiPollutantText}
                          </span>`
                        : ""
                    }
                    <button
                      type="button"
                      id="btn-aqi-refresh"
                      class="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-white/90 dark:bg-slate-900/90 hover:bg-white dark:hover:bg-slate-800 border border-slate-200/80 dark:border-slate-700 text-[11px] font-semibold text-slate-700 dark:text-slate-200 transition-colors cursor-pointer"
                      title="立即重新抓取最新空氣品質"
                      ${isAqiRefreshing ? "disabled" : ""}
                    >
                      <i data-lucide="${isAqiRefreshing ? "loader-2" : "refresh-cw"}" class="w-3 h-3 ${isAqiRefreshing ? "animate-spin" : ""}"></i>
                      <span>${isAqiRefreshing ? "重抓空品中..." : "重抓空品"}</span>
                    </button>
                  </div>
                  <p class="text-xs sm:text-sm font-medium text-slate-700 dark:text-slate-300 mt-1.5 leading-snug">
                    ${aqi.advice}
                  </p>
                  <div class="flex items-center gap-2 flex-wrap mt-1 text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                    <span class="inline-flex items-center gap-1">
                      <i data-lucide="clock" class="w-3 h-3"></i>
                      ${aqiScheduleText}${aqiUpdatedStr ? ` · 實測抓取 ${aqiUpdatedStr}` : ""}
                    </span>
                    ${aqiSourceText ? `<span>· ${aqiSourceText}${aqi.observed_at ? ` (${aqi.observed_at})` : ""}</span>` : ""}
                  </div>
                </div>
              </div>

              <!-- 右側：放大版 PM2.5 / PM10 / 臭氧數值格 -->
              <div class="grid grid-cols-3 gap-2.5 sm:gap-3 shrink-0 md:min-w-[310px]">
                <div class="rounded-xl bg-white/90 dark:bg-slate-900/90 border border-slate-200/70 dark:border-slate-800 px-3 py-2.5 text-center">
                  <div class="text-[11px] font-semibold text-slate-500 dark:text-slate-400">PM2.5</div>
                  <div class="text-lg sm:text-xl font-extrabold text-slate-900 dark:text-slate-50 tabular-nums mt-0.5">${fmtAqiVal(aqi.pm2_5)}</div>
                  <div class="text-[10px] text-slate-400">μg/m³</div>
                  ${aqi.pm2_5_avg != null ? `<div class="text-[10px] text-slate-500 dark:text-slate-400 tabular-nums mt-0.5">均 ${aqi.pm2_5_avg}</div>` : ""}
                </div>
                <div class="rounded-xl bg-white/90 dark:bg-slate-900/90 border border-slate-200/70 dark:border-slate-800 px-3 py-2.5 text-center">
                  <div class="text-[11px] font-semibold text-slate-500 dark:text-slate-400">PM10</div>
                  <div class="text-lg sm:text-xl font-extrabold text-slate-900 dark:text-slate-50 tabular-nums mt-0.5">${fmtAqiVal(aqi.pm10)}</div>
                  <div class="text-[10px] text-slate-400">μg/m³</div>
                  ${aqi.pm10_avg != null ? `<div class="text-[10px] text-slate-500 dark:text-slate-400 tabular-nums mt-0.5">均 ${aqi.pm10_avg}</div>` : ""}
                </div>
                <div class="rounded-xl bg-white/90 dark:bg-slate-900/90 border border-slate-200/70 dark:border-slate-800 px-3 py-2.5 text-center">
                  <div class="text-[11px] font-semibold text-slate-500 dark:text-slate-400">臭氧 O₃</div>
                  <div class="text-lg sm:text-xl font-extrabold text-slate-900 dark:text-slate-50 tabular-nums mt-0.5">${fmtAqiVal(aqi.ozone)}</div>
                  <div class="text-[10px] text-slate-400">${aqiOzoneUnit}</div>
                  ${aqi.o3_8hr != null ? `<div class="text-[10px] text-slate-500 dark:text-slate-400 tabular-nums mt-0.5">8h均 ${aqi.o3_8hr}</div>` : ""}
                </div>
              </div>
            </div>

            <!-- 空氣品質等級刻度條 -->
            <div class="mt-3.5 space-y-1">
              <div class="h-2 rounded-full bg-slate-200/80 dark:bg-slate-800 overflow-hidden">
                <div class="h-full rounded-full ${aqiTheme.bar} transition-all duration-300" style="width: ${aqiBarPct}%"></div>
              </div>
              <div class="flex items-center justify-between text-[10px] text-slate-500 dark:text-slate-400 tabular-nums">
                <span>0 良好</span>
                <span>50 普通</span>
                <span>100 敏感留意</span>
                <span>150+ 不健康</span>
              </div>
            </div>
          </div>
        </div>

        <div class="ui-card-footer">
          <span>資料來源：${weatherData.source}</span>
          <span class="tabular-nums">更新時間 ${updatedTimeStr}</span>
        </div>
      </article>
    `;

    this.bindEvents();
    refreshIcons();
  },

  renderHourlyHtml(hourlyList = []) {
    if (!hourlyList.length) {
      return `<div class="rounded-xl border border-dashed border-slate-200 dark:border-slate-800 p-6 text-center text-xs text-slate-500 dark:text-slate-400">目前尚無逐時預報資料</div>`;
    }

    const dayGroups = [];
    hourlyList.forEach((h, idx) => {
      if (!dayGroups.length || dayGroups[dayGroups.length - 1].label !== h.date_label) {
        dayGroups.push({ label: h.date_label, startIndex: idx });
      }
    });

    const itemsHtml = hourlyList
      .map(
        (h, idx) => `
        <div
          class="w-[96px] shrink-0 rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 hover:border-sky-400/70 dark:hover:border-sky-700 p-3 text-center transition-colors"
          data-hourly-idx="${idx}"
          data-date-label="${h.date_label}"
          data-time-label="${h.time}"
        >
          <div class="text-[10px] text-slate-400 dark:text-slate-500">${h.date_label}</div>
          <div class="text-xs font-semibold text-slate-700 dark:text-slate-300 mt-0.5 tabular-nums">${h.time}</div>
          <div class="text-2xl my-1.5 leading-none" title="${h.condition}">${h.icon}</div>
          <div class="text-base font-bold text-slate-900 dark:text-slate-50 tabular-nums">${h.temp}°</div>
          <div class="mt-1 inline-flex items-center gap-0.5 text-[11px] font-medium text-sky-600 dark:text-sky-400 tabular-nums" title="預估雨量 ${h.rainfall_mm} mm">
            ${h.pop}%
          </div>
          <div class="text-[10px] text-slate-400 dark:text-slate-500 mt-0.5 truncate" title="${h.wind_dir} ${h.wind_speed_ms}m/s">${h.wind_dir} ${h.wind_speed_ms}m/s</div>
        </div>
      `
      )
      .join("");

    const dayChipsHtml = dayGroups
      .map(
        (g, idx) => `
        <button
          type="button"
          class="hourly-day-chip ${idx === 0 ? "active" : ""}"
          data-hourly-jump-idx="${g.startIndex}"
          data-hourly-day-label="${g.label}"
        >
          ${g.label}
        </button>
      `
      )
      .join("");

    return `
      <div class="hourly-forecast-panel">
        <div class="hourly-strip-wrap relative">
          <div class="hourly-fade-left" id="hourly-fade-left" aria-hidden="true"></div>
          <div class="hourly-fade-right" id="hourly-fade-right" aria-hidden="true"></div>
          <div
            class="hourly-scroll relative flex gap-2.5 overflow-x-auto pb-1 select-none"
            id="hourly-scroll-track"
            tabindex="0"
            aria-label="未來 36 小時逐時天氣預報列表"
          >
            ${itemsHtml}
          </div>
        </div>

        <div class="mt-2.5 rounded-xl bg-slate-50/90 dark:bg-slate-950/60 border border-slate-200/80 dark:border-slate-800/90 px-2.5 py-2 space-y-1.5">
          <div class="flex items-center justify-between gap-2 flex-wrap">
            <span id="hourly-visible-range" class="text-[11px] font-semibold text-slate-600 dark:text-slate-300 tabular-nums">
              ${hourlyList[0].date_label} ${hourlyList[0].time} 起
            </span>
            <div class="flex items-center gap-1" role="group" aria-label="快速跳轉日期">
              ${dayChipsHtml}
            </div>
          </div>

          <div class="flex items-center gap-2">
            <button
              type="button"
              id="btn-hourly-prev"
              class="hourly-nav-btn shrink-0"
              aria-label="向左捲動逐時預報"
              title="向左捲動（可長按連續滑動）"
            >
              <i data-lucide="chevron-left" class="w-4 h-4"></i>
            </button>

            <div class="flex-1 flex items-center min-w-0">
              <input
                type="range"
                id="hourly-scrubber-range"
                class="hourly-scrubber-input w-full"
                min="0"
                max="1000"
                value="0"
                step="1"
                aria-label="左右拖曳檢視未來 36 小時預報"
              />
            </div>

            <button
              type="button"
              id="btn-hourly-next"
              class="hourly-nav-btn shrink-0"
              aria-label="向右捲動逐時預報"
              title="向右捲動（可長按連續滑動）"
            >
              <i data-lucide="chevron-right" class="w-4 h-4"></i>
            </button>
          </div>
        </div>
      </div>
    `;
  },

  renderWeeklyHtml(weeklyList = []) {
    const cardsHtml = weeklyList
      .map(
        (d) => `
        <div class="rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 p-3 text-center flex flex-col justify-between gap-1">
          <div>
            <div class="text-xs font-bold text-slate-800 dark:text-slate-200">${d.day_name}</div>
            <div class="text-[11px] text-slate-400 tabular-nums">${d.date}</div>
          </div>
          <div class="text-2xl my-1 leading-none" title="${d.condition}">${d.icon}</div>
          <div class="text-[11px] text-slate-500 dark:text-slate-400 truncate">${d.condition}</div>
          <div class="text-xs font-bold tabular-nums">
            <span class="text-slate-900 dark:text-slate-100">${d.max_temp}°</span>
            <span class="text-slate-400 font-normal">/ ${d.min_temp}°</span>
          </div>
          <div class="text-[11px] font-medium text-sky-600 dark:text-sky-400 tabular-nums">${d.pop}% · ${d.rainfall_mm}mm</div>
        </div>
      `
      )
      .join("");
    return `<div class="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2.5">${cardsHtml}</div>`;
  },

  bindEvents() {
    currentContainer.querySelectorAll("[data-weather-tab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        activeView = btn.getAttribute("data-weather-tab");
        this.render();
      });
    });

    const gpsBtn = currentContainer.querySelector("#btn-weather-gps");
    if (gpsBtn) {
      gpsBtn.addEventListener("click", async () => {
        try {
          const gps = await requestCurrentPosition({ activateMode: true, forceFresh: true });
          showToast(`已定位至當前位置：${gps.detailLabel || gps.fullName}`);
        } catch (err) {
          showToast(err.message || "無法取得目前位置", 4500);
        }
      });
    }

    const homeBtn = currentContainer.querySelector("#btn-weather-home");
    if (homeBtn) {
      homeBtn.addEventListener("click", () => {
        switchToHomeLocation();
        showToast("已切回住家預設地點");
      });
    }

    const aqiRefreshBtn = currentContainer.querySelector("#btn-aqi-refresh");
    if (aqiRefreshBtn) {
      aqiRefreshBtn.addEventListener("click", async () => {
        await this.refreshAirQuality({ silent: false });
      });
    }

    const refreshBtn = currentContainer.querySelector("#btn-weather-refresh");
    if (refreshBtn) {
      refreshBtn.addEventListener("click", async () => {
        await this.refreshAll({ silent: false });
      });
    }

    const countySelect = currentContainer.querySelector("#weather-quick-county");
    const townSelect = currentContainer.querySelector("#weather-quick-town");

    if (countySelect) {
      countySelect.addEventListener("change", async () => {
        const newCounty = countySelect.value;
        const locationsMap = currentContext?.locations || {};
        const firstTownObj = (locationsMap[newCounty] && locationsMap[newCounty][0]) || {
          town: "",
          lat: 24.7376,
          lng: 121.0887,
        };
        await this.applyLocationChange(newCounty, firstTownObj.town, firstTownObj.lat, firstTownObj.lng);
      });
    }

    if (townSelect) {
      townSelect.addEventListener("change", async () => {
        const county = countySelect.value;
        const newTown = townSelect.value;
        const locationsMap = currentContext?.locations || {};
        const townObj = (locationsMap[county] || []).find((t) => t.town === newTown) || {
          lat: 24.7376,
          lng: 121.0887,
        };
        await this.applyLocationChange(county, newTown, townObj.lat, townObj.lng);
      });
    }

    if (activeView === "hourly") {
      this.initHourlyScroller();
    }
  },

  initHourlyScroller() {
    const scroller = currentContainer.querySelector("#hourly-scroll-track");
    const range = currentContainer.querySelector("#hourly-scrubber-range");
    const prevBtn = currentContainer.querySelector("#btn-hourly-prev");
    const nextBtn = currentContainer.querySelector("#btn-hourly-next");
    const fadeLeft = currentContainer.querySelector("#hourly-fade-left");
    const fadeRight = currentContainer.querySelector("#hourly-fade-right");
    const rangeLabel = currentContainer.querySelector("#hourly-visible-range");
    const dayChips = Array.from(currentContainer.querySelectorAll("[data-hourly-jump-idx]"));

    if (!scroller || !range) return;

    const cards = Array.from(scroller.querySelectorAll("[data-hourly-idx]"));
    const abortController = new AbortController();
    const { signal } = abortController;

    let isScrubbing = false;
    let isDragging = false;
    let dragStartX = 0;
    let dragStartScrollLeft = 0;
    let hasRestoredScroll = false;
    let rafId = 0;
    let holdTimeout = null;
    let holdInterval = null;

    const getMaxScroll = () => Math.max(0, scroller.scrollWidth - scroller.clientWidth);

    const stopHold = () => {
      if (holdTimeout) {
        clearTimeout(holdTimeout);
        holdTimeout = null;
      }
      if (holdInterval) {
        clearInterval(holdInterval);
        holdInterval = null;
      }
    };

    const syncUI = ({ skipRangeValue = false } = {}) => {
      if (scroller.clientWidth === 0) return;

      const maxScroll = getMaxScroll();
      const curLeft = Math.max(0, Math.min(maxScroll, scroller.scrollLeft));
      savedHourlyScrollLeft = curLeft;

      const ratio = maxScroll > 0 ? curLeft / maxScroll : 0;
      const pct = `${(ratio * 100).toFixed(2)}%`;

      range.disabled = maxScroll <= 1;
      range.style.setProperty("--scrub-pct", pct);
      if (!skipRangeValue) {
        range.value = String(Math.round(ratio * 1000));
      }

      if (prevBtn) prevBtn.disabled = curLeft <= 2;
      if (nextBtn) nextBtn.disabled = maxScroll <= 1 || curLeft >= maxScroll - 2;

      fadeLeft?.classList.toggle("is-visible", curLeft > 6);
      fadeRight?.classList.toggle("is-visible", maxScroll > 6 && curLeft < maxScroll - 6);

      if (cards.length) {
        const viewLeft = curLeft;
        const viewRight = curLeft + scroller.clientWidth;
        let firstCard = cards[0];
        let lastCard = cards[cards.length - 1];

        for (let i = 0; i < cards.length; i += 1) {
          const c = cards[i];
          if (c.offsetLeft + c.offsetWidth > viewLeft + 24) {
            firstCard = c;
            break;
          }
        }
        for (let i = cards.length - 1; i >= 0; i -= 1) {
          const c = cards[i];
          if (c.offsetLeft < viewRight - 24) {
            lastCard = c;
            break;
          }
        }

        const firstDay = firstCard.dataset.dateLabel || "";
        const firstTime = firstCard.dataset.timeLabel || "";
        const lastDay = lastCard.dataset.dateLabel || "";
        const lastTime = lastCard.dataset.timeLabel || "";

        if (rangeLabel) {
          rangeLabel.textContent =
            firstDay === lastDay
              ? `顯示時段：${firstDay} ${firstTime} – ${lastTime}`
              : `顯示時段：${firstDay} ${firstTime} – ${lastDay} ${lastTime}`;
        }

        const activeDay = maxScroll > 1 && curLeft >= maxScroll - 2 ? lastDay : firstDay;
        dayChips.forEach((chip) => {
          chip.classList.toggle("active", chip.dataset.hourlyDayLabel === activeDay);
        });
      }
    };

    const scheduleSync = () => {
      if (rafId) return;
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        syncUI({ skipRangeValue: isScrubbing });
      });
    };

    const stepScroll = (dir) => {
      const step = Math.max(210, Math.round(scroller.clientWidth * 0.72));
      scroller.scrollBy({ left: dir * step, behavior: "smooth" });
    };

    // 1. 客製化大型拉桿拖曳同步
    range.addEventListener(
      "pointerdown",
      () => {
        isScrubbing = true;
        scroller.style.scrollBehavior = "auto";
      },
      { signal }
    );

    const endScrub = () => {
      if (!isScrubbing) return;
      isScrubbing = false;
      scroller.style.scrollBehavior = "";
      syncUI();
    };
    window.addEventListener("pointerup", endScrub, { signal });
    window.addEventListener("pointercancel", endScrub, { signal });

    range.addEventListener(
      "input",
      () => {
        const maxScroll = getMaxScroll();
        const ratio = Number(range.value) / 1000;
        scroller.scrollLeft = ratio * maxScroll;
        syncUI({ skipRangeValue: true });
      },
      { signal }
    );

    range.addEventListener("change", endScrub, { signal });

    // 2. 卡片區域原生捲動同步（觸控滑動、觸控板、按鈕平滑捲動）
    scroller.addEventListener("scroll", scheduleSync, { passive: true, signal });

    // 3. 左右快速捲動按鈕（支援單點與長按連續滑動）
    const bindNavBtn = (btn, dir) => {
      if (!btn) return;
      let didHold = false;

      btn.addEventListener(
        "pointerdown",
        (e) => {
          if (e.pointerType === "mouse" && e.button !== 0) return;
          if (btn.disabled) return;
          didHold = false;
          stopHold();
          holdTimeout = setTimeout(() => {
            didHold = true;
            stepScroll(dir);
            holdInterval = setInterval(() => {
              if (btn.disabled) {
                stopHold();
                return;
              }
              stepScroll(dir);
            }, 180);
          }, 340);
        },
        { signal }
      );

      btn.addEventListener(
        "click",
        () => {
          if (didHold) {
            didHold = false;
            return;
          }
          stepScroll(dir);
        },
        { signal }
      );

      ["pointerup", "pointerleave", "pointercancel"].forEach((evtName) => {
        btn.addEventListener(evtName, stopHold, { signal });
      });
    };

    bindNavBtn(prevBtn, -1);
    bindNavBtn(nextBtn, 1);

    // 4. 快速跳轉日期膠囊（今日 / 明日 / 後天）
    dayChips.forEach((chip) => {
      chip.addEventListener(
        "click",
        () => {
          const idx = Number(chip.dataset.hourlyJumpIdx || 0);
          const targetCard = cards[idx];
          if (!targetCard) return;
          const targetLeft = Math.min(getMaxScroll(), Math.max(0, targetCard.offsetLeft));
          scroller.scrollTo({ left: targetLeft, behavior: "smooth" });
        },
        { signal }
      );
    });

    // 5. 滑鼠在卡片區按住拖曳左右滑動 (Grab to Pan)
    scroller.addEventListener(
      "mousedown",
      (e) => {
        if (e.button !== 0 || getMaxScroll() <= 1) return;
        isDragging = true;
        dragStartX = e.clientX;
        dragStartScrollLeft = scroller.scrollLeft;
        scroller.classList.add("is-dragging");
        e.preventDefault();
      },
      { signal }
    );

    window.addEventListener(
      "mousemove",
      (e) => {
        if (!isDragging) return;
        const dx = e.clientX - dragStartX;
        scroller.scrollLeft = dragStartScrollLeft - dx;
      },
      { signal }
    );

    window.addEventListener(
      "mouseup",
      () => {
        if (!isDragging) return;
        isDragging = false;
        scroller.classList.remove("is-dragging");
      },
      { signal }
    );

    // 6. 滑鼠滾輪垂直轉水平捲動（到邊界時自動釋放給頁面上下捲動）
    scroller.addEventListener(
      "wheel",
      (e) => {
        const maxScroll = getMaxScroll();
        if (maxScroll <= 1) return;
        if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;

        const delta = e.deltaMode === 1 ? e.deltaY * 32 : e.deltaY;
        const atStart = scroller.scrollLeft <= 0 && delta < 0;
        const atEnd = scroller.scrollLeft >= maxScroll - 1 && delta > 0;
        if (atStart || atEnd) return;

        e.preventDefault();
        scroller.scrollLeft += delta;
      },
      { passive: false, signal }
    );

    // 7. 鍵盤左右方向鍵操作
    scroller.addEventListener(
      "keydown",
      (e) => {
        if (e.key === "ArrowLeft") {
          e.preventDefault();
          stepScroll(-1);
        } else if (e.key === "ArrowRight") {
          e.preventDefault();
          stepScroll(1);
        }
      },
      { signal }
    );

    // 8. 監聽容器尺寸變化（解決從「總覽」切換至「天氣」時由 display:none 顯示後的即時同步）
    const restoreAndSync = () => {
      if (scroller.clientWidth === 0) return;
      if (!hasRestoredScroll) {
        hasRestoredScroll = true;
        if (savedHourlyScrollLeft > 0) {
          scroller.scrollLeft = Math.min(savedHourlyScrollLeft, getMaxScroll());
        }
      }
      syncUI();
    };

    const resizeObserver =
      typeof ResizeObserver !== "undefined" ? new ResizeObserver(restoreAndSync) : null;
    if (resizeObserver) {
      resizeObserver.observe(scroller);
    } else {
      window.addEventListener("resize", restoreAndSync, { signal });
    }
    restoreAndSync();

    hourlyCleanupFn = () => {
      abortController.abort();
      resizeObserver?.disconnect();
      stopHold();
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
    };
  },

  async applyLocationChange(county, town, lat, lng) {
    switchToHomeLocation();
    localStorage.setItem("pref_county", county);
    localStorage.setItem("pref_town", town);
    localStorage.setItem("pref_lat", String(lat));
    localStorage.setItem("pref_lng", String(lng));

    await fetch("/api/settings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ county, town, lat, lng, refresh_modules: true }),
    });

    if (currentContext && currentContext.onSettingsUpdated) {
      await currentContext.onSettingsUpdated();
    } else {
      await this.loadData(true);
    }
    showToast(`已切換地點至 ${county}${town}`);
  },
};
