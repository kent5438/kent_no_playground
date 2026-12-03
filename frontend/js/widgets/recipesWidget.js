/**
 * 模組 3：每兩小時自煮正餐推薦與歷史紀錄 UI 元件（Tailwind CSS + Lucide Icons）
 * - 每 2 小時自動推薦 5 道家常下飯菜，不連續重複
 * - 「我的最愛」永久收藏（完整食譜永久儲存於 SQLite，不受隔日清空影響）
 * - 「新增食材與製作食譜」：可新增/管理個人手邊食材清單（永久保存），勾選食材一鍵製作專屬食譜
 * - 匯入食材至採買清單時絕不預設為「全聯」
 */
import { showToast, widgetRegistry, refreshIcons } from "../core/widgetRegistry.js";

let currentContainer = null;
let recipesData = null;
let activeTab = "latest"; // 'latest' | 'ingredients' | 'favorites' | 'history'
let selectedCustomBatchId = null;
let addIngredientDraft = "";
let servingsDraft = "2 人份";
let preferenceDraft = "";
let favoriteSearchQuery = "";
let currentModalRecipe = null;
let currentModalSourceLabel = "";
let modalHandlersBound = false;

const QUICK_INGREDIENTS = [
  "雞腿肉",
  "豬五花",
  "牛肉片",
  "雞蛋",
  "豆腐",
  "蝦仁",
  "高麗菜",
  "番茄",
  "杏鮑菇",
  "馬鈴薯",
  "洋蔥",
  "蒜頭",
];

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatDateTimeShort(isoStr) {
  if (!isoStr) return "";
  try {
    const d = new Date(isoStr);
    return d.toLocaleString("zh-TW", {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
  } catch {
    return isoStr;
  }
}

export const RecipesWidget = {
  id: "recipes",
  name: "每兩小時自煮正餐推薦",
  description: "每 2 小時生成 5 道家常正餐，支援永久我的最愛收藏、新增食材庫並依據食材製作食譜",
  slotSelector: "#widget-slot-right",

  async mount(container) {
    currentContainer = container;
    await this.loadData();
    this.initModalHandlers();
  },

  async refresh() {
    await this.loadData();
  },

  async loadData() {
    const res = await fetch("/api/modules/recipes");
    recipesData = await res.json();
    this.render();
  },

  isFavorited(recipe) {
    const key = String(recipe?.title || "").trim();
    if (!key) return false;
    return (recipesData?.favorite_keys || []).includes(key);
  },

  async triggerNewBatch() {
    const res = await fetch("/api/modules/recipes/generate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    recipesData = await res.json();
    activeTab = "latest";
    this.render();
    showToast("已生成新一輪 5 道不重複家常正餐");
  },

  async toggleFavorite(recipe, sourceLabel = "") {
    if (!recipe || !recipe.title) return;
    const res = await fetch("/api/modules/recipes/favorites/toggle", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        recipe,
        source_label: sourceLabel || "自煮正餐推薦",
      }),
    });
    const json = await res.json();
    if (!json.ok) {
      showToast(`收藏操作失敗：${json.error || "請稍後再試"}`);
      return;
    }
    recipesData = json.data;
    this.render();
    this.syncModalFavoriteButton();

    if (json.favorited) {
      showToast(`已將「${recipe.title}」永久儲存至我的最愛`);
    } else {
      showToast(`已從我的最愛移除「${recipe.title}」`);
    }
  },

  async addUserIngredients(rawText) {
    const trimmed = String(rawText || "").trim();
    if (!trimmed) {
      showToast("請輸入要新增的食材名稱");
      return false;
    }
    const res = await fetch("/api/modules/recipes/ingredients/add", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ingredients: trimmed }),
    });
    const json = await res.json();
    if (!json.ok) {
      showToast(json.error || "新增食材失敗");
      return false;
    }
    recipesData = json.data;
    addIngredientDraft = "";
    this.render();
    showToast(`已新增食材：${(json.added || []).join("、")}`);
    return true;
  },

  async toggleUserIngredient(id) {
    const res = await fetch("/api/modules/recipes/ingredients/toggle", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id }),
    });
    const json = await res.json();
    if (json.ok) {
      recipesData = json.data;
      this.render();
    }
  },

  async selectAllUserIngredients(selected) {
    const res = await fetch("/api/modules/recipes/ingredients/select-all", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ selected }),
    });
    const json = await res.json();
    if (json.ok) {
      recipesData = json.data;
      this.render();
    }
  },

  async deleteUserIngredient(id) {
    const res = await fetch("/api/modules/recipes/ingredients/delete", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id }),
    });
    const json = await res.json();
    if (json.ok) {
      recipesData = json.data;
      this.render();
    }
  },

  async clearUserIngredients() {
    const res = await fetch("/api/modules/recipes/ingredients/clear", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    const json = await res.json();
    if (json.ok) {
      recipesData = json.data;
      this.render();
      showToast("已清空手邊食材清單");
    }
  },

  async generateByIngredients(ingredientsList, servings, preference) {
    if (!ingredientsList || !ingredientsList.length) {
      showToast("請先新增並勾選至少一項食材");
      return false;
    }
    const res = await fetch("/api/modules/recipes/generate-by-ingredients", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ingredients: ingredientsList,
        servings: servings || "2 人份",
        preference: preference || "",
        count: 3,
      }),
    });
    const json = await res.json();
    if (!json.ok) {
      showToast(json.error || "製作食譜失敗，請稍後再試");
      return false;
    }
    recipesData = json.data;
    selectedCustomBatchId = json.batch?.batch_id || null;
    activeTab = "ingredients";
    this.render();
    showToast(`已依據「${json.batch.ingredients_input}」製作 ${json.batch.recipes.length} 道專屬食譜`);
    return true;
  },

  async deleteCustomBatch(batchId) {
    const res = await fetch("/api/modules/recipes/custom/delete", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ batch_id: batchId }),
    });
    const json = await res.json();
    if (json.ok) {
      recipesData = json.data;
      if (selectedCustomBatchId === batchId) {
        selectedCustomBatchId = recipesData.latest_custom?.batch_id || null;
      }
      this.render();
      showToast("已刪除該筆食材食譜紀錄");
    }
  },

  render() {
    if (!currentContainer || !recipesData) return;
    const latest = recipesData.latest;
    const history = recipesData.history || [];
    const favorites = recipesData.favorites || [];
    const customBatches = recipesData.custom_batches || [];
    const userIngredients = recipesData.user_ingredients || [];

    let tabContentHtml = "";
    if (activeTab === "latest") {
      tabContentHtml = this.renderLatestHtml(latest);
    } else if (activeTab === "ingredients") {
      tabContentHtml = this.renderIngredientsWorkbenchHtml(userIngredients, customBatches);
    } else if (activeTab === "favorites") {
      tabContentHtml = this.renderFavoritesHtml(favorites);
    } else {
      tabContentHtml = this.renderHistoryHtml(history);
    }

    currentContainer.innerHTML = `
      <article class="ui-card">
        <div class="ui-card-header">
          <div class="flex items-center gap-3 min-w-0">
            <div class="w-9 h-9 rounded-xl bg-orange-50 dark:bg-orange-950/60 text-orange-600 dark:text-orange-400 border border-orange-200/70 dark:border-orange-900 flex items-center justify-center shrink-0">
              <i data-lucide="chef-hat" class="w-4 h-4"></i>
            </div>
            <div class="min-w-0">
              <h2 class="text-sm sm:text-base font-bold tracking-tight truncate">每兩小時自煮正餐推薦</h2>
              <p class="text-xs text-zinc-500 dark:text-zinc-400 truncate">每 2 小時更新 5 道家常菜 • 支援新增食材製譜與永久收藏</p>
            </div>
          </div>

          <button type="button" class="ui-btn-primary !h-8 !px-3" id="btn-generate-recipes">
            <i data-lucide="sparkles" class="w-3.5 h-3.5"></i>
            <span>換新一輪</span>
          </button>
        </div>

        <div class="ui-card-body space-y-4">
          <!-- 現代化四分頁切換 -->
          <div class="seg-tabs w-full sm:w-auto">
            <button type="button" class="seg-tab ${activeTab === "latest" ? "active" : ""}" data-recipe-tab="latest">
              <i data-lucide="flame" class="w-3.5 h-3.5"></i>
              <span>最新推薦</span>
              <span class="text-[11px] opacity-65 tabular-nums">${escapeHtml(latest ? latest.slot_time : recipesData.current_slot)}</span>
            </button>
            <button type="button" class="seg-tab ${activeTab === "ingredients" ? "active" : ""}" data-recipe-tab="ingredients">
              <i data-lucide="carrot" class="w-3.5 h-3.5"></i>
              <span>食材製譜</span>
              ${userIngredients.length ? `<span class="px-1.5 py-0.2 rounded-full text-[10px] bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300 font-bold">${userIngredients.length}</span>` : ""}
            </button>
            <button type="button" class="seg-tab ${activeTab === "favorites" ? "active" : ""}" data-recipe-tab="favorites">
              <i data-lucide="heart" class="w-3.5 h-3.5 ${favorites.length ? "text-rose-500 fill-rose-500" : ""}"></i>
              <span>我的最愛</span>
              <span class="px-1.5 rounded-full text-[10px] bg-rose-100 dark:bg-rose-950 text-rose-700 dark:text-rose-300 font-bold tabular-nums">${favorites.length}</span>
            </button>
            <button type="button" class="seg-tab ${activeTab === "history" ? "active" : ""}" data-recipe-tab="history">
              <i data-lucide="history" class="w-3.5 h-3.5"></i>
              <span>今日歷史</span>
              <span class="text-[11px] opacity-65 tabular-nums">${history.length}</span>
            </button>
          </div>

          ${tabContentHtml}
        </div>

        <div class="ui-card-footer">
          <span class="truncate max-w-[65%]">${escapeHtml(latest ? latest.source : "家常食譜引擎")}</span>
          <span>今日 ${history.length} 輪 • 永久收藏 ${favorites.length} 道</span>
        </div>
      </article>
    `;

    this.bindEvents();
    refreshIcons();
  },

  renderRecipeCardHtml(recipe, idx, options = {}) {
    const {
      sourceLabel = "自煮正餐推薦",
      isFavoriteView = false,
      savedAt = "",
      showMatchedIngredients = false,
    } = options;

    const favorited = this.isFavorited(recipe);
    const encodedRecipe = encodeURIComponent(JSON.stringify(recipe));
    const encodedSource = encodeURIComponent(sourceLabel);

    const matchedBadgeHtml =
      showMatchedIngredients && recipe.matched_ingredients && recipe.matched_ingredients.length
        ? `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200/70 dark:border-emerald-900 text-emerald-700 dark:text-emerald-300 text-[11px] font-medium">
             <i data-lucide="check" class="w-3 h-3"></i>
             ${escapeHtml(recipe.matched_ingredients.join("、"))}
           </span>`
        : "";

    const favMetaHtml = isFavoriteView
      ? `<div class="text-[11px] text-rose-600 dark:text-rose-400 font-medium mt-1 flex items-center gap-1">
           <i data-lucide="bookmark-check" class="w-3 h-3"></i>
           永久收藏於 ${escapeHtml(formatDateTimeShort(savedAt))}${sourceLabel ? ` • ${escapeHtml(sourceLabel)}` : ""}
         </div>`
      : "";

    return `
      <div
        class="group rounded-xl border ${favorited ? "border-rose-200/90 dark:border-rose-900/70 bg-rose-50/20 dark:bg-rose-950/10" : "border-zinc-200/80 dark:border-zinc-800 bg-zinc-50/40 dark:bg-zinc-950/40"} hover:border-zinc-300 dark:hover:border-zinc-700 hover:bg-white dark:hover:bg-zinc-900 p-3.5 transition-all cursor-pointer flex flex-col sm:flex-row sm:items-center justify-between gap-3"
        data-recipe-json="${encodedRecipe}"
        data-recipe-source="${encodedSource}"
        role="button"
        tabindex="0"
      >
        <div class="flex items-start gap-3 min-w-0">
          <div class="w-7 h-7 rounded-lg ${isFavoriteView ? "bg-rose-100 dark:bg-rose-950 text-rose-600 dark:text-rose-400" : "bg-orange-100/80 dark:bg-orange-950/80 text-orange-700 dark:text-orange-300"} font-bold text-xs flex items-center justify-center shrink-0 mt-0.5">
            ${isFavoriteView ? `<i data-lucide="heart" class="w-3.5 h-3.5 fill-current"></i>` : idx + 1}
          </div>
          <div class="min-w-0">
            <div class="flex items-center gap-2 flex-wrap">
              <h3 class="text-sm font-bold text-zinc-900 dark:text-zinc-100 group-hover:text-orange-600 dark:group-hover:text-orange-400 transition-colors">${escapeHtml(recipe.title)}</h3>
              <span class="px-2 py-0.5 rounded-full text-[11px] font-medium bg-zinc-200/70 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300">${escapeHtml(recipe.category || "家常菜")}</span>
            </div>
            <p class="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5 line-clamp-1">${escapeHtml(recipe.subtitle || "")}</p>
            ${favMetaHtml}
            <div class="flex items-center flex-wrap gap-1.5 mt-2">
              ${matchedBadgeHtml}
              <span class="inline-flex items-center gap-1 text-[11px] text-zinc-500 dark:text-zinc-400 bg-white dark:bg-zinc-900 border border-zinc-200/80 dark:border-zinc-800 px-2 py-0.5 rounded-md tabular-nums">
                <i data-lucide="clock" class="w-3 h-3"></i>${escapeHtml(recipe.prep_time_min)} 分
              </span>
              <span class="inline-flex items-center gap-1 text-[11px] text-zinc-500 dark:text-zinc-400 bg-white dark:bg-zinc-900 border border-zinc-200/80 dark:border-zinc-800 px-2 py-0.5 rounded-md">
                <i data-lucide="users" class="w-3 h-3"></i>${escapeHtml(recipe.servings || "2 人份")}
              </span>
              ${(recipe.tags || [])
                .slice(0, 2)
                .map(
                  (t) =>
                    `<span class="text-[11px] text-zinc-500 dark:text-zinc-400 px-1.5 py-0.5">#${escapeHtml(t)}</span>`
                )
                .join("")}
            </div>
          </div>
        </div>

        <div class="flex items-center gap-1.5 shrink-0 self-end sm:self-center">
          <button
            type="button"
            class="inline-flex items-center gap-1 h-8 px-2.5 rounded-lg border text-xs font-semibold transition-all ${
              favorited
                ? "border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/60 text-rose-600 dark:text-rose-400 hover:bg-rose-100"
                : "border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-zinc-600 dark:text-zinc-300 hover:border-rose-300 hover:text-rose-600"
            }"
            data-toggle-fav-recipe="${encodedRecipe}"
            data-fav-source="${encodedSource}"
            title="${favorited ? "已永久收藏至我的最愛（點擊可取消）" : "永久加入我的最愛"}"
          >
            <i data-lucide="heart" class="w-3.5 h-3.5 ${favorited ? "fill-current" : ""}"></i>
            <span>${isFavoriteView ? "移除" : favorited ? "已收藏" : "收藏"}</span>
          </button>

          <button
            type="button"
            class="ui-btn-secondary !h-8 !px-2.5"
            data-quick-import-recipe="${encodedRecipe}"
            title="將此料理食材匯入智慧採買清單"
          >
            <i data-lucide="shopping-cart" class="w-3.5 h-3.5"></i>
            <span class="hidden sm:inline">採買</span>
          </button>

          <span class="inline-flex items-center justify-center w-8 h-8 rounded-lg text-zinc-400 group-hover:text-zinc-900 dark:group-hover:text-zinc-100 transition-colors" title="檢視詳細食譜">
            <i data-lucide="chevron-right" class="w-4 h-4"></i>
          </span>
        </div>
      </div>
    `;
  },

  renderLatestHtml(latestBatch) {
    if (!latestBatch || !latestBatch.recipes) {
      return `<p class="py-8 text-center text-sm text-zinc-500">尚無推薦料理，請點擊右上角「換新一輪」。</p>`;
    }

    const sourceLabel = `每2小時推薦 (${latestBatch.slot_time})`;
    const cardsHtml = latestBatch.recipes
      .map((recipe, idx) => this.renderRecipeCardHtml(recipe, idx, { sourceLabel }))
      .join("");

    return `<div class="space-y-2.5">${cardsHtml}</div>`;
  },

  renderIngredientsWorkbenchHtml(userIngredients = [], customBatches = []) {
    const activeBatch =
      customBatches.find((b) => b.batch_id === selectedCustomBatchId) || customBatches[0] || null;
    const selectedIngredients = userIngredients.filter((i) => i.selected);
    const existingNames = new Set(userIngredients.map((i) => i.name));

    const pantryChipsHtml = userIngredients.length
      ? userIngredients
          .map(
            (ing) => `
          <div class="inline-flex items-center rounded-full border text-xs font-medium transition-all ${
            ing.selected
              ? "border-zinc-900 dark:border-zinc-100 bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900"
              : "border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-zinc-500 dark:text-zinc-400"
          }">
            <button
              type="button"
              class="inline-flex items-center gap-1.5 pl-3 pr-2 py-1.5 cursor-pointer"
              data-toggle-user-ing="${ing.id}"
              title="${ing.selected ? "點擊取消勾選此食材" : "點擊勾選此食材來製作食譜"}"
            >
              <i data-lucide="${ing.selected ? "check-circle-2" : "circle"}" class="w-3.5 h-3.5"></i>
              <span>${escapeHtml(ing.name)}</span>
            </button>
            <button
              type="button"
              class="pr-2.5 pl-1 py-1.5 opacity-60 hover:opacity-100 cursor-pointer"
              data-delete-user-ing="${ing.id}"
              title="移除食材"
              aria-label="移除 ${escapeHtml(ing.name)}"
            >
              <i data-lucide="x" class="w-3 h-3"></i>
            </button>
          </div>
        `
          )
          .join("")
      : `<div class="text-xs text-zinc-500 dark:text-zinc-400 py-2">尚未新增任何食材，請於上方輸入食材名稱或點擊下方常用快選加入！</div>`;

    const quickAddChipsHtml = QUICK_INGREDIENTS.filter((q) => !existingNames.has(q))
      .map(
        (ing) => `
        <button type="button" class="inline-flex items-center gap-1 px-2.5 py-1 rounded-full border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 hover:border-zinc-400 dark:hover:border-zinc-500 text-xs text-zinc-600 dark:text-zinc-300 transition-colors cursor-pointer" data-quick-add-ing="${escapeHtml(ing)}">
          <i data-lucide="plus" class="w-3 h-3"></i>
          <span>${escapeHtml(ing)}</span>
        </button>
      `
      )
      .join("");

    const prefOptions = [
      { value: "", label: "不限（家常下飯）" },
      { value: "15分鐘快手", label: "15 分鐘快手" },
      { value: "清淡健康", label: "清淡健康" },
      { value: "重口味白飯殺手", label: "重口味白飯殺手" },
      { value: "暖胃湯煲 / 一鍋到底", label: "暖胃湯煲 / 一鍋到底" },
    ];
    const servingOptions = ["1 人份", "2 人份", "3-4 人份"];

    let resultsHtml = "";
    if (activeBatch && activeBatch.recipes && activeBatch.recipes.length) {
      const sourceLabel = `食材製譜 (${activeBatch.ingredients_input})`;
      const cardsHtml = activeBatch.recipes
        .map((recipe, idx) =>
          this.renderRecipeCardHtml(recipe, idx, {
            sourceLabel,
            showMatchedIngredients: true,
          })
        )
        .join("");

      const historyChipsHtml =
        customBatches.length > 1
          ? `
            <div class="flex items-center gap-1.5 flex-wrap">
              <span class="text-[11px] font-medium text-zinc-400">近期製作紀錄：</span>
              ${customBatches
                .map(
                  (b) => `
                <div class="inline-flex items-center rounded-full border text-xs ${
                  b.batch_id === activeBatch.batch_id
                    ? "border-sky-300 dark:border-sky-700 bg-sky-50 dark:bg-sky-950/60 text-sky-700 dark:text-sky-300 font-semibold"
                    : "border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900 text-zinc-600 dark:text-zinc-400"
                }">
                  <button type="button" class="pl-2.5 pr-1.5 py-1 cursor-pointer" data-select-custom-batch="${b.batch_id}">
                    ${escapeHtml(b.ingredients_input)}
                  </button>
                  <button type="button" class="pr-2 pl-0.5 py-1 opacity-60 hover:text-rose-600 cursor-pointer" data-delete-custom-batch="${b.batch_id}" title="移除紀錄">×</button>
                </div>
              `
                )
                .join("")}
            </div>
          `
          : "";

      resultsHtml = `
        <div class="space-y-3 pt-2">
          ${historyChipsHtml}
          <div class="flex items-center justify-between gap-2 flex-wrap px-3.5 py-2.5 rounded-xl bg-sky-50/70 dark:bg-sky-950/30 border border-sky-200/70 dark:border-sky-900/70 text-xs">
            <div class="flex items-center gap-1.5 flex-wrap">
              <i data-lucide="sparkles" class="w-3.5 h-3.5 text-sky-600 dark:text-sky-400"></i>
              <span class="font-semibold text-zinc-800 dark:text-zinc-200">使用食材：</span>
              ${(activeBatch.ingredients || [])
                .map(
                  (i) =>
                    `<span class="px-2 py-0.5 rounded-md bg-white dark:bg-zinc-900 border border-sky-200/80 dark:border-sky-800 text-sky-700 dark:text-sky-300 font-medium">${escapeHtml(i)}</span>`
                )
                .join("")}
            </div>
            <span class="text-[11px] text-zinc-500">${escapeHtml(activeBatch.servings)} • ${escapeHtml(formatDateTimeShort(activeBatch.created_at))}</span>
          </div>
          <div class="space-y-2.5">${cardsHtml}</div>
        </div>
      `;
    } else {
      resultsHtml = `
        <div class="rounded-xl border border-dashed border-zinc-300 dark:border-zinc-700 p-6 text-center space-y-1.5">
          <i data-lucide="utensils-crossed" class="w-6 h-6 mx-auto text-zinc-400"></i>
          <div class="text-sm font-semibold">新增食材並點擊「依據食材製作食譜」</div>
          <p class="text-xs text-zinc-500 dark:text-zinc-400">系統會依照您勾選的手邊食材，即時研發 3 道含精確克數與火候步驟的家常正餐食譜。</p>
        </div>
      `;
    }

    return `
      <div class="space-y-4">
        <!-- 步驟 1：新增食材至我的食材庫 -->
        <div class="rounded-xl border border-zinc-200/80 dark:border-zinc-800 bg-zinc-50/60 dark:bg-zinc-950/50 p-4 space-y-3.5">
          <form id="add-ingredient-form" class="space-y-2">
            <label for="input-add-ingredient" class="form-label flex items-center justify-between">
              <span>新增手邊食材（可一次輸入多項，以逗號或空白分隔）</span>
              <span class="font-normal text-zinc-400">自動永久保存於冰箱清單</span>
            </label>
            <div class="flex gap-2">
              <input
                type="text"
                id="input-add-ingredient"
                class="ui-input flex-1"
                placeholder="例如：雞腿肉、高麗菜、板豆腐、雞蛋..."
                value="${escapeHtml(addIngredientDraft)}"
                autocomplete="off"
              />
              <button type="submit" class="ui-btn-secondary !h-[38px] !px-3.5">
                <i data-lucide="plus" class="w-4 h-4"></i>
                <span>新增食材</span>
              </button>
            </div>
          </form>

          <!-- 我的食材清單（可點選勾選/取消與刪除） -->
          <div class="space-y-2">
            <div class="flex items-center justify-between gap-2 flex-wrap">
              <span class="text-xs font-semibold text-zinc-700 dark:text-zinc-300">
                我的食材清單（已勾選 <strong class="text-zinc-900 dark:text-white">${selectedIngredients.length}</strong> / ${userIngredients.length} 項）
              </span>
              ${
                userIngredients.length
                  ? `
                <div class="flex items-center gap-2 text-[11px]">
                  <button type="button" class="text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 underline cursor-pointer" id="btn-ing-select-all">全選</button>
                  <button type="button" class="text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 underline cursor-pointer" id="btn-ing-deselect-all">取消全選</button>
                  <button type="button" class="text-rose-500 hover:text-rose-700 underline cursor-pointer" id="btn-ing-clear-all">清空清單</button>
                </div>
              `
                  : ""
              }
            </div>
            <div class="flex flex-wrap gap-1.5">
              ${pantryChipsHtml}
            </div>
          </div>

          ${
            quickAddChipsHtml
              ? `
            <div class="pt-2 border-t border-zinc-200/70 dark:border-zinc-800/80 flex items-center gap-1.5 flex-wrap">
              <span class="text-[11px] text-zinc-400 mr-1">快速加入：</span>
              ${quickAddChipsHtml}
            </div>
          `
              : ""
          }

          <!-- 步驟 2：份量 / 風格與製作食譜 CTA -->
          <div class="pt-3 border-t border-zinc-200/70 dark:border-zinc-800/80 grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-end">
            <div class="sm:col-span-3">
              <label for="select-custom-servings" class="form-label">份量</label>
              <select id="select-custom-servings" class="ui-input">
                ${servingOptions
                  .map(
                    (opt) =>
                      `<option value="${escapeHtml(opt)}" ${opt === servingsDraft ? "selected" : ""}>${escapeHtml(opt)}</option>`
                  )
                  .join("")}
              </select>
            </div>
            <div class="sm:col-span-5">
              <label for="select-custom-preference" class="form-label">料理風格偏好</label>
              <select id="select-custom-preference" class="ui-input">
                ${prefOptions
                  .map(
                    (opt) =>
                      `<option value="${escapeHtml(opt.value)}" ${opt.value === preferenceDraft ? "selected" : ""}>${escapeHtml(opt.label)}</option>`
                  )
                  .join("")}
              </select>
            </div>
            <div class="sm:col-span-4">
              <button type="button" class="ui-btn-primary w-full" id="btn-generate-from-pantry">
                <i data-lucide="wand-sparkles" class="w-4 h-4"></i>
                <span>依據食材製作食譜</span>
              </button>
            </div>
          </div>
        </div>

        ${resultsHtml}
      </div>
    `;
  },

  renderFavoritesListHtml(favorites = [], query = "") {
    const q = String(query || "").trim().toLowerCase();
    const filtered = q
      ? favorites.filter((f) => {
          const r = f.recipe || {};
          const hay = [
            f.title,
            f.category,
            f.source_label,
            r.subtitle,
            ...(r.tags || []),
            ...(r.ingredients || []).map((i) => i.name),
          ]
            .join(" ")
            .toLowerCase();
          return hay.includes(q);
        })
      : favorites;

    if (!favorites.length) {
      return `
        <div class="rounded-xl border border-dashed border-zinc-300 dark:border-zinc-700 p-8 text-center space-y-1.5">
          <i data-lucide="heart" class="w-6 h-6 mx-auto text-rose-400"></i>
          <div class="text-sm font-semibold">尚無永久收藏的食譜</div>
          <p class="text-xs text-zinc-500 dark:text-zinc-400">點擊任何料理的「收藏」愛心按鈕，完整食譜即會永久儲存於此，不受每日 00:00 清空影響。</p>
        </div>
      `;
    }

    if (!filtered.length) {
      return `
        <div class="rounded-xl border border-dashed border-zinc-300 dark:border-zinc-700 p-6 text-center">
          <div class="text-sm font-semibold">找不到符合「${escapeHtml(query)}」的收藏食譜</div>
        </div>
      `;
    }

    return `
      <div class="space-y-2.5">
        ${filtered
          .map((fav, idx) =>
            this.renderRecipeCardHtml(fav.recipe, idx, {
              sourceLabel: fav.source_label,
              isFavoriteView: true,
              savedAt: fav.saved_at,
              favId: fav.fav_id,
            })
          )
          .join("")}
      </div>
    `;
  },

  renderFavoritesHtml(favorites = []) {
    return `
      <div class="space-y-3">
        <div class="rounded-xl border border-rose-200/80 dark:border-rose-900/70 bg-rose-50/60 dark:bg-rose-950/25 p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div class="flex items-start gap-2.5">
            <i data-lucide="bookmark-check" class="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5"></i>
            <div>
              <div class="text-xs font-bold text-rose-900 dark:text-rose-200">永久保存食譜庫（共 ${favorites.length} 道）</div>
              <div class="text-[11px] text-rose-700/80 dark:text-rose-300/80 mt-0.5">儲存後永久保留完整食材、步驟與火候撇步，不隨隔日歷史紀錄重置。</div>
            </div>
          </div>
          ${
            favorites.length > 0
              ? `
              <div class="sm:w-56 shrink-0">
                <input
                  type="search"
                  id="input-fav-search"
                  class="ui-input !h-8 !text-xs"
                  placeholder="搜尋收藏菜名或食材..."
                  value="${escapeHtml(favoriteSearchQuery)}"
                />
              </div>
            `
              : ""
          }
        </div>
        <div id="favorites-list-container">
          ${this.renderFavoritesListHtml(favorites, favoriteSearchQuery)}
        </div>
      </div>
    `;
  },

  renderHistoryHtml(historyBatches = []) {
    if (!historyBatches.length) {
      return `<p class="py-8 text-center text-sm text-zinc-500">今日尚無歷史紀錄。</p>`;
    }

    const timelineHtml = historyBatches
      .map((batch, bIdx) => {
        const createdTime = new Date(batch.created_at).toLocaleTimeString("zh-TW", {
          hour: "2-digit",
          minute: "2-digit",
          hour12: false,
        });
        const sourceLabel = `今日歷史 (${batch.slot_time})`;
        const chipsHtml = (batch.recipes || [])
          .map((r, rIdx) => {
            const favorited = this.isFavorited(r);
            const encodedRecipe = encodeURIComponent(JSON.stringify(r));
            const encodedSource = encodeURIComponent(sourceLabel);
            return `
              <div
                class="rounded-xl border ${favorited ? "border-rose-200 dark:border-rose-900 bg-rose-50/40 dark:bg-rose-950/20" : "border-zinc-200/80 dark:border-zinc-800 bg-zinc-50/60 dark:bg-zinc-950/60"} hover:border-zinc-400 dark:hover:border-zinc-600 p-3 cursor-pointer transition-all flex flex-col justify-between gap-1.5"
                data-recipe-json="${encodedRecipe}"
                data-recipe-source="${encodedSource}"
                role="button"
                tabindex="0"
              >
                <div class="flex items-start justify-between gap-2">
                  <div class="text-xs font-bold text-zinc-900 dark:text-zinc-100 leading-snug">${rIdx + 1}. ${escapeHtml(r.title)}</div>
                  <button
                    type="button"
                    class="shrink-0 p-1 rounded-md hover:bg-rose-100 dark:hover:bg-rose-950 ${favorited ? "text-rose-500" : "text-zinc-400"}"
                    data-toggle-fav-recipe="${encodedRecipe}"
                    data-fav-source="${encodedSource}"
                    title="${favorited ? "已永久收藏（點擊取消）" : "加入我的最愛（永久保留）"}"
                  >
                    <i data-lucide="heart" class="w-3.5 h-3.5 ${favorited ? "fill-current" : ""}"></i>
                  </button>
                </div>
                <div class="flex items-center justify-between text-[11px] text-zinc-500">
                  <span>${escapeHtml(r.prep_time_min)} 分 • ${escapeHtml(r.servings || "2 人份")}</span>
                  <span class="text-orange-600 dark:text-orange-400 font-medium">查看 →</span>
                </div>
              </div>
            `;
          })
          .join("");

        return `
          <div class="border-l-2 border-zinc-200 dark:border-zinc-800 pl-4 space-y-2.5">
            <div class="flex items-center justify-between gap-2 flex-wrap">
              <div class="flex items-center gap-2">
                <span class="px-2.5 py-0.5 rounded-full text-xs font-bold bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 tabular-nums">${escapeHtml(batch.slot_time)}</span>
                ${bIdx === 0 ? `<span class="text-[11px] font-semibold text-emerald-600 dark:text-emerald-400">最新一輪</span>` : ""}
              </div>
              <span class="text-[11px] text-zinc-400 tabular-nums">${escapeHtml(batch.date)} ${escapeHtml(createdTime)}</span>
            </div>
            <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
              ${chipsHtml}
            </div>
          </div>
        `;
      })
      .join("");

    return `
      <div class="space-y-4">
        <div class="flex items-center justify-between gap-2 flex-wrap text-xs text-zinc-500">
          <span>點愛心即可永久儲存至「我的最愛」，不受每日 00:00 清空影響</span>
          ${
            historyBatches.length > 1
              ? `<button type="button" class="ui-btn-secondary !h-7 !text-xs" id="btn-clear-old-history">僅保留最新一輪</button>`
              : ""
          }
        </div>
        <div class="space-y-5 max-h-[540px] overflow-y-auto custom-scrollbar pr-1">${timelineHtml}</div>
      </div>
    `;
  },

  bindRecipeListEvents(scopeEl) {
    if (!scopeEl) return;

    scopeEl.querySelectorAll("[data-toggle-fav-recipe]").forEach((btn) => {
      btn.addEventListener("click", async (e) => {
        e.stopPropagation();
        const raw = btn.getAttribute("data-toggle-fav-recipe");
        const src = btn.getAttribute("data-fav-source");
        if (!raw) return;
        const recipe = JSON.parse(decodeURIComponent(raw));
        const sourceLabel = src ? decodeURIComponent(src) : "自煮正餐推薦";
        await this.toggleFavorite(recipe, sourceLabel);
      });
    });

    scopeEl.querySelectorAll("[data-quick-import-recipe]").forEach((btn) => {
      btn.addEventListener("click", async (e) => {
        e.stopPropagation();
        const raw = btn.getAttribute("data-quick-import-recipe");
        if (!raw) return;
        const recipe = JSON.parse(decodeURIComponent(raw));
        await this.importRecipeToShoppingList(recipe, false, "");
      });
    });

    scopeEl.querySelectorAll("[data-recipe-json]").forEach((card) => {
      card.addEventListener("click", () => {
        const raw = card.getAttribute("data-recipe-json");
        const src = card.getAttribute("data-recipe-source");
        if (!raw) return;
        const recipe = JSON.parse(decodeURIComponent(raw));
        const sourceLabel = src ? decodeURIComponent(src) : "自煮正餐推薦";
        this.openRecipeModal(recipe, sourceLabel);
      });
    });
  },

  bindEvents() {
    currentContainer.querySelectorAll("[data-recipe-tab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        activeTab = btn.getAttribute("data-recipe-tab");
        this.render();
      });
    });

    const genBtn = currentContainer.querySelector("#btn-generate-recipes");
    if (genBtn) {
      genBtn.addEventListener("click", async () => {
        genBtn.disabled = true;
        genBtn.innerHTML = `<i data-lucide="loader-2" class="w-3.5 h-3.5 animate-spin"></i><span>生成中</span>`;
        refreshIcons();
        await this.triggerNewBatch();
      });
    }

    const clearBtn = currentContainer.querySelector("#btn-clear-old-history");
    if (clearBtn) {
      clearBtn.addEventListener("click", async () => {
        const res = await fetch("/api/modules/recipes/cleanup", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ keep_latest: true }),
        });
        const json = await res.json();
        recipesData = json.data;
        this.render();
        showToast("已清理今日早期紀錄（我的最愛已永久保留）");
      });
    }

    // 食材庫：新增食材表單
    const addIngForm = currentContainer.querySelector("#add-ingredient-form");
    const addIngInput = currentContainer.querySelector("#input-add-ingredient");
    if (addIngInput) {
      addIngInput.addEventListener("input", () => {
        addIngredientDraft = addIngInput.value;
      });
    }
    if (addIngForm) {
      addIngForm.addEventListener("submit", async (e) => {
        e.preventDefault();
        const val = addIngInput ? addIngInput.value : addIngredientDraft;
        await this.addUserIngredients(val);
      });
    }

    // 快速加入食材
    currentContainer.querySelectorAll("[data-quick-add-ing]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const ing = btn.getAttribute("data-quick-add-ing");
        await this.addUserIngredients(ing);
      });
    });

    // 勾選 / 刪除食材
    currentContainer.querySelectorAll("[data-toggle-user-ing]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const id = parseInt(btn.getAttribute("data-toggle-user-ing"), 10);
        await this.toggleUserIngredient(id);
      });
    });
    currentContainer.querySelectorAll("[data-delete-user-ing]").forEach((btn) => {
      btn.addEventListener("click", async (e) => {
        e.stopPropagation();
        const id = parseInt(btn.getAttribute("data-delete-user-ing"), 10);
        await this.deleteUserIngredient(id);
      });
    });

    currentContainer.querySelector("#btn-ing-select-all")?.addEventListener("click", () => this.selectAllUserIngredients(true));
    currentContainer.querySelector("#btn-ing-deselect-all")?.addEventListener("click", () => this.selectAllUserIngredients(false));
    currentContainer.querySelector("#btn-ing-clear-all")?.addEventListener("click", () => this.clearUserIngredients());

    // 份量與偏好
    const servSelect = currentContainer.querySelector("#select-custom-servings");
    const prefSelect = currentContainer.querySelector("#select-custom-preference");
    if (servSelect) servSelect.addEventListener("change", () => (servingsDraft = servSelect.value));
    if (prefSelect) prefSelect.addEventListener("change", () => (preferenceDraft = prefSelect.value));

    // 依據食材製作食譜
    const genFromPantryBtn = currentContainer.querySelector("#btn-generate-from-pantry");
    if (genFromPantryBtn) {
      genFromPantryBtn.addEventListener("click", async () => {
        const pendingText = (addIngInput?.value || "").trim();
        if (pendingText) {
          await this.addUserIngredients(pendingText);
        }
        const selectedNames = (recipesData?.user_ingredients || [])
          .filter((i) => i.selected)
          .map((i) => i.name);

        if (!selectedNames.length) {
          showToast("請先新增並勾選至少一項食材");
          return;
        }
        const btnNow = currentContainer.querySelector("#btn-generate-from-pantry");
        if (btnNow) {
          btnNow.disabled = true;
          btnNow.innerHTML = `<i data-lucide="loader-2" class="w-4 h-4 animate-spin"></i><span>製作食譜中...</span>`;
          refreshIcons();
        }
        const ok = await this.generateByIngredients(selectedNames, servingsDraft, preferenceDraft);
        if (!ok) this.render();
      });
    }

    // 切換 / 刪除食材製作紀錄
    currentContainer.querySelectorAll("[data-select-custom-batch]").forEach((btn) => {
      btn.addEventListener("click", () => {
        selectedCustomBatchId = parseInt(btn.getAttribute("data-select-custom-batch"), 10);
        this.render();
      });
    });
    currentContainer.querySelectorAll("[data-delete-custom-batch]").forEach((btn) => {
      btn.addEventListener("click", async (e) => {
        e.stopPropagation();
        const id = parseInt(btn.getAttribute("data-delete-custom-batch"), 10);
        await this.deleteCustomBatch(id);
      });
    });

    // 我的最愛即時搜尋
    const favSearchInput = currentContainer.querySelector("#input-fav-search");
    if (favSearchInput) {
      favSearchInput.addEventListener("input", () => {
        favoriteSearchQuery = favSearchInput.value;
        const listContainer = currentContainer.querySelector("#favorites-list-container");
        if (listContainer) {
          listContainer.innerHTML = this.renderFavoritesListHtml(
            recipesData.favorites || [],
            favoriteSearchQuery
          );
          this.bindRecipeListEvents(listContainer);
          refreshIcons();
        }
      });
    }

    this.bindRecipeListEvents(currentContainer);
  },

  async importRecipeToShoppingList(recipe, includeSeasonings = false, customLocation = "") {
    // 採買地點不預設為全聯：未填時保持空字串
    const loc = String(customLocation || "").trim();
    const res = await fetch("/api/modules/shopping/import-recipe", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        recipe_title: recipe.title,
        ingredients: recipe.ingredients || [],
        include_seasonings: includeSeasonings,
        seasonings: recipe.seasonings || [],
        location: loc,
        urgency: "urgent",
      }),
    });
    const json = await res.json();
    if (json.ok) {
      await widgetRegistry.refreshWidget("shopping");
      const locNote = loc ? ` (@ ${loc})` : "";
      showToast(`已將「${recipe.title}」共 ${json.imported.imported_count} 項食材匯入採買清單${locNote}`);
    }
  },

  async importSingleIngredientToShoppingList(name, amount, recipeTitle, customLocation = "") {
    const loc = String(customLocation || "").trim();
    const res = await fetch("/api/modules/shopping/import-recipe", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        recipe_title: recipeTitle,
        ingredients: [{ name, amount }],
        include_seasonings: false,
        location: loc,
        urgency: "urgent",
      }),
    });
    const json = await res.json();
    if (json.ok) {
      await widgetRegistry.refreshWidget("shopping");
      const locNote = loc ? ` (@ ${loc})` : "";
      showToast(`已將「${name}」加入採買清單${locNote}`);
    }
  },

  syncModalFavoriteButton() {
    const favBtn = document.getElementById("btn-modal-toggle-fav");
    if (!favBtn || !currentModalRecipe) return;
    const favorited = this.isFavorited(currentModalRecipe);
    favBtn.className = favorited
      ? "inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/60 text-rose-600 dark:text-rose-400 text-xs font-semibold transition-all cursor-pointer"
      : "inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-zinc-700 dark:text-zinc-300 text-xs font-semibold transition-all hover:border-rose-300 hover:text-rose-600 cursor-pointer";
    favBtn.innerHTML = `<i data-lucide="heart" class="w-3.5 h-3.5 ${favorited ? "fill-current" : ""}"></i><span>${favorited ? "已永久收藏" : "收藏至我的最愛"}</span>`;
    refreshIcons();
  },

  initModalHandlers() {
    if (modalHandlersBound) return;
    modalHandlersBound = true;

    const modal = document.getElementById("recipe-modal");
    const closeBtn = document.getElementById("btn-close-recipe-modal");
    const modalFavBtn = document.getElementById("btn-modal-toggle-fav");

    if (closeBtn && modal) {
      closeBtn.addEventListener("click", () => modal.classList.add("hidden"));
      modal.addEventListener("click", (e) => {
        if (e.target === modal) modal.classList.add("hidden");
      });
    }

    if (modalFavBtn) {
      modalFavBtn.addEventListener("click", async () => {
        if (!currentModalRecipe) return;
        await this.toggleFavorite(currentModalRecipe, currentModalSourceLabel);
      });
    }
  },

  openRecipeModal(recipe, sourceLabel = "自煮正餐推薦") {
    const modal = document.getElementById("recipe-modal");
    if (!modal) return;

    currentModalRecipe = recipe;
    currentModalSourceLabel = sourceLabel || "自煮正餐推薦";

    document.getElementById("recipe-modal-category").textContent = recipe.category || "家常自煮正餐";
    document.getElementById("recipe-modal-title").textContent = recipe.title;
    document.getElementById("recipe-modal-subtitle").textContent = recipe.subtitle || "";
    this.syncModalFavoriteButton();

    const ingredientsHtml = (recipe.ingredients || [])
      .map(
        (i) => `
        <div class="flex items-center justify-between gap-2 py-2 border-b border-dashed border-zinc-200 dark:border-zinc-800 last:border-b-0 text-xs">
          <span class="text-zinc-700 dark:text-zinc-300">${escapeHtml(i.name)}</span>
          <div class="flex items-center gap-2 shrink-0">
            <span class="font-semibold text-zinc-900 dark:text-zinc-100">${escapeHtml(i.amount)}</span>
            <button
              type="button"
              class="px-2 py-0.5 rounded-md border border-zinc-200 dark:border-zinc-700 hover:bg-zinc-100 dark:hover:bg-zinc-800 text-[11px] font-medium cursor-pointer"
              data-single-ing-name="${encodeURIComponent(i.name)}"
              data-single-ing-amt="${encodeURIComponent(i.amount)}"
            >+採買</button>
          </div>
        </div>
      `
      )
      .join("");

    const seasoningsHtml = (recipe.seasonings || [])
      .map(
        (s) => `
        <div class="flex items-center justify-between gap-2 py-2 border-b border-dashed border-zinc-200 dark:border-zinc-800 last:border-b-0 text-xs">
          <span class="text-zinc-700 dark:text-zinc-300">${escapeHtml(s.name)}</span>
          <div class="flex items-center gap-2 shrink-0">
            <span class="font-semibold text-zinc-900 dark:text-zinc-100">${escapeHtml(s.amount)}</span>
            <button
              type="button"
              class="px-2 py-0.5 rounded-md border border-zinc-200 dark:border-zinc-700 hover:bg-zinc-100 dark:hover:bg-zinc-800 text-[11px] font-medium cursor-pointer"
              data-single-ing-name="${encodeURIComponent(s.name)}"
              data-single-ing-amt="${encodeURIComponent(s.amount)}"
            >+採買</button>
          </div>
        </div>
      `
      )
      .join("");

    const stepsHtml = (recipe.steps || [])
      .map(
        (step, idx) => `
        <div class="flex items-start gap-3 text-sm leading-relaxed text-zinc-700 dark:text-zinc-300">
          <span class="w-6 h-6 rounded-full bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 text-xs font-bold flex items-center justify-center shrink-0 mt-0.5">${idx + 1}</span>
          <div>${escapeHtml(step)}</div>
        </div>
      `
      )
      .join("");

    const matchedBannerHtml =
      recipe.matched_ingredients && recipe.matched_ingredients.length
        ? `
          <div class="rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200/80 dark:border-emerald-900 px-4 py-2.5 text-xs text-emerald-800 dark:text-emerald-300 flex items-center gap-2">
            <i data-lucide="check-circle-2" class="w-4 h-4 shrink-0"></i>
            <span><strong>使用指定食材：</strong>${escapeHtml(recipe.matched_ingredients.join("、"))}</span>
          </div>
        `
        : "";

    const modalBody = document.getElementById("recipe-modal-body");
    modalBody.innerHTML = `
      ${matchedBannerHtml}
      <div class="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-center">
        <div class="rounded-xl bg-zinc-50 dark:bg-zinc-950 border border-zinc-200/80 dark:border-zinc-800 p-3">
          <div class="text-[11px] text-zinc-500">烹飪時間</div>
          <div class="text-sm font-bold mt-0.5 tabular-nums">${escapeHtml(recipe.prep_time_min)} 分鐘</div>
        </div>
        <div class="rounded-xl bg-zinc-50 dark:bg-zinc-950 border border-zinc-200/80 dark:border-zinc-800 p-3">
          <div class="text-[11px] text-zinc-500">建議份量</div>
          <div class="text-sm font-bold mt-0.5">${escapeHtml(recipe.servings || "2 人份")}</div>
        </div>
        <div class="rounded-xl bg-zinc-50 dark:bg-zinc-950 border border-zinc-200/80 dark:border-zinc-800 p-3">
          <div class="text-[11px] text-zinc-500">難易度</div>
          <div class="text-sm font-bold mt-0.5">${escapeHtml(recipe.difficulty || "簡單")}</div>
        </div>
        <div class="rounded-xl bg-zinc-50 dark:bg-zinc-950 border border-zinc-200/80 dark:border-zinc-800 p-3">
          <div class="text-[11px] text-zinc-500">預估熱量</div>
          <div class="text-sm font-bold mt-0.5 tabular-nums">${escapeHtml(recipe.calories_per_serving || "350 kcal")}</div>
        </div>
      </div>

      <!-- 一鍵匯入智慧採買清單（採買地點不預設為全聯） -->
      <div class="rounded-xl bg-zinc-50 dark:bg-zinc-950 border border-zinc-200/80 dark:border-zinc-800 p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div class="flex items-center gap-2 flex-wrap">
          <i data-lucide="shopping-bag" class="w-4 h-4 text-zinc-600 dark:text-zinc-400"></i>
          <span class="text-xs font-bold">匯入採買清單</span>
          <input
            type="text"
            id="modal-recipe-import-loc"
            class="ui-input !w-40 !h-8 !text-xs"
            list="shopping-locations-datalist"
            value=""
            placeholder="採買地點（選填）"
          />
        </div>
        <div class="flex items-center gap-2 flex-wrap">
          <button type="button" class="ui-btn-primary !h-8 !text-xs" id="btn-modal-import-ings">
            匯入全部食材 (${(recipe.ingredients || []).length})
          </button>
          <button type="button" class="ui-btn-secondary !h-8 !text-xs" id="btn-modal-import-all">
            + 含調味料
          </button>
        </div>
      </div>

      <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div class="rounded-xl border border-zinc-200/80 dark:border-zinc-800 p-4">
          <h4 class="text-xs font-bold uppercase tracking-wider text-zinc-500 mb-2">精確食材清單</h4>
          ${ingredientsHtml}
        </div>
        <div class="rounded-xl border border-zinc-200/80 dark:border-zinc-800 p-4">
          <h4 class="text-xs font-bold uppercase tracking-wider text-zinc-500 mb-2">調味料清單</h4>
          ${seasoningsHtml}
        </div>
      </div>

      <div class="space-y-3">
        <h4 class="text-xs font-bold uppercase tracking-wider text-zinc-500">烹飪步驟</h4>
        <div class="space-y-2.5">${stepsHtml}</div>
      </div>

      <div class="rounded-xl bg-amber-50/80 dark:bg-amber-950/30 border border-amber-200/80 dark:border-amber-900 p-4 text-xs leading-relaxed text-amber-900 dark:text-amber-200">
        <div class="font-bold mb-1 flex items-center gap-1.5">
          <i data-lucide="flame" class="w-3.5 h-3.5"></i>
          <span>主廚火候小撇步</span>
        </div>
        ${escapeHtml(recipe.fire_tips || "維持中大火快炒，起鍋前點少許香油即可上桌。")}
      </div>
    `;

    const locInputEl = modalBody.querySelector("#modal-recipe-import-loc");
    const importIngsBtn = modalBody.querySelector("#btn-modal-import-ings");
    const importAllBtn = modalBody.querySelector("#btn-modal-import-all");

    if (importIngsBtn) {
      importIngsBtn.addEventListener("click", async () => {
        const loc = (locInputEl?.value || "").trim();
        await this.importRecipeToShoppingList(recipe, false, loc);
      });
    }
    if (importAllBtn) {
      importAllBtn.addEventListener("click", async () => {
        const loc = (locInputEl?.value || "").trim();
        await this.importRecipeToShoppingList(recipe, true, loc);
      });
    }

    modalBody.querySelectorAll("[data-single-ing-name]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const loc = (locInputEl?.value || "").trim();
        const ingName = decodeURIComponent(btn.getAttribute("data-single-ing-name"));
        const ingAmt = decodeURIComponent(btn.getAttribute("data-single-ing-amt"));
        await this.importSingleIngredientToShoppingList(ingName, ingAmt, recipe.title, loc);
      });
    });

    modal.classList.remove("hidden");
    refreshIcons();
  },
};
