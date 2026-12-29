/**
 * 模組 4：全方位智慧採買清單模組（Tailwind CSS + Lucide Icons）
 * - 採買地點不得預設為「全聯」（表單預設空白，允許留空或自由輸入/快選）
 * - 支援完整 Google Maps 功能：
 *   1. 新增品項時可填入 Google Maps 分享連結或地址/地標（並附「搜地圖」快捷鍵）
 *   2. 每個待買品項支援直接開啟 Google Maps 導航，並可隨時行內新增/修改 Google Maps 連結
 *   3. 常用記憶地點亦支援綁定 Google Maps 連結，點擊快選自動帶入
 *   4. 依地點分組檢視與採買歷史紀錄皆保留並顯示 Google Maps 導航按鈕
 */
import { showToast, refreshIcons } from "../core/widgetRegistry.js";

let currentContainer = null;
let shoppingData = null;
let activeView = "urgency"; // 'urgency' | 'location' | 'history'
let selectedCategoryFilter = "ALL";
let selectedLocationFilter = "ALL";
let pendingSearchQuery = "";
let historySearchQuery = "";
let showLocationManager = false;
let showRecipeImporter = false;
let cachedTodayRecipes = [];
let cachedFavoriteRecipes = [];
let editingMapsItemId = null;

// 前端即時預覽用分類規則（與後端規則庫同步）
const CLIENT_CATEGORY_RULES = [
  {
    category: "🔌 3C家電",
    keywords: [
      "充電線", "type-c", "typec", "lightning", "usb", "hdmi", "網路線", "轉接頭", "充電頭", "快充",
      "行動電源", "充電器", "耳機", "airpods", "藍牙", "喇叭", "滑鼠", "鍵盤", "螢幕", "筆電", "電腦",
      "平板", "ipad", "iphone", "手機", "保護貼", "手機殼", "支架", "記憶卡", "隨身碟", "硬碟", "ssd",
      "路由器", "wifi", "延長線", "插座", "電池", "吹風機", "電風扇", "吸塵器", "除濕機", "空氣清淨機",
      "濾網", "電鍋", "氣炸鍋", "微波爐", "烤箱", "快煮壺", "電動牙刷", "檯燈", "燈泡", "3c"
    ],
  },
  {
    category: "🧻 日用清潔",
    keywords: [
      "衛生紙", "面紙", "抽取式", "廚房紙巾", "擦手紙", "濕紙巾", "化妝棉", "洗衣精", "洗衣球",
      "洗衣粉", "柔軟精", "漂白水", "去漬", "洗碗精", "洗手乳", "沐浴乳", "洗髮精", "潤髮乳",
      "洗面乳", "肥皂", "牙膏", "牙刷", "牙線", "漱口水", "垃圾袋", "菜瓜布", "海綿", "抹布",
      "拖把", "掃把", "除塵紙", "除濕盒", "除濕袋", "克潮靈", "芳香劑", "消臭", "防蚊", "殺蟲劑",
      "蟑螂藥", "清潔劑", "浴廁清潔", "魔術靈", "小蘇打", "檸檬酸", "酒精", "衛生棉", "護墊", "尿布"
    ],
  },
  {
    category: "💊 藥妝保健",
    keywords: [
      "維他命", "維生素", "b群", "魚油", "益生菌", "葉黃素", "鈣片", "膠原蛋白", "酵素", "雞精",
      "感冒藥", "普拿疼", "止痛藥", "腸胃藥", "胃散", "眼藥水", "人工淚液", "生理食鹽水", "優碘",
      "ok繃", "紗布", "棉花棒", "口罩", "酸痛貼布", "藥膏", "小護士", "護手霜", "乳液", "化妝水",
      "精華液", "眼霜", "面霜", "面膜", "防曬", "護唇膏", "卸妝", "痘痘貼", "隱形眼鏡", "保養液", "藥妝"
    ],
  },
  {
    category: "🏠 居家百貨",
    keywords: [
      "收納", "整理箱", "衣架", "曬衣", "洗衣袋", "掛勾", "置物架", "層架", "保鮮盒", "便當盒",
      "密封袋", "保鮮膜", "鋁箔紙", "烘焙紙", "夾鏈袋", "水壺", "保溫杯", "保溫瓶", "馬克杯",
      "碗", "餐盤", "盤子", "筷子", "湯匙", "叉子", "餐具", "平底鍋", "炒鍋", "湯鍋", "砧板",
      "菜刀", "剪刀", "鍋鏟", "枕頭", "床包", "被套", "棉被", "毛巾", "浴巾", "地墊", "拖鞋",
      "雨傘", "雨衣", "椅子", "坐墊", "窗簾", "五金", "螺絲", "起子", "膠帶", "雙面膠", "三秒膠",
      "瓦斯罐", "筆記本", "原子筆", "便利貼", "資料夾", "貓砂", "飼料", "鍋墊"
    ],
  },
  {
    category: "🍿 零食飲料",
    keywords: [
      "洋芋片", "餅乾", "仙貝", "米果", "爆米花", "巧克力", "糖果", "軟糖", "口香糖", "堅果",
      "杏仁", "腰果", "核桃", "開心果", "花生", "海苔", "肉乾", "魷魚絲", "泡麵", "科學麵",
      "乾拌麵", "布丁", "果凍", "冰淇淋", "雪糕", "蛋糕", "蛋捲", "鳳梨酥", "甜點", "零食",
      "可樂", "雪碧", "汽水", "沙士", "氣泡水", "礦泉水", "綠茶", "紅茶", "烏龍茶", "麥茶",
      "奶茶", "茶包", "咖啡", "濾掛", "拿鐵", "果汁", "運動飲料", "舒跑", "啤酒", "紅酒",
      "梅酒", "燕麥奶", "可可", "麥片"
    ],
  },
  {
    category: "🥬 生鮮食材",
    keywords: [
      "豬", "松阪", "梅花", "五花", "里肌", "絞肉", "排骨", "鹹豬肉", "大腸", "培根", "香腸", "貢丸",
      "牛", "牛肉", "牛排", "骰子牛", "雞", "雞腿", "雞胸", "雞柳", "雞翅", "雞蛋", "鹹蛋", "皮蛋", "蛋",
      "魚", "鱸魚", "鮭魚", "鯛魚", "鯖魚", "鱈魚", "蝦", "蝦仁", "透抽", "中卷", "魷魚", "蛤蜊", "海鮮",
      "豆腐", "豆干", "豆皮", "豆漿", "蔥", "青蔥", "蒜", "蒜頭", "蒜苗", "薑", "辣椒", "九層塔", "香菜",
      "芹菜", "洋蔥", "高麗菜", "空心菜", "地瓜葉", "青江菜", "菠菜", "白菜", "娃娃菜", "水蓮", "花椰菜",
      "苦瓜", "絲瓜", "黃瓜", "櫛瓜", "茄子", "南瓜", "番茄", "蘿蔔", "馬鈴薯", "地瓜", "玉米", "四季豆",
      "甜椒", "青椒", "酸菜", "泡菜", "竹筍", "木耳", "菇", "杏鮑菇", "香菇", "金針菇", "鴻喜菇",
      "水果", "蘋果", "香蕉", "芭樂", "奇異果", "木瓜", "西瓜", "鳳梨", "葡萄", "草莓", "柳丁", "檸檬",
      "鮮奶", "牛奶", "優格", "起司", "奶油", "米", "白米", "麵條", "烏龍麵", "冬粉", "吐司", "麵包",
      "水餃", "醬油", "蠔油", "米酒", "味醂", "魚露", "醋", "砂糖", "冰糖", "鹽", "胡椒", "太白粉",
      "香油", "麻油", "橄欖油", "食用油", "豆瓣醬", "甜麵醬", "沙茶醬", "番茄醬", "破布子", "豆腐乳", "芝麻", "高湯"
    ],
  },
];

