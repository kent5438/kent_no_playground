/**
 * 模組 1：中央氣象署 (CWA) 天氣預報 UI 元件（Tailwind CSS + Lucide Icons）
 */
import { showToast, refreshIcons } from "../core/widgetRegistry.js";

let currentContainer = null;
let currentContext = null;
let activeView = "hourly"; // 'hourly' | 'weekly'
let weatherData = null;

export const WeatherWidget = {
  id: "weather",
  name: "中央氣象署 (CWA) 天氣預報",
  description: "逐時 (36hr) 與每週 (7天) 氣溫、降雨機率/雨量、風速/風向即時預報",
  slotSelector: "#widget-slot-top",

  async mount(container, context) {
    currentContainer = container;
    currentContext = context;
    await this.loadData(false);
  },

  async refresh() {
    await this.loadData(true);
  },

  async loadData(forceRefresh = false) {
    const savedCounty = localStorage.getItem("pref_county") || currentContext?.settings?.county || "新竹縣";
    const savedTown = localStorage.getItem("pref_town") || currentContext?.settings?.town || "竹東鎮";

    const url = `/api/modules/weather?county=${encodeURIComponent(savedCounty)}&town=${encodeURIComponent(savedTown)}&refresh=${forceRefresh}`;
    const res = await fetch(url);
    weatherData = await res.json();
    this.render();
  },

  render() {
    if (!currentContainer || !weatherData) return;
    const loc = weatherData.location;
    const cur = weatherData.current;
    const locationsMap = currentContext?.locations || { 新竹縣: [{ town: "竹東鎮", lat: 24.7376, lng: 121.0887 }] };
    const counties = Object.keys(locationsMap);
    const townsForCounty = locationsMap[loc.county] || [{ town: loc.town }];

    const countyOptionsHtml = counties
      .map((c) => `<option value="${c}" ${c === loc.county ? "selected" : ""}>${c}</option>`)
      .join("");

    const townOptionsHtml = townsForCounty
      .map((t) => `<option value="${t.town}" ${t.town === loc.town ? "selected" : ""}>${t.town}</option>`)
      .join("");

    const updatedTimeStr = weatherData.updated_at
      ? new Date(weatherData.updated_at).toLocaleTimeString("zh-TW", { hour: "2-digit", minute: "2-digit", hour12: false })
      : "";

    currentContainer.innerHTML = `
      <article class="ui-card">
        <div class="ui-card-header">
          <div class="flex items-center gap-3 min-w-0">
            <div class="w-9 h-9 rounded-xl bg-sky-50 dark:bg-sky-950/60 text-sky-600 dark:text-sky-400 border border-sky-200/70 dark:border-sky-900 flex items-center justify-center shrink-0">
              <i data-lucide="cloud-sun" class="w-4 h-4"></i>
            </div>
            <div class="min-w-0">
              <h2 class="text-sm sm:text-base font-bold tracking-tight truncate">中央氣象署天氣預報</h2>
              <p class="text-xs text-zinc-500 dark:text-zinc-400 truncate">${loc.full_name} • 即時與未來天氣</p>
            </div>
          </div>

          <div class="flex items-center gap-2 flex-wrap">
            <select id="weather-quick-county" class="ui-input !w-auto !h-8 !text-xs !px-2.5" aria-label="選擇縣市">
              ${countyOptionsHtml}
            </select>
            <select id="weather-quick-town" class="ui-input !w-auto !h-8 !text-xs !px-2.5" aria-label="選擇鄉鎮市區">
              ${townOptionsHtml}
            </select>
            <button type="button" class="ui-btn-secondary !h-8 !px-2.5" id="btn-weather-refresh" title="重新整理天氣">
              <i data-lucide="refresh-cw" class="w-3.5 h-3.5"></i>
              <span class="hidden sm:inline">更新</span>
            </button>
          </div>
        </div>

        <div class="ui-card-body">
          <div class="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
            <!-- 左側：當前天氣摘要 -->
            <div class="lg:col-span-4 rounded-2xl bg-gradient-to-br from-slate-900 via-sky-950 to-cyan-950 text-white p-5 flex flex-col justify-between gap-4 shadow-sm">
              <div>
                <div class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-white/10 border border-white/10 text-xs font-medium">
                  <i data-lucide="map-pin" class="w-3 h-3 text-sky-300"></i>
                  <span>${loc.county} ${loc.town}</span>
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
                <div class="rounded-xl bg-white/5 px-3 py-2">
                  <div class="text-sky-200/70 text-[11px]">今日溫度</div>
                  <div class="font-semibold mt-0.5 tabular-nums">${cur.min_temp}° ~ ${cur.max_temp}°C</div>
                </div>
                <div class="rounded-xl bg-white/5 px-3 py-2">
                  <div class="text-sky-200/70 text-[11px]">降雨機率 / 雨量</div>
                  <div class="font-semibold mt-0.5 tabular-nums">${cur.pop}% · ${cur.rainfall_mm} mm</div>
                </div>
                <div class="rounded-xl bg-white/5 px-3 py-2">
                  <div class="text-sky-200/70 text-[11px]">風向 / 風級</div>
                  <div class="font-semibold mt-0.5">${cur.wind_dir} (${cur.wind_scale})</div>
                </div>
                <div class="rounded-xl bg-white/5 px-3 py-2">
                  <div class="text-sky-200/70 text-[11px]">平均風速</div>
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
                <span class="text-[11px] text-zinc-400 dark:text-zinc-500">氣溫 · 降雨機率 · 風速風向</span>
              </div>

              <div class="flex-1">
                ${activeView === "hourly" ? this.renderHourlyHtml(weatherData.hourly) : this.renderWeeklyHtml(weatherData.weekly)}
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
    const itemsHtml = hourlyList
      .map(
        (h) => `
        <div class="w-[100px] shrink-0 rounded-xl border border-zinc-200/80 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-950/60 hover:border-sky-400/70 dark:hover:border-sky-700 p-3 text-center transition-colors">
          <div class="text-[10px] text-zinc-400 dark:text-zinc-500">${h.date_label}</div>
          <div class="text-xs font-semibold text-zinc-700 dark:text-zinc-300 mt-0.5 tabular-nums">${h.time}</div>
          <div class="text-2xl my-1.5 leading-none" title="${h.condition}">${h.icon}</div>
          <div class="text-base font-bold text-zinc-900 dark:text-zinc-50 tabular-nums">${h.temp}°</div>
          <div class="mt-1 inline-flex items-center gap-0.5 text-[11px] font-medium text-sky-600 dark:text-sky-400 tabular-nums" title="預估雨量 ${h.rainfall_mm} mm">
            ${h.pop}%
          </div>
          <div class="text-[10px] text-zinc-400 dark:text-zinc-500 mt-0.5 truncate" title="${h.wind_dir} ${h.wind_speed_ms}m/s">${h.wind_dir} ${h.wind_speed_ms}m/s</div>
        </div>
      `
      )
      .join("");
    return `<div class="hourly-scroll flex gap-2.5 overflow-x-auto pb-2">${itemsHtml}</div>`;
  },

  renderWeeklyHtml(weeklyList = []) {
    const cardsHtml = weeklyList
      .map(
        (d) => `
        <div class="rounded-xl border border-zinc-200/80 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-950/60 p-3 text-center flex flex-col justify-between gap-1">
          <div>
            <div class="text-xs font-bold text-zinc-800 dark:text-zinc-200">${d.day_name}</div>
            <div class="text-[11px] text-zinc-400 tabular-nums">${d.date}</div>
          </div>
          <div class="text-2xl my-1 leading-none" title="${d.condition}">${d.icon}</div>
          <div class="text-[11px] text-zinc-500 dark:text-zinc-400 truncate">${d.condition}</div>
          <div class="text-xs font-bold tabular-nums">
            <span class="text-zinc-900 dark:text-zinc-100">${d.max_temp}°</span>
            <span class="text-zinc-400 font-normal">/ ${d.min_temp}°</span>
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

    const refreshBtn = currentContainer.querySelector("#btn-weather-refresh");
    if (refreshBtn) {
      refreshBtn.addEventListener("click", async () => {
        refreshBtn.disabled = true;
        refreshBtn.innerHTML = `<i data-lucide="loader-2" class="w-3.5 h-3.5 animate-spin"></i><span>更新中</span>`;
        refreshIcons();
        await this.loadData(true);
        showToast(`已更新 ${weatherData.location.full_name} 最新氣象預報`);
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
  },

  async applyLocationChange(county, town, lat, lng) {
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
