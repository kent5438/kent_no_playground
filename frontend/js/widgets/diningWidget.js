/**
 * 模組 2：住家周邊外食三選一（Google Maps 串接）UI 元件（Tailwind CSS + Lucide Icons）
 */
import { showToast, refreshIcons } from "../core/widgetRegistry.js";

let currentContainer = null;
let diningData = null;
let selectedPeriod = null; // 'breakfast' | 'lunch' | 'dinner'
let bootstrapPollTimer = null;
let bootstrapPollAttempts = 0;

export const DiningWidget = {
  id: "dining",
  name: "住家周邊外食三選一",
  description: "每日 06:00 / 10:00 / 16:00 自動挑選住家周邊 4.0★ 以上營業中餐廳 3 間",
  slotSelector: "#widget-slot-left",

  async mount(container) {
    currentContainer = container;
    await this.loadData();
  },

  async refresh() {
    await this.loadData();
  },

  async loadData() {
    if (bootstrapPollTimer) {
      clearTimeout(bootstrapPollTimer);
      bootstrapPollTimer = null;
    }
    const res = await fetch("/api/modules/dining");
    diningData = await res.json();
    if (!selectedPeriod) {
      selectedPeriod = diningData.active_period || "lunch";
    }
    this.render();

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
    const res = await fetch("/api/modules/dining/refresh", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ period }),
    });
    diningData = await res.json();
    this.render();
    const periodObj = diningData.periods[period];
    showToast(`已為「${periodObj.label}」重新挑選 3 間周邊餐廳`);
  },

  render() {
    if (!currentContainer || !diningData) return;
    const loc = diningData.location;
    const periodObj = diningData.periods[selectedPeriod] || diningData.periods.lunch;
    const places = periodObj.places || [];
    const updatedStr = periodObj.updated_at
      ? new Date(periodObj.updated_at).toLocaleTimeString("zh-TW", { hour: "2-digit", minute: "2-digit", hour12: false })
      : "";

    currentContainer.innerHTML = `
      <article class="ui-card">
        <div class="ui-card-header">
          <div class="flex items-center gap-3 min-w-0">
            <div class="w-9 h-9 rounded-xl bg-amber-50 dark:bg-amber-950/60 text-amber-600 dark:text-amber-400 border border-amber-200/70 dark:border-amber-900 flex items-center justify-center shrink-0">
              <i data-lucide="utensils" class="w-4 h-4"></i>
            </div>
            <div class="min-w-0">
              <h2 class="text-sm sm:text-base font-bold tracking-tight truncate">今日三餐外食三選一</h2>
              <p class="text-xs text-zinc-500 dark:text-zinc-400 truncate">${loc.county}${loc.town} • 半徑 ${(loc.radius / 1000).toFixed(1)} km 內</p>
            </div>
          </div>

          <button type="button" class="ui-btn-secondary !h-8 !px-3" id="btn-dining-reroll" title="重新抽選本餐期 3 間餐廳">
            <i data-lucide="dices" class="w-3.5 h-3.5"></i>
            <span>換一組</span>
          </button>
        </div>

        <div class="ui-card-body space-y-4">
          <!-- 三餐時段切換 -->
          <div class="seg-tabs !grid grid-cols-3 w-full">
            <button type="button" class="seg-tab ${selectedPeriod === "breakfast" ? "active" : ""}" data-dining-period="breakfast">
              <i data-lucide="sunrise" class="w-3.5 h-3.5"></i>
              <span>早餐</span>
            </button>
            <button type="button" class="seg-tab ${selectedPeriod === "lunch" ? "active" : ""}" data-dining-period="lunch">
              <i data-lucide="sun" class="w-3.5 h-3.5"></i>
              <span>午餐</span>
            </button>
            <button type="button" class="seg-tab ${selectedPeriod === "dinner" ? "active" : ""}" data-dining-period="dinner">
              <i data-lucide="moon" class="w-3.5 h-3.5"></i>
              <span>晚餐</span>
            </button>
          </div>

          <div class="flex items-center justify-between text-xs text-zinc-500 dark:text-zinc-400 px-1">
            <span>排程每日 ${periodObj.scheduled_time} 更新</span>
            <span class="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400 font-medium">
              <i data-lucide="shield-check" class="w-3.5 h-3.5"></i>
              半徑 ${loc.radius}m 內
            </span>
          </div>

          <!-- 餐廳清單 -->
          <div class="space-y-3">
            ${
              places.length === 0
                ? `
                <div class="rounded-xl border border-dashed border-zinc-300 dark:border-zinc-700 p-6 text-center space-y-1.5">
                  <i data-lucide="map-pin-off" class="w-6 h-6 mx-auto text-zinc-400"></i>
                  <div class="text-sm font-semibold">半徑 ${loc.radius}m 內找不到符合餐廳</div>
                  <p class="text-xs text-zinc-500">請於右上角「地點設定」調大外食搜尋半徑。</p>
                </div>
              `
                : places
                    .map(
                      (place, idx) => `
                  <div class="group rounded-xl border border-zinc-200/80 dark:border-zinc-800 bg-zinc-50/50 dark:bg-zinc-950/50 hover:border-zinc-300 dark:hover:border-zinc-700 hover:bg-white dark:hover:bg-zinc-900 p-4 transition-all space-y-2.5">
                    <div class="flex items-start justify-between gap-3">
                      <div class="flex items-start gap-2.5 min-w-0">
                        <span class="w-6 h-6 rounded-lg bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 text-xs font-bold flex items-center justify-center shrink-0 mt-0.5">${idx + 1}</span>
                        <div class="min-w-0">
                          <h3 class="text-sm font-bold text-zinc-900 dark:text-zinc-100 truncate">${place.name}</h3>
                          <p class="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">${place.category || "在地餐廳"}</p>
                        </div>
                      </div>
                      ${
                        place.rating != null
                          ? `<span class="shrink-0 inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-amber-100/90 dark:bg-amber-950/80 text-amber-800 dark:text-amber-300 text-xs font-bold tabular-nums">
                              <i data-lucide="star" class="w-3 h-3 fill-current"></i>
                              ${Number(place.rating).toFixed(1)}
                            </span>`
                          : `<span class="shrink-0 text-[11px] font-medium px-2 py-0.5 rounded-lg bg-zinc-200/70 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300">真實店家</span>`
                      }
                    </div>

                    <div class="flex items-center flex-wrap gap-x-3 gap-y-1 text-xs text-zinc-500 dark:text-zinc-400">
                      <span class="inline-flex items-center gap-1 ${place.is_open === false ? "text-zinc-500 dark:text-zinc-400" : "text-emerald-600 dark:text-emerald-400"} font-medium">
                        <span class="w-1.5 h-1.5 rounded-full ${place.is_open === false ? "bg-zinc-400" : "bg-emerald-500"}"></span>
                        ${place.open_status_text || "營業中"}
                      </span>
                      <span class="inline-flex items-center gap-1">
                        <i data-lucide="navigation" class="w-3 h-3"></i>
                        ${place.distance_text}
                      </span>
                      <span class="inline-flex items-center gap-1">
                        <i data-lucide="clock" class="w-3 h-3"></i>
                        ${place.open_hours}
                      </span>
                    </div>

                    <div class="pt-2.5 border-t border-zinc-200/70 dark:border-zinc-800/80 flex items-center justify-between gap-2 flex-wrap">
                      <span class="text-[11px] text-zinc-500 dark:text-zinc-400 truncate max-w-[200px]" title="${place.address}">${place.address}</span>
                      <div class="flex items-center gap-1.5">
                        ${
                          place.maps_search_url
                            ? `<a href="${place.maps_search_url}" target="_blank" rel="noopener noreferrer" class="ui-btn-secondary !h-7 !px-2.5 !text-[11px]">
                                <i data-lucide="search" class="w-3 h-3"></i>
                                <span>評價</span>
                              </a>`
                            : ""
                        }
                        <a href="${place.maps_url}" target="_blank" rel="noopener noreferrer" class="ui-btn-primary !h-7 !px-2.5 !text-[11px]">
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