function predictCategoryClient(itemName) {
  if (!itemName || !itemName.trim()) return "📦 其他";
  const lower = itemName.trim().toLowerCase();
  let bestCat = "📦 其他";
  let bestLen = 0;
  for (const rule of CLIENT_CATEGORY_RULES) {
    for (const kw of rule.keywords) {
      const kwLower = kw.toLowerCase();
      if (lower.includes(kwLower) && kwLower.length > bestLen) {
        bestCat = rule.category;
        bestLen = kwLower.length;
      }
    }
  }
  return bestCat;
}

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export const ShoppingWidget = {
  id: "shopping",
  name: "全方位智慧採買清單",
  description: "通用生活品項自動分類、Google Maps 地點導航、網購快速搜尋連結、急迫性與地點雙檢視、歷史紀錄",
  slotSelector: "#widget-slot-extensions",

  async mount(container) {
    currentContainer = container;
    container.classList.remove("hidden");
    await this.loadData();
  },

  async refresh() {
    await this.loadData();
  },

  async loadData() {
    const qParam = encodeURIComponent(historySearchQuery || "");
    const res = await fetch(`/api/modules/shopping?q=${qParam}`);
    shoppingData = await res.json();
    this.render();
  },

  async loadTodayRecipesForQuickImport() {
    try {
      const res = await fetch("/api/modules/recipes");
      const data = await res.json();
      cachedTodayRecipes = data?.latest?.recipes || [];
      cachedFavoriteRecipes = (data?.favorites || []).map((f) => ({
        ...(f.recipe || {}),
        _sourceLabel: f.source_label || "我的最愛",
      }));
    } catch {
      cachedTodayRecipes = [];
      cachedFavoriteRecipes = [];
    }
  },

  render() {
    if (!currentContainer || !shoppingData) return;
    window.dispatchEvent(
      new CustomEvent("dashboard:widget-data", {
        detail: { id: "shopping", data: shoppingData },
      })
    );
    const stats = shoppingData.stats || {};
    const locations = shoppingData.locations || [];
    const categories = shoppingData.categories || [];

    const datalistOptions = locations
      .map(
        (l) =>
          `<option value="${escapeHtml(l.name)}">${l.is_online ? "網購平台" : "實體地點"}${l.google_maps_url ? " · 含 Google Maps" : ""}</option>`
      )
      .join("");

    const pinnedChipsHtml = locations
      .slice(0, 9)
      .map(
        (l) => `
        <button
          type="button"
          class="inline-flex items-center gap-1 px-2.5 py-1 rounded-full border text-xs font-medium transition-colors cursor-pointer ${
            l.is_online
              ? "border-orange-200 dark:border-orange-900 bg-orange-50/70 dark:bg-orange-950/40 text-orange-700 dark:text-orange-300 hover:bg-orange-100"
              : "border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-zinc-700 dark:text-zinc-300 hover:border-zinc-400"
          }"
          data-quick-loc="${escapeHtml(l.name)}"
          data-quick-loc-maps="${escapeHtml(l.google_maps_url || "")}"
          title="點擊填入「${escapeHtml(l.name)}」${l.google_maps_url ? "（同時帶入已儲存的 Google Maps）" : ""}"
        >
          <i data-lucide="${l.is_online ? "globe" : l.google_maps_url ? "map-pin" : "store"}" class="w-3 h-3 ${l.google_maps_url ? "text-emerald-600 dark:text-emerald-400" : ""}"></i>
          <span>${escapeHtml(l.name)}</span>
        </button>
      `
      )
      .join("");

    const categoryOptionsHtml = [
      `<option value="auto">自動判斷分類</option>`,
      ...categories.map((c) => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`),
    ].join("");

    currentContainer.innerHTML = `
      <article class="ui-card">
        <div class="ui-card-header">
          <div class="flex items-center gap-3 min-w-0">
            <div class="w-9 h-9 rounded-xl bg-emerald-50 dark:bg-emerald-950/60 text-emerald-600 dark:text-emerald-400 border border-emerald-200/70 dark:border-emerald-900 flex items-center justify-center shrink-0">
              <i data-lucide="shopping-bag" class="w-4 h-4"></i>
            </div>
            <div class="min-w-0">
              <div class="flex items-center gap-2 flex-wrap">
                <h2 class="text-sm sm:text-base font-bold tracking-tight">全方位智慧採買清單</h2>
                <span class="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-rose-100 dark:bg-rose-950 text-rose-700 dark:text-rose-300 tabular-nums">緊急 ${stats.urgent_count || 0}</span>
                <span class="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-zinc-100 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-300 tabular-nums">待買 ${stats.pending_total || 0}</span>
              </div>
              <p class="text-xs text-zinc-500 dark:text-zinc-400 truncate mt-0.5">不限品類自動分類 • 支援 Google Maps 連結/地址與網購搜尋</p>
            </div>
          </div>

          <div class="flex items-center gap-2 flex-wrap">
            <button type="button" class="ui-btn-secondary !h-8" id="btn-toggle-recipe-importer">
              <i data-lucide="chef-hat" class="w-3.5 h-3.5"></i>
              <span>匯入食譜食材</span>
            </button>
            <button type="button" class="ui-btn-secondary !h-8" id="btn-toggle-location-manager">
              <i data-lucide="map-pinned" class="w-3.5 h-3.5"></i>
              <span>常用地點 (${locations.length})</span>
            </button>
          </div>
        </div>

        <div class="ui-card-body space-y-5">
          ${showRecipeImporter ? this.renderRecipeImporterPanel() : ""}
          ${showLocationManager ? this.renderLocationManagerPanel(locations) : ""}

          <!-- 現代化雙列採買新增表單（採買地點不預設為全聯，新增 Google Maps 欄位） -->
          <form id="shopping-add-form" class="rounded-2xl border border-zinc-200/80 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-950/60 p-4 space-y-3.5">
            <!-- Row 1: 品項 / 規格 / 分類 / 急迫性 -->
            <div class="grid grid-cols-1 sm:grid-cols-12 gap-3">
              <div class="sm:col-span-5">
                <label for="shopping-input-name" class="form-label flex items-center justify-between gap-2">
                  <span>品項名稱</span>
                  <span id="shopping-auto-cat-preview" class="text-[11px] font-medium text-sky-600 dark:text-sky-400">自動預判分類</span>
                </label>
                <input
                  type="text"
                  id="shopping-input-name"
                  class="ui-input"
                  placeholder="例如：松阪豬肉、抽取式衛生紙、Type-C 充電線..."
                  required
                />
              </div>

              <div class="sm:col-span-3">
                <label for="shopping-input-note" class="form-label">數量 / 規格（選填）</label>
                <input
                  type="text"
                  id="shopping-input-note"
                  class="ui-input"
                  placeholder="例如：2 盒、220 克..."
                />
              </div>

              <div class="sm:col-span-2">
                <label for="shopping-input-category" class="form-label">商品類型</label>
                <select id="shopping-input-category" class="ui-input">
                  ${categoryOptionsHtml}
                </select>
              </div>

              <div class="sm:col-span-2">
                <label for="shopping-input-urgency" class="form-label">急迫性</label>
                <select id="shopping-input-urgency" class="ui-input">
                  <option value="urgent">🔴 緊急（今日必買）</option>
                  <option value="normal" selected>🟡 一般（近期）</option>
                  <option value="low">🟢 不急（順路）</option>
                </select>
              </div>
            </div>

            <!-- Row 2: 採買地點（空白不預設） + Google Maps 連結/地址 + 新增按鈕 -->
            <div class="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end">
              <div class="sm:col-span-4">
                <label for="shopping-input-location" class="form-label">採買地點（選填，自由輸入）</label>
                <input
                  type="text"
                  id="shopping-input-location"
                  class="ui-input"
                  list="shopping-locations-datalist"
                  value=""
                  placeholder="輸入賣場、市場或網購平台（不預設）"
                  autocomplete="off"
                />
                <datalist id="shopping-locations-datalist">
                  ${datalistOptions}
                </datalist>
              </div>

              <div class="sm:col-span-6">
                <label for="shopping-input-maps" class="form-label flex items-center justify-between gap-2">
                  <span class="inline-flex items-center gap-1">
                    <i data-lucide="map-pin" class="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400"></i>
                    Google Maps 連結或地址（選填）
                  </span>
                  <span class="text-[11px] font-normal text-zinc-400">支援貼上分享連結或輸入店名/地址</span>
                </label>
                <div class="flex gap-1.5">
                  <input
                    type="text"
                    id="shopping-input-maps"
                    class="ui-input flex-1"
                    placeholder="貼上 https://maps.app.goo.gl/... 或輸入店家地址"
                    autocomplete="off"
                  />
                  <button
                    type="button"
                    id="btn-open-gmaps-picker"
                    class="ui-btn-secondary !h-[38px] !px-3 shrink-0"
                    title="開啟 Google Maps 搜尋目前輸入的地點，方便複製精準連結"
                  >
                    <i data-lucide="external-link" class="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400"></i>
                    <span class="hidden md:inline">搜地圖</span>
                  </button>
                </div>
              </div>

              <div class="sm:col-span-2">
                <button type="submit" class="ui-btn-primary w-full">
                  <i data-lucide="plus" class="w-4 h-4"></i>
                  <span>新增待買</span>
                </button>
              </div>
            </div>

            <!-- 記憶地點快選列 -->
            <div class="pt-2.5 border-t border-zinc-200/70 dark:border-zinc-800/80 flex items-center gap-1.5 flex-wrap">
              <span class="text-[11px] text-zinc-400 mr-1">快選地點：</span>
              ${pinnedChipsHtml}
            </div>
          </form>

          <!-- 檢視切換 + 過濾膠囊列 -->
          <div class="flex items-center justify-between gap-3 flex-wrap">
            <div class="seg-tabs">
              <button type="button" class="seg-tab ${activeView === "urgency" ? "active" : ""}" data-shopping-view="urgency">
                <i data-lucide="flame" class="w-3.5 h-3.5"></i>
                <span>依急迫性 (${stats.pending_total || 0})</span>
              </button>
              <button type="button" class="seg-tab ${activeView === "location" ? "active" : ""}" data-shopping-view="location">
                <i data-lucide="store" class="w-3.5 h-3.5"></i>
                <span>依地點分組 (${stats.active_locations_count || 0})</span>
              </button>
              <button type="button" class="seg-tab ${activeView === "history" ? "active" : ""}" data-shopping-view="history">
                <i data-lucide="receipt" class="w-3.5 h-3.5"></i>
                <span>購買歷史 (${stats.history_total_count || 0})</span>
              </button>
            </div>

            ${
              activeView === "urgency"
                ? this.renderCategoryFilterBar(categories, shoppingData.items || [])
                : activeView === "location"
                ? this.renderLocationFilterBar(shoppingData.grouped_by_location || [])
                : `<div class="text-xs font-semibold text-zinc-600 dark:text-zinc-300 bg-zinc-100 dark:bg-zinc-900 border border-zinc-200/80 dark:border-zinc-800 px-3 py-1.5 rounded-xl tabular-nums">
                     歷史累計 NT$ ${(stats.history_total_spent || 0).toLocaleString()}
                   </div>`
            }
          </div>

          <!-- 統一醒目搜尋區（待買清單與購買歷史共用同一視覺位置，清楚直覺好找） -->
          ${this.renderShoppingSearchDock(shoppingData)}

          <!-- 主內容區 -->
          <div id="shopping-main-list-wrap">
            ${
              activeView === "urgency"
                ? this.renderUrgencyView(shoppingData.items || [], categories)
                : activeView === "location"
                ? this.renderLocationGroupedView(shoppingData.grouped_by_location || [], categories)
                : this.renderHistoryView(shoppingData.history || [])
            }
          </div>
        </div>

        <div class="ui-card-footer">
          <span>勾選已購買將自動歸檔至歷史紀錄 • 支援 Google Maps 連結與網購搜尋</span>
          <span>預設依急迫性高低排序</span>
        </div>
      </article>
    `;

    this.bindEvents();
    refreshIcons();
  },

  renderRecipeImporterPanel() {
    const renderRecipeRow = (r, badgeText = "") => `
      <div class="rounded-xl border border-zinc-200/80 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-3 flex items-center justify-between gap-3">
        <div class="min-w-0">
          <div class="flex items-center gap-1.5">
            ${badgeText ? `<span class="px-1.5 py-0.2 rounded text-[10px] font-bold bg-orange-100 dark:bg-orange-950 text-orange-700 dark:text-orange-300 shrink-0">${escapeHtml(badgeText)}</span>` : ""}
            <div class="text-xs font-bold truncate">${escapeHtml(r.title)}</div>
          </div>
          <div class="text-[11px] text-zinc-500 truncate mt-0.5">
            ${escapeHtml((r.ingredients || []).map((i) => i.name.replace(/[\(（].*[\)）]/g, "")).join("、"))}
          </div>
        </div>
        <div class="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            class="ui-btn-primary !h-7 !px-2.5 !text-[11px]"
            data-import-recipe='${encodeURIComponent(JSON.stringify(r))}'
            data-include-seasonings="false"
          >
            匯入 (${(r.ingredients || []).length})
          </button>
          <button
            type="button"
            class="ui-btn-secondary !h-7 !px-2 !text-[11px]"
            data-import-recipe='${encodeURIComponent(JSON.stringify(r))}'
            data-include-seasonings="true"
          >
            +調味
          </button>
        </div>
      </div>
    `;

    const favSectionHtml = cachedFavoriteRecipes.length
      ? `
        <div class="space-y-2">
          <div class="text-[11px] font-bold text-rose-600 dark:text-rose-400 flex items-center gap-1">
            <i data-lucide="heart" class="w-3 h-3 fill-current"></i>
            <span>我的最愛與自訂食譜 (${cachedFavoriteRecipes.length})</span>
          </div>
          <div class="grid grid-cols-1 md:grid-cols-2 gap-2.5">
            ${cachedFavoriteRecipes
              .map((r) => renderRecipeRow(r, r.is_custom || String(r._sourceLabel || "").includes("自訂") ? "自訂" : "最愛"))
              .join("")}
          </div>
        </div>
      `
      : "";

    const recipesHtml = cachedTodayRecipes.length
      ? cachedTodayRecipes.map((r) => renderRecipeRow(r)).join("")
      : `<p class="text-xs text-zinc-500">正在載入今日自煮食譜...</p>`;

    return `
      <div class="rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-950/60 p-4 space-y-3.5">
        <div class="flex items-center justify-between gap-3 flex-wrap">
          <div class="text-xs font-bold flex items-center gap-1.5">
            <i data-lucide="chef-hat" class="w-4 h-4 text-orange-500"></i>
            <span>從自訂／收藏與今日推薦食譜一鍵匯入食材</span>
          </div>
          <div class="flex items-center gap-2 flex-wrap">
            <input type="text" id="recipe-import-target-loc" class="ui-input !w-36 !h-8 !text-xs" list="shopping-locations-datalist" value="" placeholder="採買地點（選填）" />
            <input type="text" id="recipe-import-target-maps" class="ui-input !w-44 !h-8 !text-xs" value="" placeholder="Google Maps（選填）" />
            <button type="button" class="icon-btn !w-7 !h-7" id="btn-close-recipe-importer">
              <i data-lucide="x" class="w-3.5 h-3.5"></i>
            </button>
          </div>
        </div>
        ${favSectionHtml}
        <div class="space-y-2">
          <div class="text-[11px] font-bold text-zinc-500 dark:text-zinc-400">今日推薦食譜</div>
          <div class="grid grid-cols-1 md:grid-cols-2 gap-2.5">
            ${recipesHtml}
          </div>
        </div>
      </div>
    `;
  },

  matchesPendingSearch(item) {
    const q = String(pendingSearchQuery || "").trim().toLowerCase();
    if (!q) return true;
    const hay = [
      item.name,
      item.quantity_note,
      item.category,
      item.location,
      item.location_display,
      item.source_recipe,
    ]
      .join(" ")
      .toLowerCase();
    return hay.includes(q);
  },

  renderShoppingSearchDock(data) {
    const isHist = activeView === "history";
    const currentVal = isHist ? historySearchQuery : pendingSearchQuery;
    const totalCount = isHist ? (data.history || []).length : (data.items || []).length;
    const filteredCount = isHist
      ? totalCount
      : (data.items || []).filter((it) => this.matchesPendingSearch(it)).length;

    const countText = isHist
      ? `顯示 ${totalCount} 筆歷史紀錄`
      : currentVal.trim()
      ? `找到 ${filteredCount} / ${totalCount} 項待買`
      : `共 ${totalCount} 項待買`;

    return `
      <div class="ui-search-dock space-y-2.5" data-search-theme="sky">
        <div class="flex items-center justify-between gap-2 flex-wrap">
          <div class="flex items-center gap-2 flex-wrap">
            <span class="ui-search-dock-pill">
              <i data-lucide="search" class="w-3.5 h-3.5"></i>
              <span>${isHist ? "搜尋購買歷史紀錄" : "快速搜尋待買品項"}</span>
            </span>
            <span class="text-xs text-zinc-500 dark:text-zinc-400">${
              isHist ? "依品名、分類或賣場地點即時篩選" : "依品名、規格、地點或來源食譜即時篩選"
            }</span>
          </div>
          <div class="flex items-center gap-2">
            <span id="shopping-search-count" class="text-xs font-bold text-sky-700 dark:text-sky-300 tabular-nums">${escapeHtml(countText)}</span>
            <kbd class="ui-search-kbd" title="按 / 快速聚焦搜尋欄">/</kbd>
          </div>
        </div>

        <div class="ui-search-shell">
          <span class="ui-search-icon-badge">
            <i data-lucide="search" class="w-4 h-4"></i>
          </span>
          <input
            type="search"
            id="${isHist ? "shopping-history-search" : "shopping-pending-search"}"
            data-module-search-input
            class="ui-search-input"
            value="${escapeHtml(currentVal)}"
            placeholder="${
              isHist
                ? "搜尋歷史品項、分類或地點，例如：鮮奶、好市多、日用清潔..."
                : "搜尋待買品項、地點或食譜，例如：松阪豬、好市多、充電線..."
            }"
            autocomplete="off"
          />
          <button
            type="button"
            id="${isHist ? "btn-clear-history-search" : "btn-clear-pending-search"}"
            class="ui-search-clear-btn ${currentVal ? "" : "hidden"}"
            aria-label="清除搜尋"
          >
            <i data-lucide="x" class="w-3.5 h-3.5"></i>
            <span>清除</span>
          </button>
        </div>
      </div>
    `;
  },

  renderLocationManagerPanel(locations) {
    const locCards = locations
      .map(
        (l) => `
        <div class="rounded-xl border ${l.is_pinned ? "border-zinc-300 dark:border-zinc-700" : "border-zinc-200/70 dark:border-zinc-800"} bg-white dark:bg-zinc-900 p-3 space-y-2">
          <div class="flex items-center justify-between gap-2">
            <div class="flex items-center gap-1.5 min-w-0">
              <i data-lucide="${l.is_online ? "globe" : "store"}" class="w-3.5 h-3.5 text-zinc-500 shrink-0"></i>
              <strong class="text-xs font-bold truncate">${escapeHtml(l.name)}</strong>
              <span class="text-[11px] text-zinc-400">(${l.usage_count})</span>
            </div>
            <div class="flex items-center gap-1 shrink-0">
              <button
                type="button"
                class="px-2 py-0.5 rounded-md border border-zinc-200 dark:border-zinc-700 text-[11px] hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
                data-loc-action="toggle_pin"
                data-loc-name="${escapeHtml(l.name)}"
              >${l.is_pinned ? "已釘選" : "釘選"}</button>
              <button
                type="button"
                class="px-1.5 py-0.5 rounded-md border border-zinc-200 dark:border-zinc-700 text-[11px] text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950 cursor-pointer"
                data-loc-action="delete"
                data-loc-name="${escapeHtml(l.name)}"
              >✕</button>
            </div>
          </div>

          ${
            !l.is_online
              ? `
              <div class="flex items-center gap-1.5">
                <input
                  type="text"
                  class="ui-input !h-7 !text-[11px] flex-1"
                  value="${escapeHtml(l.google_maps_url || "")}"
                  placeholder="貼上此地點 Google Maps 連結或地址..."
                  data-loc-maps-input="${escapeHtml(l.name)}"
                />
                ${
                  l.resolved_google_maps_url
                    ? `<a href="${escapeHtml(l.resolved_google_maps_url)}" target="_blank" rel="noopener noreferrer" class="inline-flex items-center justify-center w-7 h-7 rounded-lg bg-emerald-50 dark:bg-emerald-950 text-emerald-600 dark:text-emerald-400 border border-emerald-200 dark:border-emerald-900 shrink-0" title="開啟 Google Maps">
                         <i data-lucide="external-link" class="w-3 h-3"></i>
                       </a>`
                    : ""
                }
              </div>
            `
              : `<div class="text-[11px] text-orange-600 dark:text-orange-400">網購平台 • 自動產生商品搜尋連結</div>`
          }
        </div>
      `
      )
      .join("");

    return `
      <div class="rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-950/60 p-4 space-y-3">
        <div class="flex items-center justify-between gap-2">
          <div class="text-xs font-bold flex items-center gap-1.5">
            <i data-lucide="map-pinned" class="w-4 h-4 text-emerald-600"></i>
            <span>管理常用採買地點與 Google Maps 記憶</span>
          </div>
          <button type="button" class="icon-btn !w-7 !h-7" id="btn-close-location-manager">
            <i data-lucide="x" class="w-3.5 h-3.5"></i>
          </button>
        </div>

        <div class="grid grid-cols-1 sm:grid-cols-12 gap-2">
          <input type="text" id="new-managed-loc-name" class="ui-input sm:col-span-3 !text-xs" placeholder="地點名稱（如：好市多、寶雅）" />
          <input type="text" id="new-managed-loc-maps" class="ui-input sm:col-span-4 !text-xs" placeholder="Google Maps 連結或地址（選填）" />
          <input type="text" id="new-managed-loc-url" class="ui-input sm:col-span-3 !text-xs" placeholder="自訂網購搜尋 URL（選填，含 {q}）" />
          <button type="button" class="ui-btn-primary sm:col-span-2 !text-xs" id="btn-add-managed-loc">新增地點</button>
        </div>

        <div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5">
          ${locCards}
        </div>
      </div>
    `;
  },

  renderCategoryFilterBar(categories, items) {
    const counts = { ALL: items.length };
    for (const c of categories) counts[c] = 0;
    for (const it of items) counts[it.category] = (counts[it.category] || 0) + 1;

    const pills = [
      `<button type="button" class="px-2.5 py-1 rounded-full text-xs font-medium border transition-colors cursor-pointer ${
        selectedCategoryFilter === "ALL"
          ? "bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 border-zinc-900 dark:border-zinc-100"
          : "bg-white dark:bg-zinc-900 text-zinc-600 dark:text-zinc-300 border-zinc-200 dark:border-zinc-800 hover:border-zinc-400"
      }" data-cat-filter="ALL">全部 (${counts.ALL})</button>`,
      ...categories
        .filter((c) => counts[c] > 0 || selectedCategoryFilter === c)
        .map(
          (c) => `
          <button type="button" class="px-2.5 py-1 rounded-full text-xs font-medium border transition-colors cursor-pointer ${
            selectedCategoryFilter === c
              ? "bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 border-zinc-900 dark:border-zinc-100"
              : "bg-white dark:bg-zinc-900 text-zinc-600 dark:text-zinc-300 border-zinc-200 dark:border-zinc-800 hover:border-zinc-400"
          }" data-cat-filter="${escapeHtml(c)}">${escapeHtml(c)} (${counts[c] || 0})</button>
        `
        ),
    ].join("");

    return `<div class="flex items-center gap-1.5 flex-wrap">${pills}</div>`;
  },

  renderLocationFilterBar(locationGroups) {
    const pills = [
      `<button type="button" class="px-2.5 py-1 rounded-full text-xs font-medium border transition-colors cursor-pointer ${
        selectedLocationFilter === "ALL"
          ? "bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 border-zinc-900 dark:border-zinc-100"
          : "bg-white dark:bg-zinc-900 text-zinc-600 dark:text-zinc-300 border-zinc-200 dark:border-zinc-800"
      }" data-loc-filter="ALL">全部地點 (${locationGroups.length})</button>`,
      ...locationGroups.map(
        (g) => `
        <button type="button" class="px-2.5 py-1 rounded-full text-xs font-medium border transition-colors cursor-pointer ${
          selectedLocationFilter === g.location
            ? "bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 border-zinc-900 dark:border-zinc-100"
            : "bg-white dark:bg-zinc-900 text-zinc-600 dark:text-zinc-300 border-zinc-200 dark:border-zinc-800"
        }" data-loc-filter="${escapeHtml(g.location)}">${escapeHtml(g.location)} (${g.total_count})</button>
      `
      ),
    ].join("");

    return `<div class="flex items-center gap-1.5 flex-wrap">${pills}</div>`;
  },

  renderUrgencyView(items, categories) {
    const byCat =
      selectedCategoryFilter === "ALL"
        ? items
        : items.filter((it) => it.category === selectedCategoryFilter);
    const filtered = byCat.filter((it) => this.matchesPendingSearch(it));

    if (!filtered.length) {
      return `
        <div class="rounded-xl border border-dashed border-zinc-300 dark:border-zinc-700 p-8 text-center space-y-1.5">
          <i data-lucide="${pendingSearchQuery ? "search-x" : "check-circle-2"}" class="w-6 h-6 mx-auto ${pendingSearchQuery ? "text-zinc-400" : "text-emerald-500"}"></i>
          <div class="text-sm font-semibold">${pendingSearchQuery ? `找不到符合「${escapeHtml(pendingSearchQuery)}」的待買項目` : "目前沒有待買項目"}</div>
          <p class="text-xs text-zinc-500">${pendingSearchQuery ? "可嘗試不同關鍵字或點擊搜尋欄右側「清除」按鈕。" : "於上方輸入任何生活採買品項，或從自煮食譜一鍵匯入食材。"}</p>
        </div>
      `;
    }

    const groups = [
      {
        code: "urgent",
        title: "緊急 · 今日必買",
        dotClass: "bg-rose-500",
        badgeClass: "bg-rose-100 dark:bg-rose-950 text-rose-700 dark:text-rose-300",
        items: filtered.filter((x) => x.urgency === "urgent"),
      },
      {
        code: "normal",
        title: "一般 · 近期購買",
        dotClass: "bg-amber-500",
        badgeClass: "bg-amber-100 dark:bg-amber-950 text-amber-800 dark:text-amber-300",
        items: filtered.filter((x) => x.urgency === "normal"),
      },
      {
        code: "low",
        title: "不急 · 順路特價再買",
        dotClass: "bg-emerald-500",
        badgeClass: "bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300",
        items: filtered.filter((x) => x.urgency === "low"),
      },
    ];

    return `
      <div class="space-y-5">
        ${groups
          .filter((g) => g.items.length > 0)
          .map(
            (g) => `
          <div class="space-y-2.5">
            <div class="flex items-center gap-2 px-1">
              <span class="w-2 h-2 rounded-full ${g.dotClass}"></span>
              <h3 class="text-xs font-bold uppercase tracking-wide text-zinc-700 dark:text-zinc-300">${g.title}</h3>
              <span class="px-2 py-0.5 rounded-full text-[11px] font-semibold ${g.badgeClass} tabular-nums">${g.items.length}</span>
            </div>
            <div class="space-y-2">
              ${g.items.map((item) => this.renderShoppingItemRow(item, categories)).join("")}
            </div>
          </div>
        `
          )
          .join("")}
      </div>
    `;
  },

  renderLocationGroupedView(locationGroups, categories) {
    const byLoc =
      selectedLocationFilter === "ALL"
        ? locationGroups
        : locationGroups.filter((g) => g.location === selectedLocationFilter);
    const filteredGroups = byLoc
      .map((g) => {
        const matchedItems = (g.items || []).filter((it) => this.matchesPendingSearch(it));
        return {
          ...g,
          items: matchedItems,
          total_count: matchedItems.length,
          urgent_count: matchedItems.filter((x) => x.urgency === "urgent").length,
        };
      })
      .filter((g) => g.items.length > 0);

    if (!filteredGroups.length) {
      return `
        <div class="rounded-xl border border-dashed border-zinc-300 dark:border-zinc-700 p-8 text-center">
          <div class="text-sm font-semibold">${pendingSearchQuery ? `找不到符合「${escapeHtml(pendingSearchQuery)}」的地點或品項` : "尚無地點分組資料"}</div>
        </div>
      `;
    }

    return `
      <div class="space-y-4">
        ${filteredGroups
          .map(
            (g) => `
          <div class="rounded-2xl border border-zinc-200/80 dark:border-zinc-800 bg-zinc-50/40 dark:bg-zinc-950/40 overflow-hidden">
            <div class="px-4 py-3 border-b border-zinc-200/70 dark:border-zinc-800 flex items-center justify-between gap-2 flex-wrap bg-white/70 dark:bg-zinc-900/70">
              <div class="flex items-center gap-2 flex-wrap">
                <i data-lucide="${g.is_online ? "globe" : "store"}" class="w-4 h-4 text-zinc-600 dark:text-zinc-400"></i>
                <h3 class="text-sm font-bold">${escapeHtml(g.location)}</h3>
                <span class="px-2 py-0.5 rounded-full text-[11px] font-medium bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300">${g.total_count} 項</span>
                ${g.urgent_count > 0 ? `<span class="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-rose-100 dark:bg-rose-950 text-rose-700 dark:text-rose-300">緊急 ${g.urgent_count}</span>` : ""}
              </div>
              ${
                g.resolved_google_maps_url
                  ? `<a href="${escapeHtml(g.resolved_google_maps_url)}" target="_blank" rel="noopener noreferrer" class="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold transition-colors">
                       <i data-lucide="map-pin" class="w-3.5 h-3.5"></i>
                       <span>開啟 Google Maps</span>
                       <i data-lucide="external-link" class="w-3 h-3"></i>
                     </a>`
                  : ""
              }
            </div>
            <div class="p-3 space-y-2">
              ${g.items.map((item) => this.renderShoppingItemRow(item, categories)).join("")}
            </div>
          </div>
        `
          )
          .join("")}
      </div>
    `;
  },

  renderShoppingItemRow(item, categories) {
    const catSelectOptions = categories
      .map((c) => `<option value="${escapeHtml(c)}" ${c === item.category ? "selected" : ""}>${escapeHtml(c)}</option>`)
      .join("");

    const urgSelectOptions = [
      { code: "urgent", label: "🔴 緊急" },
      { code: "normal", label: "🟡 一般" },
      { code: "low", label: "🟢 不急" },
    ]
      .map((u) => `<option value="${u.code}" ${u.code === item.urgency ? "selected" : ""}>${u.label}</option>`)
      .join("");

    const borderAccent =
      item.urgency === "urgent"
        ? "border-l-rose-500"
        : item.urgency === "normal"
        ? "border-l-amber-400"
        : "border-l-emerald-500";

    const onlineLinksHtml = (item.online_search_links || [])
      .map(
        (link) => `
        <a
          href="${escapeHtml(link.url)}"
          target="_blank"
          rel="noopener noreferrer"
          class="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-lg bg-orange-50 dark:bg-orange-950/60 border border-orange-200 dark:border-orange-900 text-orange-700 dark:text-orange-300 text-[11px] font-semibold hover:bg-orange-100 transition-colors"
        >
          <span>${escapeHtml(link.platform)}搜商品</span>
          <i data-lucide="external-link" class="w-3 h-3"></i>
        </a>
      `
      )
      .join("");

    const mapsBtnHtml = item.resolved_google_maps_url
      ? `
        <a
          href="${escapeHtml(item.resolved_google_maps_url)}"
          target="_blank"
          rel="noopener noreferrer"
          class="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-lg bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-900 text-emerald-700 dark:text-emerald-300 text-[11px] font-semibold hover:bg-emerald-100 transition-colors"
          title="開啟 Google Maps：${escapeHtml(item.effective_google_maps_input)}"
        >
          <i data-lucide="map-pin" class="w-3 h-3"></i>
          <span>Google Maps</span>
          <i data-lucide="external-link" class="w-3 h-3"></i>
        </a>
      `
      : "";

    const isEditingMaps = editingMapsItemId === item.id;

    return `
      <div class="rounded-xl border border-zinc-200/80 dark:border-zinc-800 border-l-4 ${borderAccent} bg-white dark:bg-zinc-900 p-3.5 transition-all hover:border-zinc-300 dark:hover:border-zinc-700 space-y-2.5" data-item-id="${item.id}">
        <div class="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <!-- 左側主資訊 -->
          <div class="flex items-start gap-3 min-w-0 flex-1">
            <button
              type="button"
              class="w-6 h-6 rounded-full border-2 border-zinc-300 dark:border-zinc-600 hover:border-emerald-500 hover:bg-emerald-50 dark:hover:bg-emerald-950 text-transparent hover:text-emerald-600 flex items-center justify-center shrink-0 mt-0.5 transition-colors cursor-pointer"
              data-complete-id="${item.id}"
              title="勾選已購買並歸檔"
              aria-label="勾選已購買"
            >
              <i data-lucide="check" class="w-3.5 h-3.5"></i>
            </button>

            <div class="min-w-0 flex-1 space-y-2">
              <div class="flex items-center gap-2 flex-wrap">
                <strong class="text-sm font-bold text-zinc-900 dark:text-zinc-100">${escapeHtml(item.name)}</strong>
                ${
                  item.quantity_note
                    ? `<span class="text-xs text-zinc-500 dark:text-zinc-400 bg-zinc-100 dark:bg-zinc-800 px-2 py-0.5 rounded-md">${escapeHtml(item.quantity_note)}</span>`
                    : ""
                }
                ${
                  item.source_recipe
                    ? `<span class="text-[11px] font-medium px-2 py-0.5 rounded-md bg-amber-50 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border border-amber-200/70 dark:border-amber-900">食譜：${escapeHtml(item.source_recipe)}</span>`
                    : ""
                }
                ${mapsBtnHtml}
                ${onlineLinksHtml}
              </div>

              <!-- 行內快速調整列：分類 / 地點 / 急迫性 / Google Maps 編輯 -->
              <div class="flex items-center gap-2 flex-wrap">
                <select class="h-7 px-2 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 text-xs text-zinc-700 dark:text-zinc-300 outline-none" data-update-field="category" data-item-id="${item.id}" aria-label="修改分類">
                  ${catSelectOptions}
                </select>

                <div class="inline-flex items-center h-7 px-2 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 gap-1">
                  <i data-lucide="${item.is_online_location ? "globe" : "map-pin"}" class="w-3 h-3 text-zinc-400 shrink-0"></i>
                  <input
                    type="text"
                    class="w-28 bg-transparent text-xs text-zinc-700 dark:text-zinc-300 outline-none placeholder:text-zinc-400"
                    list="shopping-locations-datalist"
                    value="${escapeHtml(item.location)}"
                    placeholder="未指定地點"
                    data-update-field="location"
                    data-item-id="${item.id}"
                    aria-label="修改採買地點"
                  />
                </div>

                <select class="h-7 px-2 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 text-xs text-zinc-700 dark:text-zinc-300 outline-none" data-update-field="urgency" data-item-id="${item.id}" aria-label="修改急迫性">
                  ${urgSelectOptions}
                </select>

                <button
                  type="button"
                  class="inline-flex items-center gap-1 h-7 px-2 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 hover:border-emerald-400 text-[11px] font-medium text-zinc-600 dark:text-zinc-300 transition-colors cursor-pointer"
                  data-toggle-edit-maps="${item.id}"
                  title="填入或編輯此項目的 Google Maps 連結 / 地址"
                >
                  <i data-lucide="map" class="w-3 h-3 text-emerald-600 dark:text-emerald-400"></i>
                  <span>${item.google_maps_url ? "編輯地圖" : "+ 填入地圖"}</span>
                </button>
              </div>
            </div>
          </div>

          <!-- 右側：選填金額 + 已購買 + 刪除 -->
          <div class="flex items-center gap-2 shrink-0 pl-9 lg:pl-0">
            <div class="inline-flex items-center h-8 px-2 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 text-xs">
              <span class="text-zinc-400 mr-1">NT$</span>
              <input
                type="number"
                step="1"
                min="0"
                class="w-16 bg-transparent outline-none tabular-nums text-zinc-800 dark:text-zinc-200 placeholder:text-zinc-400"
                id="purchase-price-${item.id}"
                placeholder="金額"
                aria-label="選填購入金額"
              />
            </div>

            <button
              type="button"
              class="inline-flex items-center gap-1 h-8 px-3 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold transition-colors cursor-pointer"
              data-complete-id="${item.id}"
            >
              <i data-lucide="check" class="w-3.5 h-3.5"></i>
              <span>已購買</span>
            </button>

            <button
              type="button"
              class="icon-btn !w-8 !h-8 text-zinc-400 hover:text-rose-600"
              data-delete-id="${item.id}"
              title="移除項目"
              aria-label="移除項目"
            >
              <i data-lucide="trash-2" class="w-3.5 h-3.5"></i>
            </button>
          </div>
        </div>

        ${
          isEditingMaps
            ? `
            <div class="ml-9 pt-2.5 border-t border-dashed border-zinc-200 dark:border-zinc-800 flex items-center gap-2 flex-wrap">
              <i data-lucide="map-pin" class="w-3.5 h-3.5 text-emerald-600 shrink-0"></i>
              <input
                type="text"
                class="ui-input !h-8 !text-xs flex-1 min-w-[220px]"
                id="inline-maps-input-${item.id}"
                value="${escapeHtml(item.google_maps_url || "")}"
                placeholder="貼上 Google Maps 連結 (https://maps.app.goo.gl/...) 或輸入店名/地址"
              />
              <button type="button" class="ui-btn-primary !h-8 !text-xs" data-save-maps-id="${item.id}">儲存地圖</button>
              <button type="button" class="ui-btn-secondary !h-8 !text-xs" data-cancel-maps-edit="1">取消</button>
            </div>
          `
            : ""
        }
      </div>
    `;
  },

  renderHistoryView(historyItems) {
    const rowsHtml = historyItems.length
      ? historyItems
          .map((h) => {
            const onlineLinksHtml = (h.online_search_links || [])
              .map(
                (link) => `
                <a href="${escapeHtml(link.url)}" target="_blank" rel="noopener noreferrer" class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-orange-50 dark:bg-orange-950/60 text-orange-700 dark:text-orange-300 text-[11px] font-medium">
                  ${escapeHtml(link.platform)} ↗
                </a>
              `
              )
              .join("");

            const mapsLinkHtml = h.resolved_google_maps_url
              ? `<a href="${escapeHtml(h.resolved_google_maps_url)}" target="_blank" rel="noopener noreferrer" class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 text-[11px] font-medium">
                   <i data-lucide="map-pin" class="w-3 h-3"></i>Maps ↗
                 </a>`
              : "";

            return `
              <div class="rounded-xl border border-zinc-200/80 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div class="flex items-start gap-3 min-w-0">
                  <span class="px-2 py-1 rounded-lg bg-zinc-100 dark:bg-zinc-800 text-[11px] font-semibold text-zinc-600 dark:text-zinc-300 tabular-nums shrink-0">${escapeHtml(h.purchased_date)}</span>
                  <div class="min-w-0 space-y-1">
                    <div class="flex items-center gap-2 flex-wrap">
                      <strong class="text-sm font-bold">${escapeHtml(h.name)}</strong>
                      ${h.quantity_note ? `<span class="text-xs text-zinc-500">${escapeHtml(h.quantity_note)}</span>` : ""}
                    </div>
                    <div class="flex items-center gap-1.5 flex-wrap text-[11px]">
                      <span class="px-2 py-0.5 rounded-md bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300">${escapeHtml(h.category)}</span>
                      <span class="px-2 py-0.5 rounded-md border border-zinc-200 dark:border-zinc-700 text-zinc-600 dark:text-zinc-300">${escapeHtml(h.location_display || "未指定地點")}</span>
                      ${mapsLinkHtml}
                      ${onlineLinksHtml}
                    </div>
                  </div>
                </div>

                <div class="flex items-center gap-2 shrink-0">
                  <div class="inline-flex items-center h-8 px-2 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 text-xs">
                    <span class="text-zinc-400 mr-1">NT$</span>
                    <input
                      type="number"
                      step="1"
                      min="0"
                      class="w-16 bg-transparent outline-none tabular-nums"
                      value="${h.price !== null && h.price !== undefined ? h.price : ""}"
                      placeholder="金額"
                      data-history-price-id="${h.id}"
                    />
                  </div>
                  <button type="button" class="ui-btn-primary !h-8 !text-xs" data-repurchase-id="${h.id}">
                    <i data-lucide="rotate-cw" class="w-3 h-3"></i>
                    <span>再買</span>
                  </button>
                  <button type="button" class="icon-btn !w-8 !h-8 text-zinc-400 hover:text-rose-600" data-delete-history-id="${h.id}">
                    <i data-lucide="trash-2" class="w-3.5 h-3.5"></i>
                  </button>
                </div>
              </div>
            `;
          })
          .join("")
      : `
        <div class="rounded-xl border border-dashed border-zinc-300 dark:border-zinc-700 p-8 text-center">
          <div class="text-sm font-semibold">${historySearchQuery ? `找不到符合「${escapeHtml(historySearchQuery)}」的紀錄` : "尚無已購買歷史紀錄"}</div>
        </div>
      `;

    return `
      <div class="space-y-2">${rowsHtml}</div>
    `;
  },

  bindEvents() {
    // 1. 品項名稱即時預判分類
    const nameInput = currentContainer.querySelector("#shopping-input-name");
    const catSelect = currentContainer.querySelector("#shopping-input-category");
    const previewEl = currentContainer.querySelector("#shopping-auto-cat-preview");
    if (nameInput && previewEl) {
      nameInput.addEventListener("input", () => {
        const val = nameInput.value.trim();
        previewEl.textContent = val ? `預判：${predictCategoryClient(val)}` : "自動預判分類";
      });
    }

    // 2. 快選地點（不預填全聯；若該地點有記憶的 Google Maps 連結，自動一併帶入）
    const locInput = currentContainer.querySelector("#shopping-input-location");
    const mapsInput = currentContainer.querySelector("#shopping-input-maps");
    currentContainer.querySelectorAll("[data-quick-loc]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const loc = btn.getAttribute("data-quick-loc") || "";
        const locMaps = btn.getAttribute("data-quick-loc-maps") || "";
        if (locInput) locInput.value = loc;
        if (mapsInput && locMaps) mapsInput.value = locMaps;
      });
    });

    // 2B. 「搜地圖」快捷按鈕：依目前輸入的地點/地址開啟 Google Maps 方便找連結
    const pickerBtn = currentContainer.querySelector("#btn-open-gmaps-picker");
    if (pickerBtn) {
      pickerBtn.addEventListener("click", () => {
        const rawMaps = (mapsInput?.value || "").trim();
        const rawLoc = (locInput?.value || "").trim();
        const query = rawMaps && !rawMaps.startsWith("http") ? rawMaps : rawLoc || rawMaps;
        const url = query
          ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}`
          : "https://www.google.com/maps";
        window.open(url, "_blank", "noopener,noreferrer");
      });
    }

    // 3. 新增採買品項表單送出（絕不預設全聯）
    const addForm = currentContainer.querySelector("#shopping-add-form");
    if (addForm) {
      addForm.addEventListener("submit", async (e) => {
        e.preventDefault();
        const name = (nameInput?.value || "").trim();
        if (!name) return;
        const noteInput = currentContainer.querySelector("#shopping-input-note");
        const urgSelect = currentContainer.querySelector("#shopping-input-urgency");
        const locationVal = (locInput?.value || "").trim();
        const mapsVal = (mapsInput?.value || "").trim();

        const payload = {
          name,
          quantity_note: noteInput ? noteInput.value.trim() : "",
          category: catSelect ? catSelect.value : "auto",
          location: locationVal,
          google_maps_url: mapsVal,
          urgency: urgSelect ? urgSelect.value : "normal",
          history_query: historySearchQuery,
        };

        const res = await fetch("/api/modules/shopping/items", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        const json = await res.json();
        if (json.ok) {
          shoppingData = json.data;
          if (activeView === "history") activeView = "urgency";
          selectedCategoryFilter = "ALL";
          this.render();
          const locSuffix = locationVal ? ` @ ${locationVal}` : "";
          showToast(`已新增「${name}」(${json.added.category})${locSuffix}`);
        }
      });
    }

    // 4. 切換檢視
    currentContainer.querySelectorAll("[data-shopping-view]").forEach((btn) => {
      btn.addEventListener("click", () => {
        activeView = btn.getAttribute("data-shopping-view");
        this.render();
      });
    });

    // 5. 過濾膠囊
    currentContainer.querySelectorAll("[data-cat-filter]").forEach((btn) => {
      btn.addEventListener("click", () => {
        selectedCategoryFilter = btn.getAttribute("data-cat-filter");
        this.render();
      });
    });
    currentContainer.querySelectorAll("[data-loc-filter]").forEach((btn) => {
      btn.addEventListener("click", () => {
        selectedLocationFilter = btn.getAttribute("data-loc-filter");
        this.render();
      });
    });

    // 6. 行內修改分類 / 地點（允許留空）/ 急迫性
    currentContainer.querySelectorAll("[data-update-field]").forEach((el) => {
      el.addEventListener("change", async () => {
        const itemId = parseInt(el.getAttribute("data-item-id"), 10);
        const field = el.getAttribute("data-update-field");
        const val = el.value.trim();
        if (!itemId || !field) return;
        if (field !== "location" && !val) return;

        const res = await fetch("/api/modules/shopping/items/update", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            id: itemId,
            [field]: val,
            history_query: historySearchQuery,
          }),
        });
        const json = await res.json();
        if (json.ok) {
          shoppingData = json.data;
          this.render();
          showToast(`已更新${field === "category" ? "分類" : field === "location" ? "採買地點" : "急迫性"}`);
        }
      });
    });

    // 6B. 行內開啟/儲存 Google Maps 連結編輯
    currentContainer.querySelectorAll("[data-toggle-edit-maps]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = parseInt(btn.getAttribute("data-toggle-edit-maps"), 10);
        editingMapsItemId = editingMapsItemId === id ? null : id;
        this.render();
        if (editingMapsItemId) {
          currentContainer.querySelector(`#inline-maps-input-${editingMapsItemId}`)?.focus();
        }
      });
    });

    currentContainer.querySelectorAll("[data-cancel-maps-edit]").forEach((btn) => {
      btn.addEventListener("click", () => {
        editingMapsItemId = null;
        this.render();
      });
    });

    currentContainer.querySelectorAll("[data-save-maps-id]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const id = parseInt(btn.getAttribute("data-save-maps-id"), 10);
        const inputEl = currentContainer.querySelector(`#inline-maps-input-${id}`);
        const mapsVal = (inputEl?.value || "").trim();
        const res = await fetch("/api/modules/shopping/items/update", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            id,
            google_maps_url: mapsVal,
            history_query: historySearchQuery,
          }),
        });
        const json = await res.json();
        if (json.ok) {
          editingMapsItemId = null;
          shoppingData = json.data;
          this.render();
          showToast(mapsVal ? "已儲存 Google Maps 連結" : "已清除 Google Maps 連結");
        }
      });
    });

    // 7. 勾選已購買
    currentContainer.querySelectorAll("[data-complete-id]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const itemId = parseInt(btn.getAttribute("data-complete-id"), 10);
        const priceEl = currentContainer.querySelector(`#purchase-price-${itemId}`);
        const priceVal = priceEl && priceEl.value.trim() !== "" ? parseFloat(priceEl.value) : null;

        const res = await fetch("/api/modules/shopping/items/complete", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            id: itemId,
            price: priceVal,
            history_query: historySearchQuery,
          }),
        });
        const json = await res.json();
        if (json.ok) {
          shoppingData = json.data;
          this.render();
          showToast(`已完成採買「${json.completed?.name || ""}」並歸檔`);
        }
      });
    });

    // 8. 刪除待買項目
    currentContainer.querySelectorAll("[data-delete-id]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const itemId = parseInt(btn.getAttribute("data-delete-id"), 10);
        const res = await fetch("/api/modules/shopping/items/delete", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id: itemId, history_query: historySearchQuery }),
        });
        const json = await res.json();
        if (json.ok) {
          shoppingData = json.data;
          this.render();
          showToast("已移除該待買項目");
        }
      });
    });

    // 9. 待買清單即時搜尋 & 歷史紀錄搜尋（統一 Search Dock）
    const pendingSearchInput = currentContainer.querySelector("#shopping-pending-search");
    const clearPendingBtn = currentContainer.querySelector("#btn-clear-pending-search");
    if (pendingSearchInput) {
      pendingSearchInput.addEventListener("input", () => {
        pendingSearchQuery = pendingSearchInput.value;
        this.render();
        const nextInp = currentContainer.querySelector("#shopping-pending-search");
        if (nextInp) {
          nextInp.focus();
          nextInp.setSelectionRange(nextInp.value.length, nextInp.value.length);
        }
      });
    }
    clearPendingBtn?.addEventListener("click", () => {
      pendingSearchQuery = "";
      this.render();
      currentContainer.querySelector("#shopping-pending-search")?.focus();
    });

    const histSearchInput = currentContainer.querySelector("#shopping-history-search");
    if (histSearchInput) {
      let debounceTimer = null;
      histSearchInput.addEventListener("input", () => {
        clearTimeout(debounceTimer);
        debounceTimer = setTimeout(async () => {
          historySearchQuery = histSearchInput.value;
          await this.loadData();
          const newInput = currentContainer.querySelector("#shopping-history-search");
          if (newInput) {
            newInput.focus();
            newInput.setSelectionRange(newInput.value.length, newInput.value.length);
          }
        }, 220);
      });
    }
    currentContainer.querySelector("#btn-clear-history-search")?.addEventListener("click", async () => {
      historySearchQuery = "";
      await this.loadData();
      currentContainer.querySelector("#shopping-history-search")?.focus();
    });

    // 10. 歷史再次購買 / 修改金額 / 刪除
    currentContainer.querySelectorAll("[data-repurchase-id]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const historyId = parseInt(btn.getAttribute("data-repurchase-id"), 10);
        const res = await fetch("/api/modules/shopping/history/repurchase", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ history_id: historyId, history_query: historySearchQuery }),
        });
        const json = await res.json();
        if (json.ok) {
          shoppingData = json.data;
          this.render();
          showToast(`已將「${json.repurchased?.name}」重新加入待買清單`);
        }
      });
    });

    currentContainer.querySelectorAll("[data-history-price-id]").forEach((input) => {
      input.addEventListener("change", async () => {
        const historyId = parseInt(input.getAttribute("data-history-price-id"), 10);
        const priceVal = input.value.trim() !== "" ? parseFloat(input.value) : null;
        const res = await fetch("/api/modules/shopping/history/price", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            history_id: historyId,
            price: priceVal,
            history_query: historySearchQuery,
          }),
        });
        const json = await res.json();
        if (json.ok) {
          shoppingData = json.data;
          this.render();
          showToast("已更新購入金額");
        }
      });
    });

    currentContainer.querySelectorAll("[data-delete-history-id]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const historyId = parseInt(btn.getAttribute("data-delete-history-id"), 10);
        const res = await fetch("/api/modules/shopping/history/delete", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ history_id: historyId, history_query: historySearchQuery }),
        });
        const json = await res.json();
        if (json.ok) {
          shoppingData = json.data;
          this.render();
          showToast("已刪除該筆歷史紀錄");
        }
      });
    });

    // 11. 匯入食譜食材面板
    currentContainer.querySelector("#btn-toggle-recipe-importer")?.addEventListener("click", async () => {
      showRecipeImporter = !showRecipeImporter;
      if (showRecipeImporter) await this.loadTodayRecipesForQuickImport();
      this.render();
    });
    currentContainer.querySelector("#btn-close-recipe-importer")?.addEventListener("click", () => {
      showRecipeImporter = false;
      this.render();
    });

    currentContainer.querySelectorAll("[data-import-recipe]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const recipe = JSON.parse(decodeURIComponent(btn.getAttribute("data-import-recipe")));
        const includeSeasonings = btn.getAttribute("data-include-seasonings") === "true";
        const targetLoc = (currentContainer.querySelector("#recipe-import-target-loc")?.value || "").trim();
        const targetMaps = (currentContainer.querySelector("#recipe-import-target-maps")?.value || "").trim();

        const res = await fetch("/api/modules/shopping/import-recipe", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            recipe_title: recipe.title,
            ingredients: recipe.ingredients || [],
            include_seasonings: includeSeasonings,
            seasonings: recipe.seasonings || [],
            location: targetLoc,
            google_maps_url: targetMaps,
            urgency: "urgent",
            history_query: historySearchQuery,
          }),
        });
        const json = await res.json();
        if (json.ok) {
          shoppingData = json.data;
          activeView = "urgency";
          this.render();
          showToast(`已從「${recipe.title}」匯入 ${json.imported.imported_count} 項食材`);
        }
      });
    });

    // 12. 常用地點與 Google Maps 管理面板
    currentContainer.querySelector("#btn-toggle-location-manager")?.addEventListener("click", () => {
      showLocationManager = !showLocationManager;
      this.render();
    });
    currentContainer.querySelector("#btn-close-location-manager")?.addEventListener("click", () => {
      showLocationManager = false;
      this.render();
    });

    currentContainer.querySelector("#btn-add-managed-loc")?.addEventListener("click", async () => {
      const locName = (currentContainer.querySelector("#new-managed-loc-name")?.value || "").trim();
      const mapsVal = (currentContainer.querySelector("#new-managed-loc-maps")?.value || "").trim();
      const urlVal = (currentContainer.querySelector("#new-managed-loc-url")?.value || "").trim();
      if (!locName) return;

      const res = await fetch("/api/modules/shopping/locations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "add",
          name: locName,
          google_maps_url: mapsVal,
          search_url_template: urlVal,
          history_query: historySearchQuery,
        }),
      });
      const json = await res.json();
      if (json.ok) {
        shoppingData = json.data;
        this.render();
        showToast(`已新增常用地點「${locName}」`);
      }
    });

    currentContainer.querySelectorAll("[data-loc-maps-input]").forEach((input) => {
      input.addEventListener("change", async () => {
        const locName = input.getAttribute("data-loc-maps-input");
        const mapsVal = input.value.trim();
        const res = await fetch("/api/modules/shopping/locations", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "update_maps",
            name: locName,
            google_maps_url: mapsVal,
            history_query: historySearchQuery,
          }),
        });
        const json = await res.json();
        if (json.ok) {
          shoppingData = json.data;
          this.render();
          showToast(`已更新「${locName}」的 Google Maps 連結`);
        }
      });
    });

    currentContainer.querySelectorAll("[data-loc-action]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const action = btn.getAttribute("data-loc-action");
        const locName = btn.getAttribute("data-loc-name");
        const res = await fetch("/api/modules/shopping/locations", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action,
            name: locName,
            history_query: historySearchQuery,
          }),
        });
        const json = await res.json();
        if (json.ok) {
          shoppingData = json.data;
          this.render();
          showToast(action === "delete" ? `已移除記憶地點「${locName}」` : `已更新「${locName}」釘選狀態`);
        }
      });
    });
  },
};
