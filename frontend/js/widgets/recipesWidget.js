/**
 * 模組 3：每兩小時自煮正餐與三菜一湯 UI 元件（Tailwind CSS + Lucide Icons）
 * - 每 2 小時自動推薦 4 菜 1 湯，並提供下拉式推薦類型切換（均衡 4菜1湯 / 暖胃湯品 / 家常下飯菜）
 * - 「每日三菜一湯」：整體四道食譜、統合備料清單、省時平行備菜與開火順序，支援永久收藏整套
 * - 「從我的最愛組合三菜一湯」：勾選最愛料理或一鍵智慧配對，不足自動補齊並規劃備菜動線
 * - 「食材製譜」：個人手邊食材庫 + 支援純湯品風格下拉選單
 * - 匯入食材至採買清單時絕不預設為「全聯」
 */
import { showToast, widgetRegistry, refreshIcons } from "../core/widgetRegistry.js";

let currentContainer = null;
let recipesData = null;
let activeTab = "latest"; // 'latest' | 'mealset' | 'custom_recipe' | 'ingredients' | 'favorites' | 'history'
let latestModeDraft = "balanced"; // 'balanced' | 'soup' | 'dishes'
let mealSetSubTab = "daily"; // 'daily' | 'from_favorites'
let mealSetServingsDraft = "2-3 人份";
let favBuilderSelectedKeys = [];
let favBuilderAutoFill = true;
let favBuilderSearchQuery = "";
let selectedCustomMealSetId = null;

let selectedCustomBatchId = null;
let addIngredientDraft = "";
let servingsDraft = "2 人份";
let preferenceDraft = "";
let favoriteSearchQuery = "";
let favoriteFilterType = "all"; // 'all' | 'meal_sets' | 'custom' | 'dishes' | 'soups'
let historySearchQuery = "";

// 自訂食譜填寫、影片連結自動產譜、自動判斷菜名、流程修飾與採買匯入狀態
let customRecipeSubMode = "video"; // 'video' | 'text'
let videoUrlDraft = "";
let videoExtraNotesDraft = "";
let videoExecutionMode = "auto"; // 'auto' | 'gemini_task' | 'gemini_chat'
let videoAutoFavorite = true;
let isSubmittingVideoRecipe = false;
let activeVideoTask = null;
let videoTaskPollTimer = null;

let customRecipeTitleDraft = "";
let customRecipeIngredientsDraft = "";
let customRecipeRawDraft = "";
let customRecipeServingsDraft = "2 人份";
let customRecipeDishTypeHint = "auto"; // 'auto' | 'dish' | 'veg' | 'soup'
let customRecipePolishEnabled = true;
let customRecipeParsed = null; // { recipe, auto_named, suggested_titles, polished, polish_notes, source, auto_favorited, resolved_mode, mode_reason }
let customRecipeCheckedIngs = new Set();
let customRecipeIncludeSeasonings = false;
let customRecipeShopLocation = "";
let customRecipeShopUrgency = "urgent";
let isParsingCustomRecipe = false;
let isSavingCustomRecipe = false;

function detectClientVideoHint(urlText, requestedMode = "auto", extraNotes = "") {
  const raw = String(urlText || "").trim();
  if (!raw) return null;
  const lower = raw.toLowerCase();
  let platform = "web";
  let platformLabel = "食譜網頁／影片";
  if (lower.includes("youtube.com/shorts/")) {
    platform = "youtube";
    platformLabel = "YouTube Shorts";
  } else if (lower.includes("youtube.com") || lower.includes("youtu.be")) {
    platform = "youtube";
    platformLabel = "YouTube 影片";
  } else if (lower.includes("instagram.com/reel") || lower.includes("instagr.am/reel")) {
    platform = "instagram";
    platformLabel = "Instagram Reels";
  } else if (lower.includes("instagram.com") || lower.includes("instagr.am")) {
    platform = "instagram";
    platformLabel = "Instagram 貼文";
  }

  const notesLen = String(extraNotes || "").trim().length;
  let resolved = "gemini_task";
  let summary = "預設 Gemini 背景任務深度解析";
  if (requestedMode === "gemini_task") {
    resolved = "gemini_task";
    summary = "指定使用 Gemini 背景任務執行";
  } else if (requestedMode === "gemini_chat") {
    resolved = "gemini_chat";
    summary = "指定使用 Gemini 直接對話執行";
  } else if (platform === "youtube") {
    resolved = "gemini_chat";
    summary = "智慧判斷：YouTube 支援原生讀片，改用 Gemini 直接對話";
  } else if (notesLen >= 50) {
    resolved = "gemini_chat";
    summary = "智慧判斷：已附完整文案，改用 Gemini 直接對話";
  } else {
    resolved = "gemini_task";
    summary = "智慧判斷：預設以 Gemini 背景任務檢索並產出食譜";
  }
  return { platform, platformLabel, resolved, summary };
}

const CUSTOM_RECIPE_EXAMPLES = [
  {
    label: "範例：隨手筆記家常菜",
    title: "",
    ingredients: "豬五花 200克、豆干 3片、芹菜 1把、蒜頭 3瓣、辣椒半根",
    raw: "五花肉切片直接乾鍋中小火逼出豬油，再放豆干條煎到微微起泡，丟蒜片爆香，沿鍋邊倒醬油 1.5大匙、米酒 1大匙跟半茶匙糖炒香，最後放芹菜段大火快炒20秒起鍋",
    dishType: "auto",
  },
  {
    label: "範例：簡易暖胃湯品",
    title: "",
    ingredients: "去骨雞腿肉 250g、白蘿蔔半條、老薑 5片、香菇 4朵",
    raw: "白蘿蔔切塊、雞腿切塊先汆燙去血水。湯鍋裝 800ml 清水放薑片跟白蘿蔔煮滾，加入雞腿肉跟香菇中小火燉 15 分鐘，起鍋前加鹽巴跟米酒調味。",
    dishType: "soup",
  },
];

let currentModalRecipe = null;
let currentModalSourceLabel = "";
let currentModalMealSet = null;
let currentModalMealSetSource = "";
let mealSetModalTab = "prep"; // 'prep' | 'dishes' | 'shopping'
let mealSetModalDishIdx = 0; // 0..3 or -1 for all
let modalHandlersBound = false;

const QUICK_INGREDIENTS = [
  "雞腿肉",
  "豬五花",
  "排骨",
  "牛肉片",
  "雞蛋",
  "豆腐",
  "蝦仁",
  "高麗菜",
  "白蘿蔔",
  "番茄",
  "杏鮑菇",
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

function isSoupRecipe(recipe) {
  if (!recipe || typeof recipe !== "object") return false;
  if (String(recipe.dish_type || "").toLowerCase() === "soup") return true;
  const cat = String(recipe.category || "");
  const title = String(recipe.title || "");
  const tags = (recipe.tags || []).join(" ");
  return cat.includes("湯") || tags.includes("湯品") || title.endsWith("湯") || title.endsWith("羹");
}

function roleBadgeStyle(role) {
  switch (role) {
    case "主菜":
      return "bg-amber-100 text-amber-800 dark:bg-amber-950/80 dark:text-amber-300 border-amber-200/80 dark:border-amber-800/70";
    case "配菜":
      return "bg-sky-100 text-sky-800 dark:bg-sky-950/80 dark:text-sky-300 border-sky-200/80 dark:border-sky-800/70";
    case "時蔬":
      return "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/80 dark:text-emerald-300 border-emerald-200/80 dark:border-emerald-800/70";
    case "湯品":
      return "bg-teal-100 text-teal-800 dark:bg-teal-950/80 dark:text-teal-300 border-teal-200/80 dark:border-teal-800/70";
    default:
      return "bg-zinc-100 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300 border-zinc-200 dark:border-zinc-700";
  }
}

export const RecipesWidget = {
  id: "recipes",
  name: "自煮正餐與三菜一湯",
  description: "每 2 小時 4 菜 1 湯推薦、每日三菜一湯與平行備菜順序、從我的最愛組套餐、食材製譜與永久收藏",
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
    this.pruneDeletedSelectedFavorites();
    this.syncActiveVideoTaskFromDashboard();
    this.render();
  },

  pruneDeletedSelectedFavorites() {
    const validKeys = new Set(recipesData?.favorite_keys || []);
    favBuilderSelectedKeys = favBuilderSelectedKeys.filter((k) => validKeys.has(k));
  },

  isFavorited(recipe) {
    const key = String(recipe?.title || "").trim();
    if (!key) return false;
    return (recipesData?.favorite_keys || []).includes(key);
  },

  isMealSetFavorited(mealSet) {
    const key = String(mealSet?.set_key || "").trim();
    if (!key) return false;
    return (recipesData?.favorite_meal_set_keys || []).includes(key);
  },

  async triggerNewBatch(mode = latestModeDraft) {
    latestModeDraft = mode || "balanced";
    const res = await fetch("/api/modules/recipes/generate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode: latestModeDraft }),
    });
    recipesData = await res.json();
    activeTab = "latest";
    this.render();
    const labelMap = {
      balanced: "新一輪 4 菜 1 湯家常正餐",
      soup: "新一輪 5 道暖胃家常湯品",
      dishes: "新一輪 5 道下飯家常菜",
    };
    showToast(`已生成${labelMap[latestModeDraft] || "新一輪家常正餐"}`);
  },

  async regenerateDailyMealSet() {
    const res = await fetch("/api/modules/recipes/meal-set/generate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ servings: mealSetServingsDraft }),
    });
    const json = await res.json();
    if (!json.ok) {
      showToast(json.error || "重新生成三菜一湯失敗");
      return;
    }
    recipesData = json.data;
    activeTab = "mealset";
    mealSetSubTab = "daily";
    this.render();
    showToast(`已換一套今日三菜一湯：${json.meal_set?.title || ""}`);
  },

  async buildMealSetFromFavorites(useSmartAutoPick = false) {
    const favs = recipesData?.favorites || [];
    if (!favs.length) {
      showToast("請先在推薦料理中收藏至少 1 道至「我的最愛」");
      return false;
    }
    const keysToSend = useSmartAutoPick ? [] : [...favBuilderSelectedKeys];
    if (!useSmartAutoPick && !keysToSend.length) {
      showToast("請先勾選至少 1 道最愛料理，或點擊「智慧配對」");
      return false;
    }

    const res = await fetch("/api/modules/recipes/meal-set/from-favorites", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        favorite_keys: keysToSend,
        servings: mealSetServingsDraft,
        auto_fill: favBuilderAutoFill,
      }),
    });
    const json = await res.json();
    if (!json.ok) {
      showToast(json.error || "製作三菜一湯失敗");
      return false;
    }
    recipesData = json.data;
    selectedCustomMealSetId = json.meal_set?.set_id || null;
    activeTab = "mealset";
    mealSetSubTab = "from_favorites";
    this.render();
    showToast(`已組合三菜一湯：${json.meal_set?.title || ""}`);
    return true;
  },

  async deleteCustomMealSet(setId) {
    const res = await fetch("/api/modules/recipes/meal-set/custom/delete", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ set_id: setId }),
    });
    const json = await res.json();
    if (json.ok) {
      recipesData = json.data;
      if (selectedCustomMealSetId === setId) {
        selectedCustomMealSetId = recipesData.latest_favorite_meal_set?.set_id || null;
      }
      this.render();
      showToast("已刪除該筆組合紀錄");
    }
  },

  async toggleFavoriteMealSet(mealSet, sourceLabel = "") {
    if (!mealSet) return;
    const res = await fetch("/api/modules/recipes/meal-set/favorites/toggle", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        meal_set: mealSet,
        source_label: sourceLabel || (mealSet.source_mode === "from_favorites" ? "從最愛組合三菜一湯" : "每日三菜一湯"),
      }),
    });
    const json = await res.json();
    if (!json.ok) {
      showToast(`收藏套餐失敗：${json.error || "請稍後再試"}`);
      return;
    }
    recipesData = json.data;
    this.render();
    this.syncMealSetModalFavButton();
    if (json.favorited) {
      showToast(`已將三菜一湯「${mealSet.title}」永久收藏至我的最愛`);
    } else {
      showToast(`已從我的最愛移除套餐「${mealSet.title}」`);
    }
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
    this.pruneDeletedSelectedFavorites();
    this.render();
    this.syncModalFavoriteButton();
    if (currentModalMealSet && !document.getElementById("meal-set-modal")?.classList.contains("hidden")) {
      this.renderMealSetModalBody();
    }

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

  stopVideoTaskPolling() {
    if (videoTaskPollTimer) {
      clearTimeout(videoTaskPollTimer);
      videoTaskPollTimer = null;
    }
  },

  syncActiveVideoTaskFromDashboard() {
    const tasks = recipesData?.video_recipe_tasks || [];
    const running = tasks.find((t) => t.status === "queued" || t.status === "running");
    if (running) {
      activeVideoTask = running;
      if (!videoTaskPollTimer) {
        this.startVideoTaskPolling(running.task_id);
      }
    }
  },

  startVideoTaskPolling(taskId) {
    this.stopVideoTaskPolling();
    if (!taskId) return;
    const poll = async () => {
      try {
        const res = await fetch(
          `/api/modules/recipes/custom-recipe/video-tasks/status?task_id=${encodeURIComponent(taskId)}`
        );
        const json = await res.json().catch(() => ({}));
        if (!res.ok || !json.ok || !json.task) {
          this.stopVideoTaskPolling();
          return;
        }
        activeVideoTask = json.task;
        if (json.data) {
          recipesData = json.data;
        }
        if (json.task.status === "completed") {
          this.stopVideoTaskPolling();
          if (json.task.parsed && json.task.parsed.recipe) {
            customRecipeParsed = json.task.parsed;
            customRecipeCheckedIngs = new Set(
              (json.task.parsed.recipe.ingredients || []).map((_, idx) => idx)
            );
          }
          this.render();
          const recTitle = json.task.recipe?.title || "影片食譜";
          showToast(
            json.task.favorited
              ? `🎬 Gemini 背景任務完成！「${recTitle}」已整理並自動加入我的最愛 ❤️`
              : `🎬 Gemini 背景任務完成！已整理「${recTitle}」食譜`,
            5000
          );
          return;
        }
        if (json.task.status === "failed") {
          this.stopVideoTaskPolling();
          this.render();
          showToast(json.task.error_message || "影片解析任務失敗，請再試一次", 6000);
          return;
        }
        this.render();
        videoTaskPollTimer = setTimeout(poll, 2500);
      } catch {
        videoTaskPollTimer = setTimeout(poll, 3500);
      }
    };
    videoTaskPollTimer = setTimeout(poll, 2000);
  },

  async submitVideoRecipeImport() {
    const urlStr = String(videoUrlDraft || "").trim();
    if (!urlStr) {
      showToast("請先貼上 YouTube 或 Instagram 影片連結");
      return false;
    }
    isSubmittingVideoRecipe = true;
    activeVideoTask = null;
    this.stopVideoTaskPolling();
    this.render();
    try {
      const res = await fetch("/api/modules/recipes/custom-recipe/from-video", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          url: urlStr,
          extra_notes: videoExtraNotesDraft,
          servings: customRecipeServingsDraft,
          dish_type_hint: customRecipeDishTypeHint,
          execution_mode: videoExecutionMode,
          auto_favorite: videoAutoFavorite,
        }),
      });
      const json = await res.json().catch(() => ({}));
      isSubmittingVideoRecipe = false;
      if (res.status === 404) {
        this.render();
        showToast(
          "找不到影片產譜 API（後端服務需重啟載入新版程式，請執行 docker restart kent-no-playground）",
          6000
        );
        return false;
      }
      if (!res.ok || !json.ok) {
        if (json.task) activeVideoTask = json.task;
        this.render();
        showToast(json.error || "解析影片連結失敗，請確認連結後再試", 6000);
        return false;
      }

      activeVideoTask = json.task || null;
      if (json.async && json.task?.task_id) {
        // Gemini 背景任務模式：立即顯示進度並開始輪詢
        await this.loadData();
        activeVideoTask = json.task;
        this.startVideoTaskPolling(json.task.task_id);
        this.render();
        showToast("🤖 已啟動 Gemini 背景任務，完成後將自動整理並加入我的最愛！");
        return true;
      }

      // Gemini 直接對話模式：已同步完成並自動加入最愛
      if (json.data) {
        recipesData = json.data;
      }
      if (json.parsed && json.parsed.recipe) {
        customRecipeParsed = json.parsed;
        customRecipeCheckedIngs = new Set(
          (json.parsed.recipe.ingredients || []).map((_, idx) => idx)
        );
      }
      this.render();
      const title = json.parsed?.recipe?.title || "影片食譜";
      showToast(
        json.favorited
          ? `⚡ 已透過 Gemini 對話產出「${title}」並自動加入我的最愛 ❤️`
          : `⚡ 已透過 Gemini 對話產出「${title}」食譜！`,
        5000
      );
      return true;
    } catch {
      isSubmittingVideoRecipe = false;
      this.render();
      showToast("解析影片連結時發生連線異常，請稍後再試");
      return false;
    }
  },

  async deleteVideoRecipeTask(taskId) {
    if (!taskId) return;
    const res = await fetch("/api/modules/recipes/custom-recipe/video-tasks/delete", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ task_id: taskId }),
    });
    const json = await res.json().catch(() => ({}));
    if (json.ok) {
      if (activeVideoTask?.task_id === taskId) {
        this.stopVideoTaskPolling();
        activeVideoTask = null;
      }
      if (json.data) recipesData = json.data;
      this.render();
      showToast("已刪除該筆影片任務紀錄");
    }
  },

  resetCustomRecipeEditor() {
    videoUrlDraft = "";
    videoExtraNotesDraft = "";
    activeVideoTask = null;
    this.stopVideoTaskPolling();
    customRecipeTitleDraft = "";
    customRecipeIngredientsDraft = "";
    customRecipeRawDraft = "";
    customRecipeServingsDraft = "2 人份";
    customRecipeDishTypeHint = "auto";
    customRecipePolishEnabled = true;
    customRecipeParsed = null;
    customRecipeCheckedIngs = new Set();
    customRecipeIncludeSeasonings = false;
    customRecipeShopLocation = "";
    customRecipeShopUrgency = "urgent";
    this.render();
  },

  loadRecipeIntoCustomEditor(recipe) {
    if (!recipe || typeof recipe !== "object") return;
    const cloned = JSON.parse(JSON.stringify(recipe));
    customRecipeTitleDraft = cloned.title || "";
    customRecipeServingsDraft = cloned.servings || "2 人份";
    customRecipeDishTypeHint = cloned.dish_type || "auto";
    customRecipeIngredientsDraft = (cloned.ingredients || [])
      .map((i) => `${i.name}${i.amount && i.amount !== "適量" ? ` ${i.amount}` : ""}`)
      .join("、");
    customRecipeRawDraft = (cloned.steps || []).map((s, idx) => `${idx + 1}. ${s}`).join("\n");
    if (cloned.source_url) {
      videoUrlDraft = cloned.source_url;
      customRecipeSubMode = "video";
    } else {
      customRecipeSubMode = "text";
    }
    customRecipeParsed = {
      recipe: cloned,
      auto_named: false,
      suggested_titles: [cloned.title].filter(Boolean),
      polished: false,
      polish_notes: ["已載入此食譜至自訂編輯器，可微調菜名、食材或步驟後再次儲存或加入採買清單"],
      source: cloned.source_url ? "載入既有影片收藏食譜" : "載入既有收藏食譜",
      auto_favorited: this.isFavorited(cloned),
    };
    customRecipeCheckedIngs = new Set((cloned.ingredients || []).map((_, idx) => idx));
    activeTab = "custom_recipe";
    this.render();
  },

  async parseCustomRecipe() {
    const raw = String(customRecipeRawDraft || "").trim();
    const ings = String(customRecipeIngredientsDraft || "").trim();
    if (!raw && !ings) {
      showToast("請輸入食譜做法或食材內容");
      return false;
    }
    isParsingCustomRecipe = true;
    this.render();
    try {
      const res = await fetch("/api/modules/recipes/custom-recipe/parse", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: customRecipeTitleDraft,
          ingredients_text: ings,
          raw_text: raw,
          servings: customRecipeServingsDraft,
          dish_type_hint: customRecipeDishTypeHint,
          polish_steps: customRecipePolishEnabled,
        }),
      });
      const json = await res.json().catch(() => ({}));
      isParsingCustomRecipe = false;
      if (res.status === 404) {
        this.render();
        showToast("找不到自訂食譜 API（後端服務需重啟載入新版程式，請執行 docker restart kent-no-playground）", 6000);
        return false;
      }
      if (!res.ok || !json.ok) {
        this.render();
        showToast(json.error || "解析食譜失敗，請稍後再試");
        return false;
      }
      customRecipeParsed = json;
      customRecipeCheckedIngs = new Set((json.recipe?.ingredients || []).map((_, idx) => idx));
      this.render();
      showToast(
        json.auto_named
          ? `已自動判斷菜名「${json.recipe.title}」並整理食譜完成！`
          : `已完成「${json.recipe.title}」食譜整理！`
      );
      return true;
    } catch {
      isParsingCustomRecipe = false;
      this.render();
      showToast("整理食譜時發生連線異常");
      return false;
    }
  },

  getSelectedCustomIngredients() {
    const ings = customRecipeParsed?.recipe?.ingredients || [];
    return ings.filter((item, idx) => customRecipeCheckedIngs.has(idx) && String(item?.name || "").trim());
  },

  async saveCustomRecipe({ addToShopping = false } = {}) {
    if (!customRecipeParsed?.recipe) {
      showToast("請先透過影片連結產出或整理食譜");
      return false;
    }
    const recipe = customRecipeParsed.recipe;
    const titleClean = String(recipe.title || "").trim();
    if (!titleClean) {
      showToast("請填寫菜名後再收藏");
      return false;
    }
    const selectedIngs = this.getSelectedCustomIngredients();
    if (addToShopping && !selectedIngs.length && !customRecipeIncludeSeasonings) {
      showToast("請至少勾選一項要加入採買清單的食材");
      return false;
    }

    const platformLabel =
      recipe.source_platform === "youtube"
        ? "YouTube"
        : recipe.source_platform === "instagram"
        ? "Instagram"
        : recipe.source_url
        ? "影片"
        : "";
    const saveSourceLabel = platformLabel ? `影片自訂食譜 · ${platformLabel}` : "自訂食譜";

    isSavingCustomRecipe = true;
    this.render();
    try {
      const res = await fetch("/api/modules/recipes/custom-recipe/save", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          recipe: {
            ...recipe,
            title: titleClean,
            ingredients: (recipe.ingredients || []).filter((i) => String(i?.name || "").trim()),
            seasonings: (recipe.seasonings || []).filter((s) => String(s?.name || "").trim()),
            steps: (recipe.steps || []).filter((s) => String(s || "").trim()),
            is_custom: true,
          },
          source_label: saveSourceLabel,
          add_to_shopping: addToShopping,
          selected_ingredients: selectedIngs,
          include_seasonings: customRecipeIncludeSeasonings,
          location: customRecipeShopLocation,
          urgency: customRecipeShopUrgency,
        }),
      });
      const json = await res.json().catch(() => ({}));
      isSavingCustomRecipe = false;
      if (res.status === 404) {
        this.render();
        showToast("找不到儲存食譜 API（後端服務需重啟載入新版程式，請執行 docker restart kent-no-playground）", 6000);
        return false;
      }
      if (!res.ok || !json.ok) {
        this.render();
        showToast(json.error || "儲存自訂食譜失敗");
        return false;
      }
      recipesData = json.data;
      if (addToShopping) {
        await widgetRegistry.refreshWidget("shopping");
      }
      this.render();
      if (addToShopping) {
        const impCnt = json.imported?.imported_count ?? selectedIngs.length;
        showToast(`已收藏「${titleClean}」至我的最愛，並將 ${impCnt} 項食材加入採買清單！`);
      } else {
        showToast(
          json.result?.updated
            ? `已更新我的最愛中的自訂食譜「${titleClean}」`
            : `已將自訂食譜「${titleClean}」永久加入我的最愛！`
        );
      }
      return true;
    } catch {
      isSavingCustomRecipe = false;
      this.render();
      showToast("儲存自訂食譜時發生連線異常");
      return false;
    }
  },

  async importCustomRecipeIngredientsOnly() {
    if (!customRecipeParsed?.recipe) return;
    const recipe = customRecipeParsed.recipe;
    const selectedIngs = this.getSelectedCustomIngredients();
    const seas = customRecipeIncludeSeasonings ? (recipe.seasonings || []).filter((s) => String(s?.name || "").trim()) : [];
    if (!selectedIngs.length && !seas.length) {
      showToast("請至少勾選一項要加入採買清單的食材");
      return;
    }
    const loc = String(customRecipeShopLocation || "").trim();
    const res = await fetch("/api/modules/shopping/import-recipe", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        recipe_title: recipe.title || "自訂食譜",
        ingredients: selectedIngs,
        include_seasonings: customRecipeIncludeSeasonings,
        seasonings: seas,
        location: loc,
        urgency: customRecipeShopUrgency || "urgent",
      }),
    });
    const json = await res.json();
    if (json.ok) {
      await widgetRegistry.refreshWidget("shopping");
      const locNote = loc ? ` (@ ${loc})` : "";
      showToast(`已將自訂食譜「${recipe.title}」共 ${json.imported.imported_count} 項食材加入採買清單${locNote}`);
    } else {
      showToast(json.error || "加入採買清單失敗");
    }
  },

  render() {
    if (!currentContainer || !recipesData) return;
    window.dispatchEvent(
      new CustomEvent("dashboard:widget-data", {
        detail: { id: "recipes", data: recipesData },
      })
    );
    const latest = recipesData.latest;
    const history = recipesData.history || [];
    const favorites = recipesData.favorites || [];
    const favoriteMealSets = recipesData.favorite_meal_sets || [];
    const totalFavCount = favorites.length + favoriteMealSets.length;
    const customBatches = recipesData.custom_batches || [];
    const userIngredients = recipesData.user_ingredients || [];

    let tabContentHtml = "";
    if (activeTab === "latest") {
      tabContentHtml = this.renderLatestHtml(latest);
    } else if (activeTab === "mealset") {
      tabContentHtml = this.renderMealSetTabHtml();
    } else if (activeTab === "custom_recipe") {
      tabContentHtml = this.renderCustomRecipeTabHtml();
    } else if (activeTab === "ingredients") {
      tabContentHtml = this.renderIngredientsWorkbenchHtml(userIngredients, customBatches);
    } else if (activeTab === "favorites") {
      tabContentHtml = this.renderFavoritesHtml(favorites, favoriteMealSets);
    } else {
      tabContentHtml = this.renderHistoryHtml(history);
    }

    // 卡片右上角動作依目前分頁保持精簡單一 CTA，避免版面擁擠
    let headerActionHtml = `
      <button type="button" class="ui-btn-primary !h-8 !px-3" id="btn-generate-recipes">
        <i data-lucide="sparkles" class="w-3.5 h-3.5"></i>
        <span>換新一輪</span>
      </button>
    `;
    if (activeTab === "mealset") {
      headerActionHtml =
        mealSetSubTab === "daily"
          ? `<button type="button" class="ui-btn-primary !h-8 !px-3" id="btn-header-regen-mealset">
               <i data-lucide="refresh-cw" class="w-3.5 h-3.5"></i>
               <span>換一套</span>
             </button>`
          : `<button type="button" class="ui-btn-secondary !h-8 !px-3" id="btn-header-smart-fav-set">
               <i data-lucide="wand-sparkles" class="w-3.5 h-3.5"></i>
               <span>智慧配對</span>
             </button>`;
    } else if (activeTab === "custom_recipe") {
      headerActionHtml = `
        <button type="button" class="ui-btn-secondary !h-8 !px-3" id="btn-custom-reset-form">
          <i data-lucide="rotate-ccw" class="w-3.5 h-3.5"></i>
          <span>清空重填</span>
        </button>
      `;
    } else if (activeTab === "favorites") {
      headerActionHtml = `
        <div class="flex items-center gap-1.5">
          <button type="button" class="ui-btn-secondary !h-8 !px-2.5" id="btn-jump-custom-recipe">
            <i data-lucide="pen-line" class="w-3.5 h-3.5"></i>
            <span>自訂食譜</span>
          </button>
          <button type="button" class="ui-btn-primary !h-8 !px-3" id="btn-jump-fav-composer">
            <i data-lucide="utensils" class="w-3.5 h-3.5"></i>
            <span>組三菜一湯</span>
          </button>
        </div>
      `;
    }

    const aiBadge = recipesData.llm_enabled
      ? `${escapeHtml(recipesData.llm_model || "gemini-4-hydrogen")} · ${escapeHtml(recipesData.llm_thinking_level || "medium")}`
      : "本地智慧食譜引擎";

    currentContainer.innerHTML = `
      <article class="ui-card">
        <div class="ui-card-header">
          <div class="flex items-center gap-3 min-w-0">
            <div class="w-9 h-9 rounded-xl bg-orange-50 dark:bg-orange-950/60 text-orange-600 dark:text-orange-400 border border-orange-200/70 dark:border-orange-900 flex items-center justify-center shrink-0">
              <i data-lucide="chef-hat" class="w-4 h-4"></i>
            </div>
            <div class="min-w-0">
              <h2 class="text-sm sm:text-base font-bold tracking-tight truncate">每兩小時自煮正餐與三菜一湯</h2>
              <p class="text-xs text-zinc-500 dark:text-zinc-400 truncate">每 2 小時 4 菜 1 湯 • 三菜一湯備菜動線 • 自訂食譜收藏與採買</p>
            </div>
          </div>

          ${headerActionHtml}
        </div>

        <div class="ui-card-body space-y-4">
          <!-- 六分頁切換（含自訂食譜，手機自動換行） -->
          <div class="seg-tabs w-full flex-wrap">
            <button type="button" class="seg-tab !px-2.5 !text-xs ${activeTab === "latest" ? "active" : ""}" data-recipe-tab="latest">
              <i data-lucide="flame" class="w-3.5 h-3.5"></i>
              <span>最新推薦</span>
            </button>
            <button type="button" class="seg-tab !px-2.5 !text-xs ${activeTab === "mealset" ? "active" : ""}" data-recipe-tab="mealset">
              <i data-lucide="soup" class="w-3.5 h-3.5 text-teal-600 dark:text-teal-400"></i>
              <span>三菜一湯</span>
            </button>
            <button type="button" class="seg-tab !px-2.5 !text-xs ${activeTab === "custom_recipe" ? "active" : ""}" data-recipe-tab="custom_recipe">
              <i data-lucide="pen-line" class="w-3.5 h-3.5 text-orange-500"></i>
              <span>自訂食譜</span>
            </button>
            <button type="button" class="seg-tab !px-2.5 !text-xs ${activeTab === "ingredients" ? "active" : ""}" data-recipe-tab="ingredients">
              <i data-lucide="carrot" class="w-3.5 h-3.5"></i>
              <span>食材製譜</span>
              ${userIngredients.length ? `<span class="px-1.5 rounded-full text-[10px] bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300 font-bold tabular-nums">${userIngredients.length}</span>` : ""}
            </button>
            <button type="button" class="seg-tab !px-2.5 !text-xs ${activeTab === "favorites" ? "active" : ""}" data-recipe-tab="favorites">
              <i data-lucide="heart" class="w-3.5 h-3.5 ${totalFavCount ? "text-rose-500 fill-rose-500" : ""}"></i>
              <span>我的最愛</span>
              <span class="px-1.5 rounded-full text-[10px] bg-rose-100 dark:bg-rose-950 text-rose-700 dark:text-rose-300 font-bold tabular-nums">${totalFavCount}</span>
            </button>
            <button type="button" class="seg-tab !px-2.5 !text-xs ${activeTab === "history" ? "active" : ""}" data-recipe-tab="history">
              <i data-lucide="history" class="w-3.5 h-3.5"></i>
              <span>歷史</span>
              <span class="text-[11px] opacity-65 tabular-nums">${history.length}</span>
            </button>
          </div>

          ${tabContentHtml}
        </div>

        <div class="ui-card-footer">
          <span class="truncate max-w-[60%]">${escapeHtml(aiBadge)}</span>
          <span>單道收藏 ${favorites.length} • 套餐收藏 ${favoriteMealSets.length}</span>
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
    const isSoup = isSoupRecipe(recipe);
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

    const numberBadgeClass = isFavoriteView
      ? "bg-rose-100 dark:bg-rose-950 text-rose-600 dark:text-rose-400"
      : isSoup
      ? "bg-teal-100 dark:bg-teal-950 text-teal-700 dark:text-teal-300"
      : "bg-orange-100/80 dark:bg-orange-950/80 text-orange-700 dark:text-orange-300";

    const categoryBadgeClass = isSoup
      ? "bg-teal-100/90 dark:bg-teal-950 text-teal-800 dark:text-teal-300 border border-teal-200/70 dark:border-teal-800"
      : "bg-zinc-200/70 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300";

    return `
      <div
        class="group rounded-xl border ${favorited ? "border-rose-200/90 dark:border-rose-900/70 bg-rose-50/20 dark:bg-rose-950/10" : isSoup ? "border-teal-200/80 dark:border-teal-900/70 bg-teal-50/25 dark:bg-teal-950/15" : "border-zinc-200/80 dark:border-zinc-800 bg-zinc-50/40 dark:bg-zinc-950/40"} hover:border-zinc-300 dark:hover:border-zinc-700 hover:bg-white dark:hover:bg-zinc-900 p-3.5 transition-all cursor-pointer flex flex-col sm:flex-row sm:items-center justify-between gap-3"
        data-recipe-json="${encodedRecipe}"
        data-recipe-source="${encodedSource}"
        role="button"
        tabindex="0"
      >
        <div class="flex items-start gap-3 min-w-0">
          <div class="w-7 h-7 rounded-lg ${numberBadgeClass} font-bold text-xs flex items-center justify-center shrink-0 mt-0.5">
            ${isFavoriteView ? `<i data-lucide="heart" class="w-3.5 h-3.5 fill-current"></i>` : isSoup ? `<i data-lucide="soup" class="w-3.5 h-3.5"></i>` : idx + 1}
          </div>
          <div class="min-w-0">
            <div class="flex items-center gap-2 flex-wrap">
              <h3 class="text-sm font-bold text-zinc-900 dark:text-zinc-100 group-hover:text-orange-600 dark:group-hover:text-orange-400 transition-colors">${escapeHtml(recipe.title)}</h3>
              ${
                recipe.is_custom || String(sourceLabel || "").includes("自訂")
                  ? `<span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-orange-100 dark:bg-orange-950 text-orange-700 dark:text-orange-300 border border-orange-200/80 dark:border-orange-800">✍️ 自訂</span>`
                  : ""
              }
              ${
                recipe.source_url
                  ? `<span class="px-2 py-0.5 rounded-full text-[10px] font-bold ${
                      recipe.source_platform === "youtube"
                        ? "bg-red-100 dark:bg-red-950/70 text-red-700 dark:text-red-300 border border-red-200/80 dark:border-red-800"
                        : recipe.source_platform === "instagram"
                        ? "bg-fuchsia-100 dark:bg-fuchsia-950/70 text-fuchsia-700 dark:text-fuchsia-300 border border-fuchsia-200/80 dark:border-fuchsia-800"
                        : "bg-indigo-100 dark:bg-indigo-950/70 text-indigo-700 dark:text-indigo-300 border border-indigo-200/80 dark:border-indigo-800"
                    }">${
                      recipe.source_platform === "youtube"
                        ? "▶ YouTube"
                        : recipe.source_platform === "instagram"
                        ? "📸 IG 影片"
                        : "🎬 影片"
                    }</span>`
                  : ""
              }
              <span class="px-2 py-0.5 rounded-full text-[11px] font-medium ${categoryBadgeClass}">${escapeHtml(recipe.category || (isSoup ? "家常湯品" : "家常菜"))}</span>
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
          ${
            isFavoriteView && (recipe.is_custom || String(sourceLabel || "").includes("自訂"))
              ? `<button
                  type="button"
                  class="ui-btn-secondary !h-8 !px-2.5"
                  data-edit-custom-recipe="${encodedRecipe}"
                  title="載入自訂食譜編輯器微調或再次匯入採買"
                >
                  <i data-lucide="pen-line" class="w-3.5 h-3.5 text-orange-500"></i>
                  <span class="hidden sm:inline">編輯</span>
                </button>`
              : ""
          }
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

          <span class="inline-flex items-center justify-center w-7 h-8 rounded-lg text-zinc-400 group-hover:text-zinc-900 dark:group-hover:text-zinc-100 transition-colors" title="檢視詳細食譜">
            <i data-lucide="chevron-right" class="w-4 h-4"></i>
          </span>
        </div>
      </div>
    `;
  },

  renderLatestHtml(latestBatch) {
    const modeOptions = [
      { value: "balanced", label: "均衡推薦（4菜1湯）" },
      { value: "soup", label: "暖胃湯品（5道湯）" },
      { value: "dishes", label: "下飯家常菜（5道菜）" },
    ];

    const recipes = latestBatch?.recipes || [];
    const soupCount = recipes.filter((r) => isSoupRecipe(r)).length;
    const dishCount = recipes.length - soupCount;

    const toolbarHtml = `
      <div class="flex items-center justify-between gap-2.5 flex-wrap px-3 py-2 rounded-xl bg-zinc-50/90 dark:bg-zinc-950/60 border border-zinc-200/80 dark:border-zinc-800">
        <div class="flex items-center gap-2 text-xs text-zinc-600 dark:text-zinc-300 min-w-0">
          <span class="px-2 py-0.5 rounded-md bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 font-bold text-[11px] tabular-nums shrink-0">${escapeHtml(latestBatch ? latestBatch.slot_time : recipesData.current_slot)}</span>
          <span class="truncate">${dishCount > 0 ? `${dishCount} 道菜` : ""}${dishCount > 0 && soupCount > 0 ? " ＋ " : ""}${soupCount > 0 ? `${soupCount} 道湯` : ""}</span>
        </div>
        <div class="flex items-center gap-2 shrink-0">
          <label for="select-latest-mode" class="text-[11px] font-medium text-zinc-500 hidden sm:inline">推薦類型</label>
          <select id="select-latest-mode" class="ui-input !h-8 !w-auto !text-xs !px-2.5" aria-label="自煮推薦類型下拉選單">
            ${modeOptions
              .map(
                (opt) =>
                  `<option value="${opt.value}" ${opt.value === latestModeDraft ? "selected" : ""}>${escapeHtml(opt.label)}</option>`
              )
              .join("")}
          </select>
        </div>
      </div>
    `;

    if (!latestBatch || !recipes.length) {
      return `
        <div class="space-y-3">
          ${toolbarHtml}
          <p class="py-8 text-center text-sm text-zinc-500">尚無推薦料理，請點擊右上角「換新一輪」。</p>
        </div>
      `;
    }

    const sourceLabel = `每2小時推薦 (${latestBatch.slot_time})`;
    const cardsHtml = recipes
      .map((recipe, idx) => this.renderRecipeCardHtml(recipe, idx, { sourceLabel }))
      .join("");

    return `
      <div class="space-y-3">
        ${toolbarHtml}
        <div class="space-y-2.5">${cardsHtml}</div>
      </div>
    `;
  },

  // =========================================================================
  // 分頁 2：每日三菜一湯 & 從我的最愛組合三菜一湯（極簡漸進式揭露排版）
  // =========================================================================
  renderMealSetCardHtml(mealSet, options = {}) {
    if (!mealSet || !mealSet.dishes || !mealSet.dishes.length) {
      return `
        <div class="rounded-xl border border-dashed border-zinc-300 dark:border-zinc-700 p-6 text-center text-xs text-zinc-500">
          尚無三菜一湯套餐資料，請點擊重新生成。
        </div>
      `;
    }

    const { showFromFavTags = false, compactFavoriteCard = false, savedAt = "" } = options;
    const isFav = this.isMealSetFavorited(mealSet);
    const encodedSet = encodeURIComponent(JSON.stringify(mealSet));
    const sourceLabel = mealSet.source_mode === "from_favorites" ? "從我的最愛組合" : "每日三菜一湯";
    const encodedSource = encodeURIComponent(sourceLabel);

    if (compactFavoriteCard) {
      const dishPillsHtml = (mealSet.dishes || [])
        .map(
          (d) => `
          <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[11px] font-medium ${roleBadgeStyle(d.role)}">
            <span class="opacity-75">${escapeHtml(d.role || "菜")}</span>
            <span>${escapeHtml(d.title)}</span>
          </span>
        `
        )
        .join("");

      return `
        <div
          class="group rounded-xl border border-teal-200/90 dark:border-teal-900/70 bg-teal-50/30 dark:bg-teal-950/20 hover:bg-white dark:hover:bg-zinc-900 p-3.5 transition-all cursor-pointer space-y-2.5"
          data-open-meal-set="${encodedSet}"
          data-meal-set-source="${encodedSource}"
          role="button"
          tabindex="0"
        >
          <div class="flex items-start justify-between gap-2.5">
            <div class="min-w-0">
              <div class="flex items-center gap-2 flex-wrap">
                <span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-teal-600 text-white">三菜一湯</span>
                <h3 class="text-sm font-bold text-zinc-900 dark:text-zinc-100 group-hover:text-teal-700 dark:group-hover:text-teal-300 transition-colors">${escapeHtml(mealSet.title)}</h3>
              </div>
              <div class="text-[11px] text-zinc-500 dark:text-zinc-400 mt-1 flex items-center gap-2 flex-wrap">
                <span>⏱ 約 ${escapeHtml(mealSet.total_time_min || 35)} 分</span>
                <span>•</span>
                <span>${escapeHtml(mealSet.servings || "2-3 人份")}</span>
                ${savedAt ? `<span>•</span><span class="text-rose-600 dark:text-rose-400">永久收藏於 ${escapeHtml(formatDateTimeShort(savedAt))}</span>` : ""}
              </div>
            </div>
            <div class="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                class="inline-flex items-center gap-1 h-7 px-2 rounded-lg border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/60 text-rose-600 dark:text-rose-400 text-xs font-semibold cursor-pointer"
                data-toggle-fav-meal-set="${encodedSet}"
                data-meal-set-source="${encodedSource}"
                title="移除收藏套餐"
              >
                <i data-lucide="heart" class="w-3 h-3 fill-current"></i>
                <span>移除</span>
              </button>
              <span class="inline-flex items-center justify-center w-7 h-7 rounded-lg text-zinc-400 group-hover:text-teal-600">
                <i data-lucide="chevron-right" class="w-4 h-4"></i>
              </span>
            </div>
          </div>
          <div class="flex flex-wrap gap-1.5">${dishPillsHtml}</div>
        </div>
      `;
    }

    const dishesGridHtml = (mealSet.dishes || [])
      .map((dish) => {
        const dishFav = this.isFavorited(dish);
        const encDish = encodeURIComponent(JSON.stringify(dish));
        const originBadge = showFromFavTags
          ? dish.from_favorite
            ? `<span class="px-1.5 py-0.2 rounded text-[10px] font-semibold bg-rose-100 dark:bg-rose-950 text-rose-600 dark:text-rose-300">我的最愛</span>`
            : `<span class="px-1.5 py-0.2 rounded text-[10px] font-medium bg-zinc-200/80 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300">搭配補齊</span>`
          : "";

        return `
          <div
            class="group rounded-xl border border-zinc-200/80 dark:border-zinc-800 bg-white dark:bg-zinc-900/90 hover:border-teal-300 dark:hover:border-teal-700 p-3 transition-all cursor-pointer flex flex-col justify-between gap-2"
            data-recipe-json="${encDish}"
            data-recipe-source="${encodeURIComponent(`三菜一湯 (${mealSet.title})`)}"
            role="button"
            tabindex="0"
          >
            <div class="space-y-1.5">
              <div class="flex items-center justify-between gap-1.5">
                <div class="flex items-center gap-1.5 flex-wrap">
                  <span class="px-2 py-0.5 rounded-md border text-[10px] font-bold ${roleBadgeStyle(dish.role)}">${escapeHtml(dish.role || "家常")}</span>
                  ${originBadge}
                </div>
                <button
                  type="button"
                  class="p-1 rounded-md hover:bg-rose-50 dark:hover:bg-rose-950/60 ${dishFav ? "text-rose-500" : "text-zinc-400 hover:text-rose-500"} cursor-pointer"
                  data-toggle-fav-recipe="${encDish}"
                  data-fav-source="${encodeURIComponent("三菜一湯單道")}"
                  title="${dishFav ? "已收藏單道（點擊取消）" : "收藏此單道食譜"}"
                >
                  <i data-lucide="heart" class="w-3.5 h-3.5 ${dishFav ? "fill-current" : ""}"></i>
                </button>
              </div>
              <h4 class="text-xs sm:text-sm font-bold text-zinc-900 dark:text-zinc-100 group-hover:text-teal-700 dark:group-hover:text-teal-300 leading-snug line-clamp-1">${escapeHtml(dish.title)}</h4>
              <p class="text-[11px] text-zinc-500 dark:text-zinc-400 line-clamp-1">${escapeHtml(dish.subtitle || "")}</p>
            </div>
            <div class="flex items-center justify-between text-[11px] text-zinc-400 pt-1 border-t border-zinc-100 dark:border-zinc-800/80">
              <span class="tabular-nums">⏱ ${escapeHtml(dish.prep_time_min || 15)} 分</span>
              <span class="text-teal-600 dark:text-teal-400 font-medium group-hover:underline">單道食譜 →</span>
            </div>
          </div>
        `;
      })
      .join("");

    const prepSteps = mealSet.prep_order || [];
    const prepPreviewHtml = prepSteps
      .map(
        (st, i) => `
        <div class="flex items-start gap-2.5 text-xs">
          <span class="w-5 h-5 rounded-full bg-teal-600 dark:bg-teal-500 text-white text-[10px] font-bold flex items-center justify-center shrink-0 mt-0.5">${escapeHtml(st.step || i + 1)}</span>
          <div class="min-w-0 flex-1">
            <div class="flex items-center gap-2 flex-wrap">
              <span class="font-semibold text-zinc-800 dark:text-zinc-100">${escapeHtml(st.phase)}</span>
              ${st.time_range ? `<span class="text-[10px] px-1.5 py-0.2 rounded bg-zinc-200/70 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300 tabular-nums">${escapeHtml(st.time_range)}</span>` : ""}
            </div>
            <p class="text-[11px] text-zinc-500 dark:text-zinc-400 mt-0.5 line-clamp-2">${escapeHtml(st.detail)}</p>
          </div>
        </div>
      `
      )
      .join("");

    return `
      <div class="rounded-2xl border border-zinc-200/90 dark:border-zinc-800 bg-zinc-50/50 dark:bg-zinc-950/40 p-4 space-y-4">
        <!-- 套餐摘要標頭 -->
        <div class="flex items-start justify-between gap-3 flex-wrap">
          <div class="min-w-0 flex-1">
            <div class="flex items-center gap-2 flex-wrap">
              <span class="px-2 py-0.5 rounded-full text-[11px] font-bold bg-teal-100 text-teal-800 dark:bg-teal-950 dark:text-teal-300">${escapeHtml(mealSet.theme || "每日三菜一湯")}</span>
              <span class="text-[11px] text-zinc-500 tabular-nums">⏱ 平行實作約 ${escapeHtml(mealSet.total_time_min || 35)} 分</span>
              <span class="text-[11px] text-zinc-500">• ${escapeHtml(mealSet.servings || "2-3 人份")}</span>
            </div>
            <h3 class="text-sm sm:text-base font-bold text-zinc-900 dark:text-zinc-50 mt-1.5 leading-snug">${escapeHtml(mealSet.title)}</h3>
            <p class="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">${escapeHtml(mealSet.subtitle || "")}</p>
          </div>

          <button
            type="button"
            class="inline-flex items-center gap-1.5 h-8 px-3 rounded-xl border text-xs font-semibold transition-all cursor-pointer shrink-0 ${
              isFav
                ? "border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/60 text-rose-600 dark:text-rose-400"
                : "border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-zinc-700 dark:text-zinc-200 hover:border-rose-300 hover:text-rose-600"
            }"
            data-toggle-fav-meal-set="${encodedSet}"
            data-meal-set-source="${encodedSource}"
            title="永久收藏整套三菜一湯至我的最愛"
          >
            <i data-lucide="heart" class="w-3.5 h-3.5 ${isFav ? "fill-current" : ""}"></i>
            <span>${isFav ? "已收藏整套" : "收藏整套"}</span>
          </button>
        </div>

        <!-- 2x2 四道菜單卡片 -->
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          ${dishesGridHtml}
        </div>

        <!-- 精簡備菜與開火動線預覽 -->
        <div class="rounded-xl border border-teal-200/70 dark:border-teal-900/60 bg-white/90 dark:bg-zinc-900/70 p-3.5 space-y-2.5">
          <div class="flex items-center justify-between gap-2">
            <div class="flex items-center gap-1.5 text-xs font-bold text-teal-800 dark:text-teal-300">
              <i data-lucide="list-ordered" class="w-3.5 h-3.5"></i>
              <span>備菜與平行開火順序</span>
            </div>
            <span class="text-[11px] text-zinc-400">共 ${prepSteps.length} 階段</span>
          </div>
          <div class="space-y-2">${prepPreviewHtml}</div>
        </div>

        <!-- 底部操作列 -->
        <div class="flex items-center justify-between gap-2 flex-wrap pt-1">
          <button
            type="button"
            class="ui-btn-primary flex-1 sm:flex-none"
            data-open-meal-set="${encodedSet}"
            data-meal-set-source="${encodedSource}"
          >
            <i data-lucide="book-open" class="w-4 h-4"></i>
            <span>檢視整體食譜・備菜與採買</span>
          </button>
          <button
            type="button"
            class="ui-btn-secondary flex-1 sm:flex-none"
            data-quick-import-meal-set="${encodedSet}"
            title="將整套三菜一湯的整合食材一鍵加入採買清單"
          >
            <i data-lucide="shopping-cart" class="w-3.5 h-3.5"></i>
            <span>一鍵匯入全部食材</span>
          </button>
        </div>
      </div>
    `;
  },

  renderMealSetTabHtml() {
    const dailySet = recipesData.daily_meal_set;
    const favorites = recipesData.favorites || [];
    const customSets = recipesData.custom_meal_sets || [];

    const subSwitchHtml = `
      <div class="flex items-center justify-between gap-2 flex-wrap">
        <div class="inline-flex p-1 rounded-xl bg-zinc-100 dark:bg-zinc-900 border border-zinc-200/70 dark:border-zinc-800 gap-1">
          <button type="button" class="px-3 py-1 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
            mealSetSubTab === "daily"
              ? "bg-white dark:bg-zinc-800 text-zinc-900 dark:text-zinc-50 shadow-sm"
              : "text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-200"
          }" data-mealset-sub="daily">
            每日三菜一湯
          </button>
          <button type="button" class="px-3 py-1 rounded-lg text-xs font-semibold transition-all cursor-pointer flex items-center gap-1.5 ${
            mealSetSubTab === "from_favorites"
              ? "bg-white dark:bg-zinc-800 text-zinc-900 dark:text-zinc-50 shadow-sm"
              : "text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-200"
          }" data-mealset-sub="from_favorites">
            <i data-lucide="heart" class="w-3 h-3 text-rose-500"></i>
            <span>從我的最愛組合</span>
          </button>
        </div>

        <div class="flex items-center gap-1.5 text-xs">
          <label for="select-mealset-servings" class="text-[11px] text-zinc-500">份量</label>
          <select id="select-mealset-servings" class="ui-input !h-8 !w-auto !text-xs !px-2.5">
            ${["2 人份", "2-3 人份", "3-4 人份"]
              .map(
                (s) => `<option value="${escapeHtml(s)}" ${s === mealSetServingsDraft ? "selected" : ""}>${escapeHtml(s)}</option>`
              )
              .join("")}
          </select>
        </div>
      </div>
    `;

    if (mealSetSubTab === "daily") {
      return `
        <div class="space-y-3.5">
          ${subSwitchHtml}
          ${this.renderMealSetCardHtml(dailySet, { showFromFavTags: false })}
        </div>
      `;
    }

    // Sub-tab: 從我的最愛組合三菜一湯
    const favMap = new Map(favorites.map((f) => [f.recipe_key, f]));
    const selectedFavObjs = favBuilderSelectedKeys.map((k) => favMap.get(k)).filter(Boolean);
    const selDishes = selectedFavObjs.filter((f) => !isSoupRecipe(f.recipe));
    const selSoups = selectedFavObjs.filter((f) => isSoupRecipe(f.recipe));

    const slotPills = [
      { label: "菜 1", item: selDishes[0], isSoup: false },
      { label: "菜 2", item: selDishes[1], isSoup: false },
      { label: "菜 3", item: selDishes[2], isSoup: false },
      { label: "湯 1", item: selSoups[0], isSoup: true },
    ];

    const slotBarHtml = `
      <div class="grid grid-cols-2 sm:grid-cols-4 gap-2">
        ${slotPills
          .map((sl) => {
            if (sl.item) {
              return `
                <div class="rounded-lg border ${sl.isSoup ? "border-teal-300 dark:border-teal-800 bg-teal-50/70 dark:bg-teal-950/50" : "border-rose-300 dark:border-rose-800 bg-rose-50/70 dark:bg-rose-950/40"} px-2.5 py-1.5 text-xs">
                  <div class="text-[10px] font-bold ${sl.isSoup ? "text-teal-700 dark:text-teal-300" : "text-rose-600 dark:text-rose-400"}">${sl.label} · 已選</div>
                  <div class="font-semibold text-zinc-900 dark:text-zinc-100 truncate mt-0.5">${escapeHtml(sl.item.title)}</div>
                </div>
              `;
            }
            return `
              <div class="rounded-lg border border-dashed border-zinc-300 dark:border-zinc-700 bg-white/60 dark:bg-zinc-900/40 px-2.5 py-1.5 text-xs">
                <div class="text-[10px] font-semibold text-zinc-400">${sl.label}</div>
                <div class="text-[11px] text-zinc-400 truncate mt-0.5">${favBuilderAutoFill ? "將自動補齊" : "請從下方勾選"}</div>
              </div>
            `;
          })
          .join("")}
      </div>
    `;

    const favPickerQ = String(favBuilderSearchQuery || "").trim().toLowerCase();
    const filteredPickerFavs = favPickerQ
      ? favorites.filter((f) => {
          const r = f.recipe || {};
          const hay = [f.title, f.category, ...(r.ingredients || []).map((i) => i.name)].join(" ").toLowerCase();
          return hay.includes(favPickerQ);
        })
      : favorites;

    const favPickerSearchHtml =
      favorites.length > 4
        ? `
          <div class="ui-search-dock !p-2.5" data-search-theme="rose">
            <div class="ui-search-shell !min-h-[42px]">
              <span class="ui-search-icon-badge !w-7 !h-7">
                <i data-lucide="search" class="w-3.5 h-3.5"></i>
              </span>
              <input
                type="search"
                id="input-fav-builder-search"
                data-module-search-input
                class="ui-search-input !h-8 !text-sm"
                placeholder="快速篩選要組套餐的最愛菜名或食材..."
                value="${escapeHtml(favBuilderSearchQuery)}"
                autocomplete="off"
              />
              <button
                type="button"
                id="btn-fav-builder-search-clear"
                class="ui-search-clear-btn !h-7 !px-2 ${favBuilderSearchQuery ? "" : "hidden"}"
              >
                <i data-lucide="x" class="w-3 h-3"></i>
                <span>清除</span>
              </button>
            </div>
          </div>
        `
        : "";

    const favPickerHtml = favorites.length
      ? `
        ${favPickerSearchHtml}
        <div id="fav-builder-chips-wrap" class="flex flex-wrap gap-1.5 max-h-44 overflow-y-auto custom-scrollbar pr-1">
          ${
            filteredPickerFavs.length
              ? filteredPickerFavs
                  .map((fav) => {
                    const selected = favBuilderSelectedKeys.includes(fav.recipe_key);
                    const soup = isSoupRecipe(fav.recipe);
                    return `
                      <button
                        type="button"
                        class="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-full border text-xs font-medium transition-all cursor-pointer ${
                          selected
                            ? soup
                              ? "border-teal-600 bg-teal-600 text-white shadow-sm"
                              : "border-zinc-900 dark:border-zinc-100 bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 shadow-sm"
                            : "border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-zinc-700 dark:text-zinc-300 hover:border-zinc-400"
                        }"
                        data-toggle-fav-builder-key="${encodeURIComponent(fav.recipe_key)}"
                      >
                        <i data-lucide="${selected ? "check-circle-2" : soup ? "soup" : "utensils"}" class="w-3.5 h-3.5 ${!selected && soup ? "text-teal-600 dark:text-teal-400" : ""}"></i>
                        <span>${escapeHtml(fav.title)}</span>
                        <span class="text-[10px] opacity-70">${soup ? "湯" : "菜"}</span>
                      </button>
                    `;
                  })
                  .join("")
              : `<div class="text-xs text-zinc-500 py-2">找不到符合「${escapeHtml(favBuilderSearchQuery)}」的最愛料理</div>`
          }
        </div>
      `
      : `
        <div class="rounded-xl border border-dashed border-zinc-300 dark:border-zinc-700 p-5 text-center space-y-2">
          <div class="text-xs font-semibold text-zinc-700 dark:text-zinc-300">目前「我的最愛」尚無單道食譜</div>
          <p class="text-[11px] text-zinc-500">先到「最新推薦」、「自訂食譜」或「食材製譜」收藏幾道喜歡的菜或湯，即可自由組合成三菜一湯！</p>
          <div class="flex items-center justify-center gap-2">
            <button type="button" class="ui-btn-secondary !h-7 !text-xs" data-recipe-tab="latest">挑選推薦料理</button>
            <button type="button" class="ui-btn-primary !h-7 !text-xs" data-recipe-tab="custom_recipe">✍️ 填入自訂食譜</button>
          </div>
        </div>
      `;

    const activeCustomSet =
      customSets.find((s) => s.set_id === selectedCustomMealSetId) || customSets[0] || null;

    const historyChipsHtml =
      customSets.length > 1
        ? `
          <div class="flex items-center gap-1.5 flex-wrap">
            <span class="text-[11px] text-zinc-400">近期最愛組合：</span>
            ${customSets
              .map(
                (s) => `
                <div class="inline-flex items-center rounded-full border text-xs ${
                  activeCustomSet && s.set_id === activeCustomSet.set_id
                    ? "border-teal-300 dark:border-teal-700 bg-teal-50 dark:bg-teal-950/60 text-teal-800 dark:text-teal-300 font-semibold"
                    : "border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900 text-zinc-600 dark:text-zinc-400"
                }">
                  <button type="button" class="pl-2.5 pr-1.5 py-1 cursor-pointer truncate max-w-[180px]" data-select-custom-mealset="${s.set_id}">
                    ${escapeHtml(s.title)}
                  </button>
                  <button type="button" class="pr-2 pl-0.5 py-1 opacity-60 hover:text-rose-600 cursor-pointer" data-delete-custom-mealset="${s.set_id}" title="移除紀錄">×</button>
                </div>
              `
              )
              .join("")}
          </div>
        `
        : "";

    return `
      <div class="space-y-4">
        ${subSwitchHtml}

        <!-- 從最愛組三菜一湯選擇區 -->
        <div class="rounded-xl border border-zinc-200/80 dark:border-zinc-800 bg-zinc-50/60 dark:bg-zinc-950/50 p-4 space-y-3">
          <div class="flex items-center justify-between gap-2 flex-wrap">
            <div>
              <div class="text-xs font-bold text-zinc-800 dark:text-zinc-100">挑選最愛料理組成三菜一湯（最多 3 菜 1 湯）</div>
              <div class="text-[11px] text-zinc-500 mt-0.5">只選 1～3 道也沒關係，開啟自動補齊會幫您搭出最對味的青菜與熱湯！</div>
            </div>
            ${
              favBuilderSelectedKeys.length
                ? `<button type="button" class="text-[11px] text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 underline cursor-pointer" id="btn-fav-builder-clear">清除選擇</button>`
                : ""
            }
          </div>

          ${slotBarHtml}
          ${favPickerHtml}

          ${
            favorites.length
              ? `
            <div class="pt-2.5 border-t border-zinc-200/70 dark:border-zinc-800 flex items-center justify-between gap-3 flex-wrap">
              <label class="inline-flex items-center gap-2 text-xs text-zinc-600 dark:text-zinc-300 cursor-pointer select-none">
                <input type="checkbox" id="chk-fav-auto-fill" class="rounded border-zinc-300 accent-teal-600" ${favBuilderAutoFill ? "checked" : ""} />
                <span>不足 3 菜 1 湯時自動補齊</span>
              </label>

              <div class="flex items-center gap-2">
                <button type="button" class="ui-btn-secondary !h-9" id="btn-fav-smart-compose" title="由系統自動從我的最愛挑選最佳組合並補齊缺項">
                  <i data-lucide="dices" class="w-3.5 h-3.5"></i>
                  <span>一鍵智慧配對</span>
                </button>
                <button type="button" class="ui-btn-primary !h-9" id="btn-fav-compose-submit">
                  <i data-lucide="sparkles" class="w-3.5 h-3.5"></i>
                  <span>製作三菜一湯</span>
                </button>
              </div>
            </div>
          `
              : ""
          }
        </div>

        ${historyChipsHtml}
        ${activeCustomSet ? this.renderMealSetCardHtml(activeCustomSet, { showFromFavTags: true }) : ""}
      </div>
    `;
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

    // 新增「家常湯品 / 暖胃燉湯」選項於料理風格下拉選單
    const prefOptions = [
      { value: "", label: "不限（家常下飯）" },
      { value: "家常湯品 / 暖胃燉湯", label: "家常湯品 / 暖胃燉湯（純湯品）" },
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
        <div class="space-y-3 pt-1">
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
          <p class="text-xs text-zinc-500 dark:text-zinc-400">支援家常熱炒與暖胃湯品，系統將依勾選食材即時研發 3 道專屬食譜。</p>
        </div>
      `;
    }

    return `
      <div class="space-y-4">
        <div class="rounded-xl border border-zinc-200/80 dark:border-zinc-800 bg-zinc-50/60 dark:bg-zinc-950/50 p-4 space-y-3.5">
          <form id="add-ingredient-form" class="space-y-2">
            <label for="input-add-ingredient" class="form-label flex items-center justify-between">
              <span>新增手邊食材（可一次輸入多項，以逗號或空白分隔）</span>
              <span class="font-normal text-zinc-400">永久保存於冰箱清單</span>
            </label>
            <div class="flex gap-2">
              <input
                type="text"
                id="input-add-ingredient"
                class="ui-input flex-1"
                placeholder="例如：排骨、白蘿蔔、昆布、雞腿肉..."
                value="${escapeHtml(addIngredientDraft)}"
                autocomplete="off"
              />
              <button type="submit" class="ui-btn-secondary !h-[38px] !px-3.5">
                <i data-lucide="plus" class="w-4 h-4"></i>
                <span>新增食材</span>
              </button>
            </div>
          </form>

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

  // =========================================================================
  // 分頁 3：自訂食譜填寫（自動判斷菜名、可修飾流程、加入我的最愛與採買清單）
  // =========================================================================
  renderCustomRecipeTabHtml() {
    const servingOptions = ["1 人份", "2 人份", "2-3 人份", "3-4 人份", "4-6 人份"];
    const typeOptions = [
      { value: "auto", label: "✨ 自動判斷（菜／時蔬／湯）" },
      { value: "dish", label: "🍳 家常菜／主菜" },
      { value: "veg", label: "🥬 季節時蔬" },
      { value: "soup", label: "🍲 家常湯品" },
    ];

    const exampleBtnsHtml = CUSTOM_RECIPE_EXAMPLES.map(
      (ex, idx) => `
        <button
          type="button"
          class="inline-flex items-center gap-1 px-2.5 py-1 rounded-full border border-orange-200/90 dark:border-orange-900 bg-white dark:bg-zinc-900 text-[11px] font-semibold text-orange-700 dark:text-orange-300 hover:bg-orange-50 dark:hover:bg-orange-950/40 transition-colors cursor-pointer"
          data-custom-example="${idx}"
        >
          <i data-lucide="sparkles" class="w-3 h-3"></i>
          <span>${escapeHtml(ex.label)}</span>
        </button>
      `
    ).join("");

    let previewHtml = "";
    if (customRecipeParsed && customRecipeParsed.recipe) {
      const rec = customRecipeParsed.recipe;
      const suggested = customRecipeParsed.suggested_titles || [];
      const polishNotes = customRecipeParsed.polish_notes || [];
      const isAlreadyFav = this.isFavorited(rec);
      const checkedCount = this.getSelectedCustomIngredients().length;
      const ings = rec.ingredients || [];
      const seas = rec.seasonings || [];
      const steps = rec.steps || [];

      const suggestedChipsHtml =
        suggested.length > 1
          ? `
            <div class="flex items-center gap-1.5 flex-wrap pt-1">
              <span class="text-[11px] text-zinc-500 dark:text-zinc-400">候補菜名快選：</span>
              ${suggested
                .map(
                  (t) => `
                <button
                  type="button"
                  data-pick-suggested-title="${escapeHtml(t)}"
                  class="px-2.5 py-0.5 rounded-full text-xs font-semibold border transition-colors cursor-pointer ${
                    rec.title === t
                      ? "bg-orange-600 text-white border-orange-600"
                      : "bg-white dark:bg-zinc-900 text-zinc-700 dark:text-zinc-300 border-zinc-200 dark:border-zinc-700 hover:border-orange-400"
                  }"
                >${escapeHtml(t)}</button>
              `
                )
                .join("")}
            </div>
          `
          : "";

      const ingRowsHtml = ings
        .map((it, idx) => {
          const checked = customRecipeCheckedIngs.has(idx);
          return `
            <div class="flex items-center gap-2 py-1.5 border-b border-dashed border-zinc-200/80 dark:border-zinc-800 last:border-b-0">
              <input
                type="checkbox"
                class="w-4 h-4 rounded accent-emerald-600 shrink-0 cursor-pointer"
                data-custom-ing-check="${idx}"
                ${checked ? "checked" : ""}
                title="勾選後可加入採買清單"
              />
              <input
                type="text"
                class="ui-input !h-8 !text-xs flex-1"
                value="${escapeHtml(it.name)}"
                placeholder="食材名稱"
                data-custom-ing-name="${idx}"
              />
              <input
                type="text"
                class="ui-input !h-8 !text-xs !w-24 sm:!w-28 shrink-0"
                value="${escapeHtml(it.amount || "適量")}"
                placeholder="份量"
                data-custom-ing-amt="${idx}"
              />
              <button
                type="button"
                class="icon-btn !w-7 !h-7 text-zinc-400 hover:text-rose-600 shrink-0"
                data-custom-ing-del="${idx}"
                title="移除此食材"
              >
                <i data-lucide="x" class="w-3.5 h-3.5"></i>
              </button>
            </div>
          `;
        })
        .join("");

      const seasRowsHtml = seas.length
        ? seas
            .map(
              (s, idx) => `
            <div class="flex items-center gap-2 py-1.5 border-b border-dashed border-zinc-200/80 dark:border-zinc-800 last:border-b-0">
              <input
                type="text"
                class="ui-input !h-8 !text-xs flex-1"
                value="${escapeHtml(s.name)}"
                placeholder="調味料名稱"
                data-custom-seas-name="${idx}"
              />
              <input
                type="text"
                class="ui-input !h-8 !text-xs !w-24 sm:!w-28 shrink-0"
                value="${escapeHtml(s.amount || "適量")}"
                placeholder="份量"
                data-custom-seas-amt="${idx}"
              />
              <button
                type="button"
                class="icon-btn !w-7 !h-7 text-zinc-400 hover:text-rose-600 shrink-0"
                data-custom-seas-del="${idx}"
                title="移除調味料"
              >
                <i data-lucide="x" class="w-3.5 h-3.5"></i>
              </button>
            </div>
          `
            )
            .join("")
        : `<div class="text-xs text-zinc-400 py-2">尚未偵測到調味料，可點擊下方「+ 新增調味料」補充。</div>`;

      const stepRowsHtml = steps
        .map(
          (st, idx) => `
          <div class="flex items-start gap-2">
            <span class="w-6 h-6 rounded-full bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 text-xs font-bold flex items-center justify-center shrink-0 mt-1.5">${idx + 1}</span>
            <textarea
              rows="2"
              class="ui-input !h-auto !py-1.5 !text-xs flex-1 leading-relaxed resize-y"
              data-custom-step-edit="${idx}"
            >${escapeHtml(st)}</textarea>
            <button
              type="button"
              class="icon-btn !w-7 !h-7 text-zinc-400 hover:text-rose-600 shrink-0 mt-1"
              data-custom-step-del="${idx}"
              title="刪除此步驟"
            >
              <i data-lucide="trash-2" class="w-3.5 h-3.5"></i>
            </button>
          </div>
        `
        )
        .join("");

      const sourcePlatformName =
        rec.source_platform === "youtube"
          ? "YouTube 影片"
          : rec.source_platform === "instagram"
          ? "Instagram 影片"
          : rec.source_url
          ? "影片來源"
          : "";
      const modeBadgeHtml =
        customRecipeParsed.resolved_mode === "gemini_chat"
          ? `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-sky-100 dark:bg-sky-950 text-sky-700 dark:text-sky-300">⚡ Gemini 直接對話</span>`
          : customRecipeParsed.resolved_mode === "gemini_task"
          ? `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-violet-100 dark:bg-violet-950 text-violet-700 dark:text-violet-300">🤖 Gemini 背景任務</span>`
          : "";

      const autoFavBannerHtml = customRecipeParsed.auto_favorited
        ? `
          <div class="rounded-xl bg-rose-50/90 dark:bg-rose-950/35 border border-rose-200/90 dark:border-rose-900/70 px-3.5 py-2.5 flex items-center justify-between gap-2 flex-wrap">
            <div class="flex items-center gap-2 text-xs font-semibold text-rose-700 dark:text-rose-300">
              <i data-lucide="heart" class="w-4 h-4 fill-current shrink-0"></i>
              <span>已整理成網站格式並自動加入「我的最愛」！您可在下方微調內容或直接匯入採買清單。</span>
            </div>
            <button type="button" class="ui-btn-secondary !h-7 !text-xs !border-rose-300 dark:!border-rose-800 !text-rose-700 dark:!text-rose-300" data-recipe-tab="favorites">
              前往我的最愛
            </button>
          </div>
        `
        : "";

      const videoOriginBarHtml = rec.source_url
        ? `
          <div class="flex items-center justify-between gap-2 flex-wrap rounded-xl bg-zinc-50 dark:bg-zinc-950/70 border border-zinc-200/80 dark:border-zinc-800 px-3 py-2 text-xs">
            <div class="flex items-center gap-2 min-w-0">
              <i data-lucide="video" class="w-3.5 h-3.5 text-orange-500 shrink-0"></i>
              <span class="font-semibold text-zinc-700 dark:text-zinc-200 shrink-0">${escapeHtml(sourcePlatformName)}</span>
              ${
                rec.video_title || rec.source_author
                  ? `<span class="text-zinc-500 dark:text-zinc-400 truncate">${escapeHtml(
                      [rec.video_title, rec.source_author ? `by ${rec.source_author}` : ""].filter(Boolean).join(" · ")
                    )}</span>`
                  : `<span class="text-zinc-400 truncate">${escapeHtml(rec.source_url)}</span>`
              }
            </div>
            <a
              href="${escapeHtml(rec.source_url)}"
              target="_blank"
              rel="noopener noreferrer"
              class="inline-flex items-center gap-1 text-orange-600 dark:text-orange-400 font-semibold hover:underline shrink-0"
            >
              <span>開啟原始影片</span>
              <i data-lucide="external-link" class="w-3 h-3"></i>
            </a>
          </div>
        `
        : "";

      previewHtml = `
        <div class="rounded-2xl border-2 border-orange-300/80 dark:border-orange-800/80 bg-white dark:bg-zinc-900/95 p-4 sm:p-5 space-y-4 shadow-sm">
          ${autoFavBannerHtml}
          <!-- 智慧解析完成標頭 -->
          <div class="flex items-start justify-between gap-3 flex-wrap pb-3 border-b border-zinc-200/80 dark:border-zinc-800">
            <div class="space-y-1 min-w-0">
              <div class="flex items-center gap-2 flex-wrap">
                <span class="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-orange-100 dark:bg-orange-950 text-orange-800 dark:text-orange-300">
                  <i data-lucide="sparkles" class="w-3 h-3"></i>
                  <span>${rec.source_url ? "影片食譜整理完成" : customRecipeParsed.auto_named ? "已自動判斷菜名" : "已整理自訂食譜"}</span>
                </span>
                ${modeBadgeHtml}
                ${
                  customRecipeParsed.polished
                    ? `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300">網站標準格式</span>`
                    : `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300">保留原稿流程</span>`
                }
                <span class="text-[11px] text-zinc-400">${escapeHtml(customRecipeParsed.source || "")}</span>
              </div>
              ${
                customRecipeParsed.mode_reason
                  ? `<div class="text-[11px] text-zinc-500 dark:text-zinc-400">${escapeHtml(customRecipeParsed.mode_reason)}</div>`
                  : ""
              }
              ${
                polishNotes.length
                  ? `<ul class="text-xs text-zinc-600 dark:text-zinc-300 space-y-0.5 pt-0.5">
                      ${polishNotes.map((n) => `<li>• ${escapeHtml(n)}</li>`).join("")}
                     </ul>`
                  : ""
              }
            </div>
          </div>
          ${videoOriginBarHtml}

          <!-- 菜名、分類與基本屬性微調 -->
          <div class="grid grid-cols-1 sm:grid-cols-12 gap-3">
            <div class="sm:col-span-6">
              <label for="preview-custom-title" class="form-label">菜名（將以此名稱存入我的最愛）</label>
              <input
                type="text"
                id="preview-custom-title"
                class="ui-input font-bold"
                value="${escapeHtml(rec.title)}"
                placeholder="輸入菜名"
              />
            </div>
            <div class="sm:col-span-3">
              <label for="preview-custom-type" class="form-label">料理屬性</label>
              <select id="preview-custom-type" class="ui-input !text-xs">
                <option value="dish" ${rec.dish_type === "dish" ? "selected" : ""}>家常菜 / 主菜</option>
                <option value="veg" ${rec.dish_type === "veg" ? "selected" : ""}>季節時蔬</option>
                <option value="soup" ${rec.dish_type === "soup" ? "selected" : ""}>家常湯品</option>
              </select>
            </div>
            <div class="sm:col-span-3">
              <label for="preview-custom-time" class="form-label">預估時間（分）</label>
              <input
                type="number"
                id="preview-custom-time"
                min="5"
                max="180"
                class="ui-input tabular-nums"
                value="${escapeHtml(rec.prep_time_min || 18)}"
              />
            </div>
            <div class="sm:col-span-12">${suggestedChipsHtml}</div>
          </div>

          <!-- 所需食材（支援勾選加入採買）+ 調味料 -->
          <div class="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div class="rounded-xl border border-emerald-200/80 dark:border-emerald-900/70 bg-emerald-50/30 dark:bg-emerald-950/15 p-3.5 space-y-2">
              <div class="flex items-center justify-between gap-2 flex-wrap">
                <div class="text-xs font-bold text-emerald-900 dark:text-emerald-200 flex items-center gap-1.5">
                  <i data-lucide="shopping-basket" class="w-3.5 h-3.5 text-emerald-600"></i>
                  <span>所需食材（已勾選 ${checkedCount}/${ings.length} 項加入採買）</span>
                </div>
                <div class="flex items-center gap-2 text-[11px]">
                  <button type="button" id="btn-custom-ing-all" class="underline text-emerald-700 dark:text-emerald-300 cursor-pointer">全選</button>
                  <button type="button" id="btn-custom-ing-none" class="underline text-zinc-500 cursor-pointer">取消</button>
                </div>
              </div>
              <div>${ingRowsHtml}</div>
              <button type="button" id="btn-custom-add-ing-row" class="ui-btn-secondary !h-7 !text-xs w-full">
                <i data-lucide="plus" class="w-3.5 h-3.5"></i>
                <span>新增一項食材</span>
              </button>
            </div>

            <div class="rounded-xl border border-zinc-200/80 dark:border-zinc-800 bg-zinc-50/50 dark:bg-zinc-950/40 p-3.5 space-y-2">
              <div class="flex items-center justify-between gap-2 flex-wrap">
                <span class="text-xs font-bold text-zinc-800 dark:text-zinc-200">調味料清單 (${seas.length})</span>
                <label class="inline-flex items-center gap-1.5 text-[11px] text-zinc-600 dark:text-zinc-300 cursor-pointer select-none">
                  <input type="checkbox" id="chk-custom-include-seas" class="rounded accent-emerald-600" ${customRecipeIncludeSeasonings ? "checked" : ""} />
                  <span>採買時一併加入</span>
                </label>
              </div>
              <div>${seasRowsHtml}</div>
              <button type="button" id="btn-custom-add-seas-row" class="ui-btn-secondary !h-7 !text-xs w-full">
                <i data-lucide="plus" class="w-3.5 h-3.5"></i>
                <span>新增調味料</span>
              </button>
            </div>
          </div>

          <!-- 烹飪步驟編輯區 -->
          <div class="space-y-2.5">
            <div class="flex items-center justify-between gap-2 flex-wrap">
              <span class="text-xs font-bold text-zinc-800 dark:text-zinc-200 flex items-center gap-1.5">
                <i data-lucide="list-ordered" class="w-3.5 h-3.5 text-orange-500"></i>
                <span>食譜流程（可直接微調文字）</span>
              </span>
              <button type="button" id="btn-custom-add-step-row" class="ui-btn-secondary !h-7 !text-xs">
                <i data-lucide="plus" class="w-3 h-3"></i>
                <span>新增步驟</span>
              </button>
            </div>
            <div class="space-y-2">${stepRowsHtml}</div>
          </div>

          <!-- 火候小撇步 -->
          <div>
            <label for="preview-custom-tips" class="form-label">火候與料理小撇步</label>
            <input
              type="text"
              id="preview-custom-tips"
              class="ui-input !text-xs"
              value="${escapeHtml(rec.fire_tips || "")}"
              placeholder="選填火候或成功秘訣..."
            />
          </div>

          <!-- 採買選項與一鍵操作列 -->
          <div class="rounded-xl bg-zinc-50 dark:bg-zinc-950/70 border border-zinc-200/80 dark:border-zinc-800 p-3.5 space-y-3">
            <div class="grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-center">
              <div class="sm:col-span-7 flex items-center gap-2">
                <i data-lucide="map-pin" class="w-4 h-4 text-emerald-600 shrink-0"></i>
                <input
                  type="text"
                  id="input-custom-shop-loc"
                  class="ui-input !h-9 !text-xs flex-1"
                  list="shopping-locations-datalist"
                  value="${escapeHtml(customRecipeShopLocation)}"
                  placeholder="預計採買地點（選填，留空不預設賣場）"
                />
              </div>
              <div class="sm:col-span-5 flex items-center gap-2">
                <label for="select-custom-shop-urgency" class="text-[11px] font-semibold text-zinc-500 shrink-0">採買急迫性</label>
                <select id="select-custom-shop-urgency" class="ui-input !h-9 !text-xs flex-1">
                  <option value="urgent" ${customRecipeShopUrgency === "urgent" ? "selected" : ""}>🔴 緊急（今日必買）</option>
                  <option value="normal" ${customRecipeShopUrgency === "normal" ? "selected" : ""}>🟡 一般（近期購買）</option>
                  <option value="low" ${customRecipeShopUrgency === "low" ? "selected" : ""}>🟢 不急（順路再買）</option>
                </select>
              </div>
            </div>

            <div class="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <button
                type="button"
                id="btn-custom-save-fav-only"
                class="ui-btn-secondary !h-10 !border-rose-300 dark:!border-rose-800 !text-rose-600 dark:!text-rose-300 hover:!bg-rose-50 dark:hover:!bg-rose-950/40"
                ${isSavingCustomRecipe ? "disabled" : ""}
              >
                <i data-lucide="heart" class="w-4 h-4 ${isAlreadyFav ? "fill-current" : ""}"></i>
                <span>${isAlreadyFav ? "更新我的最愛" : "加入我的最愛"}</span>
              </button>

              <button
                type="button"
                id="btn-custom-import-shop-only"
                class="ui-btn-secondary !h-10 !border-emerald-300 dark:!border-emerald-800 !text-emerald-700 dark:!text-emerald-300 hover:!bg-emerald-50 dark:hover:!bg-emerald-950/40"
              >
                <i data-lucide="shopping-cart" class="w-4 h-4"></i>
                <span>加入採買清單 (${checkedCount}${customRecipeIncludeSeasonings && seas.length ? `+${seas.length}` : ""})</span>
              </button>

              <button
                type="button"
                id="btn-custom-save-and-shop"
                class="ui-btn-primary !h-10"
                ${isSavingCustomRecipe ? "disabled" : ""}
              >
                <i data-lucide="${isSavingCustomRecipe ? "loader-2" : "sparkles"}" class="w-4 h-4 ${isSavingCustomRecipe ? "animate-spin" : ""}"></i>
                <span>${isSavingCustomRecipe ? "處理中..." : "收藏最愛＋加入採買"}</span>
              </button>
            </div>
          </div>
        </div>
      `;
    }

    const videoTasks = recipesData?.video_recipe_tasks || [];
    const liveHint = detectClientVideoHint(videoUrlDraft, videoExecutionMode, videoExtraNotesDraft);
    const activeTask =
      activeVideoTask ||
      videoTasks.find((t) => t.status === "queued" || t.status === "running") ||
      null;
    const isTaskRunning = activeTask && (activeTask.status === "queued" || activeTask.status === "running");

    const modeOptions = [
      { value: "auto", label: "🧠 智慧判斷（預設任務；YouTube 改對話）" },
      { value: "gemini_task", label: "🤖 預設 Gemini 背景任務（Agent／長影片）" },
      { value: "gemini_chat", label: "⚡ Gemini 直接對話（快速單輪多模態）" },
    ];

    const liveHintHtml = liveHint
      ? `
        <div class="rounded-xl px-3 py-2 text-xs flex items-center justify-between gap-2 flex-wrap border ${
          liveHint.resolved === "gemini_chat"
            ? "bg-sky-50/80 dark:bg-sky-950/30 border-sky-200/80 dark:border-sky-900/70 text-sky-800 dark:text-sky-200"
            : "bg-violet-50/80 dark:bg-violet-950/30 border-violet-200/80 dark:border-violet-900/70 text-violet-800 dark:text-violet-200"
        }">
          <div class="flex items-center gap-2 min-w-0">
            <span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-white/80 dark:bg-zinc-900/80 border border-current/20 shrink-0">
              ${escapeHtml(liveHint.platformLabel)}
            </span>
            <span class="truncate">${escapeHtml(liveHint.summary)}</span>
          </div>
          <span class="text-[11px] font-semibold shrink-0">
            ${liveHint.resolved === "gemini_chat" ? "⚡ 單純 Gemini 對話" : "🤖 Gemini 背景任務"}
          </span>
        </div>
      `
      : "";

    const activeTaskCardHtml =
      activeTask && (isTaskRunning || activeTask.status === "failed")
        ? `
          <div class="rounded-2xl border p-4 space-y-2 ${
            isTaskRunning
              ? "border-violet-300/90 dark:border-violet-800 bg-violet-50/60 dark:bg-violet-950/25"
              : "border-rose-300/90 dark:border-rose-800 bg-rose-50/60 dark:bg-rose-950/25"
          }">
            <div class="flex items-start justify-between gap-2 flex-wrap">
              <div class="flex items-center gap-2">
                <i data-lucide="${isTaskRunning ? "loader-2" : "alert-circle"}" class="w-4 h-4 ${
            isTaskRunning ? "animate-spin text-violet-600 dark:text-violet-400" : "text-rose-600 dark:text-rose-400"
          } shrink-0"></i>
                <span class="text-xs font-bold ${
                  isTaskRunning ? "text-violet-900 dark:text-violet-200" : "text-rose-800 dark:text-rose-200"
                }">
                  ${
                    isTaskRunning
                      ? `${activeTask.resolved_mode === "gemini_chat" ? "Gemini 直接對話解析中" : "Gemini 背景任務執行中"}（${escapeHtml(activeTask.platform_label || activeTask.platform)}）`
                      : `影片解析未完成（${escapeHtml(activeTask.platform_label || activeTask.platform)}）`
                  }
                </span>
              </div>
              <span class="text-[11px] text-zinc-500 dark:text-zinc-400">${escapeHtml(activeTask.gemini_engine || "")}</span>
            </div>
            <div class="text-xs ${
              isTaskRunning ? "text-violet-800 dark:text-violet-300" : "text-rose-700 dark:text-rose-300"
            } leading-relaxed">
              ${escapeHtml(isTaskRunning ? activeTask.progress_message || "正在解析影片內容..." : activeTask.error_message || "解析失敗")}
            </div>
            ${
              activeTask.mode_reason
                ? `<div class="text-[11px] text-zinc-500 dark:text-zinc-400">執行策略：${escapeHtml(activeTask.mode_reason)}</div>`
                : ""
            }
          </div>
        `
        : "";

    const recentTasksHtml = videoTasks.length
      ? `
        <div class="rounded-2xl border border-zinc-200/80 dark:border-zinc-800 bg-zinc-50/50 dark:bg-zinc-950/40 p-3.5 space-y-2.5">
          <div class="flex items-center justify-between gap-2">
            <span class="text-xs font-bold text-zinc-700 dark:text-zinc-200 flex items-center gap-1.5">
              <i data-lucide="history" class="w-3.5 h-3.5 text-orange-500"></i>
              <span>近期影片產譜任務 (${videoTasks.length})</span>
            </span>
            <span class="text-[11px] text-zinc-400">點擊已完成項目可載入編輯</span>
          </div>
          <div class="space-y-1.5">
            ${videoTasks
              .slice(0, 6)
              .map((t) => {
                const isDone = t.status === "completed" && t.recipe;
                const isRun = t.status === "queued" || t.status === "running";
                const statusPill = isDone
                  ? `<span class="px-1.5 py-0.5 rounded text-[10px] font-bold bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300">${t.favorited ? "❤️ 已入最愛" : "完成"}</span>`
                  : isRun
                  ? `<span class="px-1.5 py-0.5 rounded text-[10px] font-bold bg-violet-100 dark:bg-violet-950 text-violet-700 dark:text-violet-300">執行中</span>`
                  : `<span class="px-1.5 py-0.5 rounded text-[10px] font-bold bg-rose-100 dark:bg-rose-950 text-rose-700 dark:text-rose-300">未完成</span>`;
                const modePill =
                  t.resolved_mode === "gemini_chat"
                    ? `<span class="text-[10px] text-sky-600 dark:text-sky-400 font-semibold">⚡ 對話</span>`
                    : `<span class="text-[10px] text-violet-600 dark:text-violet-400 font-semibold">🤖 任務</span>`;
                const displayTitle = t.recipe?.title || t.url;
                return `
                  <div class="flex items-center justify-between gap-2 rounded-xl border border-zinc-200/70 dark:border-zinc-800 bg-white dark:bg-zinc-900 px-3 py-2 text-xs">
                    <button
                      type="button"
                      class="flex items-center gap-2 min-w-0 flex-1 text-left ${isDone ? "cursor-pointer hover:text-orange-600 dark:hover:text-orange-400" : "cursor-default"}"
                      ${isDone ? `data-load-video-task="${escapeHtml(t.task_id)}"` : ""}
                    >
                      ${statusPill}
                      ${modePill}
                      <span class="font-semibold truncate">${escapeHtml(displayTitle)}</span>
                      <span class="text-[10px] text-zinc-400 shrink-0 hidden sm:inline">${escapeHtml(formatDateTimeShort(t.created_at))}</span>
                    </button>
                    <div class="flex items-center gap-1 shrink-0">
                      <a
                        href="${escapeHtml(t.url)}"
                        target="_blank"
                        rel="noopener noreferrer"
                        class="icon-btn !w-7 !h-7 text-zinc-400 hover:text-orange-600"
                        title="開啟原始影片連結"
                      >
                        <i data-lucide="external-link" class="w-3.5 h-3.5"></i>
                      </a>
                      <button
                        type="button"
                        class="icon-btn !w-7 !h-7 text-zinc-400 hover:text-rose-600"
                        data-delete-video-task="${escapeHtml(t.task_id)}"
                        title="刪除這筆任務紀錄"
                      >
                        <i data-lucide="x" class="w-3.5 h-3.5"></i>
                      </button>
                    </div>
                  </div>
                `;
              })
              .join("")}
          </div>
        </div>
      `
      : "";

    const videoFormHtml = `
      <form id="custom-video-recipe-form" class="rounded-2xl border border-violet-200/90 dark:border-violet-900/70 bg-gradient-to-br from-violet-50/50 via-orange-50/30 to-white dark:from-violet-950/25 dark:via-orange-950/15 dark:to-zinc-900/70 p-4 space-y-3.5">
        <div class="flex items-start justify-between gap-2 flex-wrap">
          <div>
            <h3 class="text-sm font-bold text-zinc-900 dark:text-zinc-50 flex items-center gap-1.5">
              <i data-lucide="video" class="w-4 h-4 text-violet-600 dark:text-violet-400"></i>
              <span>貼上 YouTube / Instagram 影片連結，自動產出食譜並收藏</span>
            </h3>
            <p class="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
              預設採用 <strong>Gemini 背景任務</strong> 執行；若判斷可單純用 <strong>Gemini 對話</strong> 完成（如 YouTube 公開影片直接看片），將自動改用對話模式加速完成，並自動整理為網站格式且加入「我的最愛」！
            </p>
          </div>
        </div>

        <div class="space-y-2">
          <label for="input-video-recipe-url" class="form-label">影片連結（YouTube / Shorts / Instagram Reels / 貼文）</label>
          <div class="flex items-center gap-2">
            <input
              type="text"
              id="input-video-recipe-url"
              class="ui-input flex-1"
              value="${escapeHtml(videoUrlDraft)}"
              placeholder="貼上 https://www.youtube.com/watch?v=... 或 https://www.instagram.com/reel/..."
              required
            />
            <button
              type="button"
              id="btn-paste-video-url"
              class="ui-btn-secondary !h-10 !px-3 shrink-0"
              title="從剪貼簿貼上連結"
            >
              <i data-lucide="clipboard-paste" class="w-4 h-4"></i>
              <span class="hidden sm:inline">貼上</span>
            </button>
          </div>
          <div id="video-url-live-hint">${liveHintHtml}</div>
        </div>

        <div class="grid grid-cols-1 sm:grid-cols-12 gap-3">
          <div class="sm:col-span-6">
            <label for="select-video-exec-mode" class="form-label">Gemini 執行方式</label>
            <select id="select-video-exec-mode" class="ui-input !text-xs">
              ${modeOptions
                .map(
                  (m) =>
                    `<option value="${m.value}" ${m.value === videoExecutionMode ? "selected" : ""}>${escapeHtml(m.label)}</option>`
                )
                .join("")}
            </select>
          </div>
          <div class="sm:col-span-3">
            <label for="select-video-recipe-type" class="form-label">料理類型</label>
            <select id="select-video-recipe-type" class="ui-input !text-xs">
              ${typeOptions
                .map(
                  (o) =>
                    `<option value="${o.value}" ${o.value === customRecipeDishTypeHint ? "selected" : ""}>${escapeHtml(o.label)}</option>`
                )
                .join("")}
            </select>
          </div>
          <div class="sm:col-span-3">
            <label for="select-video-recipe-servings" class="form-label">目標份量</label>
            <select id="select-video-recipe-servings" class="ui-input !text-xs">
              ${servingOptions
                .map(
                  (s) =>
                    `<option value="${escapeHtml(s)}" ${s === customRecipeServingsDraft ? "selected" : ""}>${escapeHtml(s)}</option>`
                )
                .join("")}
            </select>
          </div>
        </div>

        <div>
          <label for="textarea-video-extra-notes" class="form-label">補充貼文文案／備註（選填；若 IG 為私人帳號或僅想補強份量可貼在此）</label>
          <textarea
            id="textarea-video-extra-notes"
            rows="2"
            class="ui-input !h-auto !py-2 text-xs leading-relaxed resize-y"
            placeholder="可留空。若為私人 IG 貼文或有想特別註記的口味調整（如少鹽、不吃辣），可直接貼上..."
          >${escapeHtml(videoExtraNotesDraft)}</textarea>
        </div>

        <div class="pt-2 border-t border-violet-200/60 dark:border-violet-900/50 flex items-center justify-between gap-3 flex-wrap">
          <label class="inline-flex items-center gap-2 text-xs font-semibold text-rose-700 dark:text-rose-300 cursor-pointer select-none">
            <input
              type="checkbox"
              id="chk-video-auto-favorite"
              class="w-4 h-4 rounded accent-rose-600"
              ${videoAutoFavorite ? "checked" : ""}
            />
            <span>整理成網站食譜格式後，自動加入「我的最愛」❤️</span>
          </label>

          <button
            type="submit"
            id="btn-submit-video-recipe"
            class="ui-btn-primary !h-10 !px-4"
            ${isSubmittingVideoRecipe || isTaskRunning ? "disabled" : ""}
          >
            <i data-lucide="${isSubmittingVideoRecipe || isTaskRunning ? "loader-2" : "sparkles"}" class="w-4 h-4 ${isSubmittingVideoRecipe || isTaskRunning ? "animate-spin" : ""}"></i>
            <span>${
              isSubmittingVideoRecipe
                ? "正在呼叫 Gemini 解析影片..."
                : isTaskRunning
                ? "Gemini 背景任務執行中..."
                : "自動產出食譜並加入最愛"
            }</span>
          </button>
        </div>
      </form>
      ${activeTaskCardHtml}
      ${recentTasksHtml}
    `;

    const textFormHtml = `
      <form id="custom-recipe-parse-form" class="rounded-2xl border border-orange-200/80 dark:border-orange-900/70 bg-orange-50/35 dark:bg-orange-950/15 p-4 space-y-3.5">
        <div class="flex items-start justify-between gap-2 flex-wrap">
          <div>
            <h3 class="text-sm font-bold text-zinc-900 dark:text-zinc-50 flex items-center gap-1.5">
              <i data-lucide="pen-line" class="w-4 h-4 text-orange-600 dark:text-orange-400"></i>
              <span>填入自己的食譜筆記，自動判斷菜名並整理流程</span>
            </h3>
            <p class="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
              可直接貼上隨手筆記或 LINE／影片文字，系統會自動判斷菜名、萃取食材（方便加入採買清單），並視需要幫您修飾料理步驟！
            </p>
          </div>
          <div class="flex items-center gap-1.5 flex-wrap">
            ${exampleBtnsHtml}
          </div>
        </div>

        <div class="grid grid-cols-1 sm:grid-cols-12 gap-3">
          <div class="sm:col-span-5">
            <label for="input-custom-recipe-title" class="form-label">菜名（選填，留空將自動判斷）</label>
            <input
              type="text"
              id="input-custom-recipe-title"
              class="ui-input"
              value="${escapeHtml(customRecipeTitleDraft)}"
              placeholder="留空由系統自動命名..."
            />
          </div>
          <div class="sm:col-span-4">
            <label for="select-custom-recipe-type" class="form-label">料理類型</label>
            <select id="select-custom-recipe-type" class="ui-input !text-xs">
              ${typeOptions
                .map(
                  (o) => `<option value="${o.value}" ${o.value === customRecipeDishTypeHint ? "selected" : ""}>${escapeHtml(o.label)}</option>`
                )
                .join("")}
            </select>
          </div>
          <div class="sm:col-span-3">
            <label for="select-custom-recipe-servings" class="form-label">份量</label>
            <select id="select-custom-recipe-servings" class="ui-input !text-xs">
              ${servingOptions
                .map((s) => `<option value="${escapeHtml(s)}" ${s === customRecipeServingsDraft ? "selected" : ""}>${escapeHtml(s)}</option>`)
                .join("")}
            </select>
          </div>
        </div>

        <div>
          <label for="input-custom-recipe-ings" class="form-label">所需食材（選填，寫在下方食譜內文也會自動萃取）</label>
          <input
            type="text"
            id="input-custom-recipe-ings"
            class="ui-input"
            value="${escapeHtml(customRecipeIngredientsDraft)}"
            placeholder="例如：松阪豬 220g、青蔥 4 支、蒜頭 3 瓣（可留空直接貼在下方）"
          />
        </div>

        <div>
          <label for="textarea-custom-recipe-raw" class="form-label">食譜做法或完整筆記</label>
          <textarea
            id="textarea-custom-recipe-raw"
            rows="5"
            class="ui-input !h-auto !py-2.5 leading-relaxed resize-y"
            placeholder="直接輸入或貼上您的食譜，例如：&#10;雞腿肉切塊先煎到雞皮金黃，放杏鮑菇跟薑片炒香，加麻油、醬油膏、米酒、冰糖收汁，最後拌入九層塔起鍋..."
            required
          >${escapeHtml(customRecipeRawDraft)}</textarea>
        </div>

        <div class="pt-2 border-t border-orange-200/60 dark:border-orange-900/50 flex items-center justify-between gap-3 flex-wrap">
          <label class="inline-flex items-center gap-2 text-xs font-medium text-zinc-700 dark:text-zinc-300 cursor-pointer select-none">
            <input
              type="checkbox"
              id="chk-custom-recipe-polish"
              class="w-4 h-4 rounded accent-orange-600"
              ${customRecipePolishEnabled ? "checked" : ""}
            />
            <span>自動幫我修飾與優化食譜流程（整理順序、補齊備料與火候建議）</span>
          </label>

          <button
            type="submit"
            id="btn-parse-custom-recipe"
            class="ui-btn-primary !h-10 !px-4"
            ${isParsingCustomRecipe ? "disabled" : ""}
          >
            <i data-lucide="${isParsingCustomRecipe ? "loader-2" : "wand-sparkles"}" class="w-4 h-4 ${isParsingCustomRecipe ? "animate-spin" : ""}"></i>
            <span>${isParsingCustomRecipe ? "智慧分析與整理中..." : "自動判斷菜名與整理食譜"}</span>
          </button>
        </div>
      </form>
    `;

    return `
      <div class="space-y-4">
        <!-- 子模式切換：影片連結自動產譜 / 文字筆記整理 -->
        <div class="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            data-custom-submode="video"
            class="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold border transition-all cursor-pointer ${
              customRecipeSubMode === "video"
                ? "bg-violet-600 text-white border-violet-600 shadow-sm"
                : "bg-white dark:bg-zinc-900 text-zinc-700 dark:text-zinc-300 border-zinc-200 dark:border-zinc-700 hover:border-violet-400"
            }"
          >
            <i data-lucide="video" class="w-3.5 h-3.5"></i>
            <span>影片連結產譜（YouTube / IG）</span>
            ${isTaskRunning ? `<span class="w-2 h-2 rounded-full bg-amber-300 animate-pulse"></span>` : ""}
          </button>
          <button
            type="button"
            data-custom-submode="text"
            class="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold border transition-all cursor-pointer ${
              customRecipeSubMode === "text"
                ? "bg-orange-600 text-white border-orange-600 shadow-sm"
                : "bg-white dark:bg-zinc-900 text-zinc-700 dark:text-zinc-300 border-zinc-200 dark:border-zinc-700 hover:border-orange-400"
            }"
          >
            <i data-lucide="pen-line" class="w-3.5 h-3.5"></i>
            <span>文字筆記整理</span>
          </button>
        </div>

        ${customRecipeSubMode === "video" ? videoFormHtml : textFormHtml}

        ${previewHtml}
      </div>
    `;
  },

  renderFavoritesListHtml(favorites = [], favoriteMealSets = [], query = "", filterType = "all") {
    const q = String(query || "").trim().toLowerCase();

    const filteredSets =
      filterType === "all" || filterType === "meal_sets"
        ? favoriteMealSets.filter((ms) => {
            if (!q) return true;
            const hay = [
              ms.title,
              ms.subtitle,
              ...(ms.meal_set?.dishes || []).map((d) => d.title),
            ]
              .join(" ")
              .toLowerCase();
            return hay.includes(q);
          })
        : [];

    const filteredRecipes =
      filterType === "meal_sets"
        ? []
        : favorites.filter((f) => {
            const r = f.recipe || {};
            const soup = isSoupRecipe(r);
            const isCustom = Boolean(r.is_custom) || String(f.source_label || "").includes("自訂");
            if (filterType === "custom" && !isCustom) return false;
            if (filterType === "soups" && !soup) return false;
            if (filterType === "dishes" && soup) return false;
            if (!q) return true;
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
          });

    if (!favorites.length && !favoriteMealSets.length) {
      return `
        <div class="rounded-xl border border-dashed border-zinc-300 dark:border-zinc-700 p-8 text-center space-y-2.5">
          <i data-lucide="heart" class="w-6 h-6 mx-auto text-rose-400"></i>
          <div class="text-sm font-semibold">尚無永久收藏的食譜或套餐</div>
          <p class="text-xs text-zinc-500 dark:text-zinc-400">點擊料理愛心，或前往「自訂食譜」填入自己的私房菜並收藏，永久保留於此。</p>
          <button type="button" class="ui-btn-primary !h-8 !text-xs" data-recipe-tab="custom_recipe">
            <i data-lucide="pen-line" class="w-3.5 h-3.5"></i>
            <span>立即填入自訂食譜</span>
          </button>
        </div>
      `;
    }

    if (!filteredSets.length && !filteredRecipes.length) {
      return `
        <div class="rounded-xl border border-dashed border-zinc-300 dark:border-zinc-700 p-6 text-center space-y-2">
          <div class="text-sm font-semibold">找不到符合「${escapeHtml(query || "目前分類")}」的收藏食譜</div>
          <button type="button" class="ui-btn-secondary !h-8 !text-xs" id="btn-fav-reset-empty-filter">顯示全部收藏</button>
        </div>
      `;
    }

    const setsBlock = filteredSets.length
      ? `
        <div class="space-y-2.5">
          ${filterType === "all" ? `<div class="text-[11px] font-bold uppercase tracking-wider text-teal-700 dark:text-teal-400 px-0.5">三菜一湯套餐 (${filteredSets.length})</div>` : ""}
          ${filteredSets
            .map((favSet) =>
              this.renderMealSetCardHtml(favSet.meal_set, {
                compactFavoriteCard: true,
                savedAt: favSet.saved_at,
              })
            )
            .join("")}
        </div>
      `
      : "";

    const recipesBlock = filteredRecipes.length
      ? `
        <div class="space-y-2.5">
          ${filterType === "all" && filteredSets.length ? `<div class="text-[11px] font-bold uppercase tracking-wider text-zinc-500 px-0.5 pt-2">單道食譜 (${filteredRecipes.length})</div>` : ""}
          ${filteredRecipes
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
      `
      : "";

    return `<div class="space-y-4">${setsBlock}${recipesBlock}</div>`;
  },

  renderFavoritesHtml(favorites = [], favoriteMealSets = []) {
    const customCount = favorites.filter(
      (f) => Boolean(f.recipe?.is_custom) || String(f.source_label || "").includes("自訂")
    ).length;
    const totalCount = favorites.length + favoriteMealSets.length;
    const filterPills = [
      { value: "all", label: `全部 (${totalCount})` },
      { value: "custom", label: `✍️ 自訂食譜 (${customCount})` },
      { value: "meal_sets", label: `🍲 三菜一湯 (${favoriteMealSets.length})` },
      { value: "dishes", label: `🍳 家常菜 (${favorites.filter((f) => !isSoupRecipe(f.recipe)).length})` },
      { value: "soups", label: `🥣 湯品 (${favorites.filter((f) => isSoupRecipe(f.recipe)).length})` },
    ];

    const searchDockHtml =
      totalCount > 0
        ? `
          <div class="ui-search-dock space-y-3" data-search-theme="rose">
            <div class="flex items-center justify-between gap-2 flex-wrap">
              <div class="flex items-center gap-2 flex-wrap">
                <span class="ui-search-dock-pill">
                  <i data-lucide="search" class="w-3.5 h-3.5"></i>
                  <span>搜尋我的最愛食譜</span>
                </span>
                <span class="text-xs text-zinc-500 dark:text-zinc-400">可搜菜名、食材、分類或自訂食譜</span>
              </div>
              <div class="flex items-center gap-2">
                <span id="fav-search-count-badge" class="text-xs font-bold text-rose-700 dark:text-rose-300 tabular-nums">共 ${totalCount} 筆收藏</span>
                <kbd class="ui-search-kbd" title="按 / 快速聚焦搜尋欄">/</kbd>
              </div>
            </div>

            <div class="ui-search-shell">
              <span class="ui-search-icon-badge">
                <i data-lucide="search" class="w-4 h-4"></i>
              </span>
              <input
                type="search"
                id="input-fav-search"
                data-module-search-input
                class="ui-search-input"
                placeholder="輸入菜名、食材或標籤，例如：松阪豬、雞湯、自訂食譜..."
                value="${escapeHtml(favoriteSearchQuery)}"
                autocomplete="off"
              />
              <button
                type="button"
                id="btn-fav-search-clear"
                class="ui-search-clear-btn ${favoriteSearchQuery ? "" : "hidden"}"
                aria-label="清除搜尋"
              >
                <i data-lucide="x" class="w-3.5 h-3.5"></i>
                <span>清除</span>
              </button>
            </div>

            <div class="flex items-center gap-1.5 flex-wrap" role="tablist" aria-label="收藏分類篩選">
              ${filterPills
                .map(
                  (opt) => `
                <button
                  type="button"
                  data-fav-filter-pill="${opt.value}"
                  class="px-3 py-1 rounded-full text-xs font-semibold border transition-all cursor-pointer ${
                    opt.value === favoriteFilterType
                      ? "bg-rose-600 text-white border-rose-600 shadow-xs"
                      : "bg-white dark:bg-zinc-900 text-zinc-600 dark:text-zinc-300 border-zinc-200 dark:border-zinc-700 hover:border-rose-400"
                  }"
                >${escapeHtml(opt.label)}</button>
              `
                )
                .join("")}
            </div>
          </div>
        `
        : "";

    return `
      <div class="space-y-3.5">
        ${searchDockHtml}
        <div id="favorites-list-container">
          ${this.renderFavoritesListHtml(favorites, favoriteMealSets, favoriteSearchQuery, favoriteFilterType)}
        </div>
      </div>
    `;
  },

  renderHistoryTimelineHtml(historyBatches = [], query = "") {
    const q = String(query || "").trim().toLowerCase();
    const filteredBatches = historyBatches
      .map((batch) => {
        if (!q) return batch;
        const matchedRecipes = (batch.recipes || []).filter((r) => {
          const hay = [
            r.title,
            r.category,
            r.subtitle,
            ...(r.tags || []),
            ...(r.ingredients || []).map((i) => i.name),
          ]
            .join(" ")
            .toLowerCase();
          return hay.includes(q);
        });
        return { ...batch, recipes: matchedRecipes };
      })
      .filter((b) => (b.recipes || []).length > 0);

    if (!filteredBatches.length) {
      return `
        <div class="rounded-xl border border-dashed border-zinc-300 dark:border-zinc-700 p-6 text-center text-sm text-zinc-500">
          今日歷史中找不到符合「${escapeHtml(query)}」的料理
        </div>
      `;
    }

    return filteredBatches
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
            const soup = isSoupRecipe(r);
            const encodedRecipe = encodeURIComponent(JSON.stringify(r));
            const encodedSource = encodeURIComponent(sourceLabel);
            return `
              <div
                class="rounded-xl border ${favorited ? "border-rose-200 dark:border-rose-900 bg-rose-50/40 dark:bg-rose-950/20" : soup ? "border-teal-200/80 dark:border-teal-900 bg-teal-50/30 dark:bg-teal-950/20" : "border-zinc-200/80 dark:border-zinc-800 bg-zinc-50/60 dark:bg-zinc-950/60"} hover:border-zinc-400 dark:hover:border-zinc-600 p-3 cursor-pointer transition-all flex flex-col justify-between gap-1.5"
                data-recipe-json="${encodedRecipe}"
                data-recipe-source="${encodedSource}"
                role="button"
                tabindex="0"
              >
                <div class="flex items-start justify-between gap-2">
                  <div class="text-xs font-bold text-zinc-900 dark:text-zinc-100 leading-snug">
                    ${soup ? `<span class="text-teal-600 dark:text-teal-400">[湯]</span> ` : `${rIdx + 1}. `}${escapeHtml(r.title)}
                  </div>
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
                ${bIdx === 0 && !q ? `<span class="text-[11px] font-semibold text-emerald-600 dark:text-emerald-400">最新一輪</span>` : ""}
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
  },

  renderHistoryHtml(historyBatches = []) {
    if (!historyBatches.length) {
      return `<p class="py-8 text-center text-sm text-zinc-500">今日尚無歷史紀錄。</p>`;
    }

    const totalDishCount = historyBatches.reduce((sum, b) => sum + (b.recipes || []).length, 0);

    return `
      <div class="space-y-4">
        <div class="ui-search-dock space-y-2.5" data-search-theme="amber">
          <div class="flex items-center justify-between gap-2 flex-wrap">
            <span class="ui-search-dock-pill">
              <i data-lucide="search" class="w-3.5 h-3.5"></i>
              <span>搜尋今日推薦歷史</span>
            </span>
            <div class="flex items-center gap-2">
              <span class="text-xs font-semibold text-amber-800 dark:text-amber-300 tabular-nums">${historyBatches.length} 輪 · ${totalDishCount} 道料理</span>
              <kbd class="ui-search-kbd" title="按 / 快速聚焦搜尋欄">/</kbd>
            </div>
          </div>
          <div class="ui-search-shell">
            <span class="ui-search-icon-badge">
              <i data-lucide="search" class="w-4 h-4"></i>
            </span>
            <input
              type="search"
              id="input-history-search"
              data-module-search-input
              class="ui-search-input"
              placeholder="搜尋今日曾推薦過的菜名或食材，如：雞腿、豆腐、湯..."
              value="${escapeHtml(historySearchQuery)}"
              autocomplete="off"
            />
            <button
              type="button"
              id="btn-history-search-clear"
              class="ui-search-clear-btn ${historySearchQuery ? "" : "hidden"}"
            >
              <i data-lucide="x" class="w-3.5 h-3.5"></i>
              <span>清除</span>
            </button>
          </div>
        </div>

        <div class="flex items-center justify-between gap-2 flex-wrap text-xs text-zinc-500">
          <span>點愛心即可永久儲存至「我的最愛」，不受每日 00:00 清空影響</span>
          ${
            historyBatches.length > 1
              ? `<button type="button" class="ui-btn-secondary !h-7 !text-xs" id="btn-clear-old-history">僅保留最新一輪</button>`
              : ""
          }
        </div>
        <div id="history-timeline-container" class="space-y-5 max-h-[540px] overflow-y-auto custom-scrollbar pr-1">
          ${this.renderHistoryTimelineHtml(historyBatches, historySearchQuery)}
        </div>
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

    scopeEl.querySelectorAll("[data-edit-custom-recipe]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const raw = btn.getAttribute("data-edit-custom-recipe");
        if (!raw) return;
        const recipe = JSON.parse(decodeURIComponent(raw));
        this.loadRecipeIntoCustomEditor(recipe);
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

    scopeEl.querySelectorAll("[data-toggle-fav-meal-set]").forEach((btn) => {
      btn.addEventListener("click", async (e) => {
        e.stopPropagation();
        const raw = btn.getAttribute("data-toggle-fav-meal-set");
        const src = btn.getAttribute("data-meal-set-source");
        if (!raw) return;
        const ms = JSON.parse(decodeURIComponent(raw));
        const sourceLabel = src ? decodeURIComponent(src) : "三菜一湯套餐";
        await this.toggleFavoriteMealSet(ms, sourceLabel);
      });
    });

    scopeEl.querySelectorAll("[data-open-meal-set]").forEach((el) => {
      el.addEventListener("click", (e) => {
        e.stopPropagation();
        const raw = el.getAttribute("data-open-meal-set");
        const src = el.getAttribute("data-meal-set-source");
        if (!raw) return;
        const ms = JSON.parse(decodeURIComponent(raw));
        const sourceLabel = src ? decodeURIComponent(src) : "三菜一湯套餐";
        this.openMealSetModal(ms, sourceLabel);
      });
    });

    scopeEl.querySelectorAll("[data-quick-import-meal-set]").forEach((btn) => {
      btn.addEventListener("click", async (e) => {
        e.stopPropagation();
        const raw = btn.getAttribute("data-quick-import-meal-set");
        if (!raw) return;
        const ms = JSON.parse(decodeURIComponent(raw));
        await this.importMealSetToShoppingList(ms, "");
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

    // 最新推薦：類型下拉選單切換即時換新一輪
    const latestModeSelect = currentContainer.querySelector("#select-latest-mode");
    if (latestModeSelect) {
      latestModeSelect.addEventListener("change", async () => {
        latestModeDraft = latestModeSelect.value;
        const genBtn = currentContainer.querySelector("#btn-generate-recipes");
        if (genBtn) {
          genBtn.disabled = true;
          genBtn.innerHTML = `<i data-lucide="loader-2" class="w-3.5 h-3.5 animate-spin"></i><span>生成中</span>`;
          refreshIcons();
        }
        await this.triggerNewBatch(latestModeDraft);
      });
    }

    const genBtn = currentContainer.querySelector("#btn-generate-recipes");
    if (genBtn) {
      genBtn.addEventListener("click", async () => {
        genBtn.disabled = true;
        genBtn.innerHTML = `<i data-lucide="loader-2" class="w-3.5 h-3.5 animate-spin"></i><span>生成中</span>`;
        refreshIcons();
        await this.triggerNewBatch(latestModeDraft);
      });
    }

    // 三菜一湯：子分頁切換 & 份量 & 換一套
    currentContainer.querySelectorAll("[data-mealset-sub]").forEach((btn) => {
      btn.addEventListener("click", () => {
        mealSetSubTab = btn.getAttribute("data-mealset-sub");
        this.render();
      });
    });

    const msServSelect = currentContainer.querySelector("#select-mealset-servings");
    if (msServSelect) {
      msServSelect.addEventListener("change", () => {
        mealSetServingsDraft = msServSelect.value;
      });
    }

    const regenMsBtn = currentContainer.querySelector("#btn-header-regen-mealset");
    if (regenMsBtn) {
      regenMsBtn.addEventListener("click", async () => {
        regenMsBtn.disabled = true;
        regenMsBtn.innerHTML = `<i data-lucide="loader-2" class="w-3.5 h-3.5 animate-spin"></i><span>規劃中</span>`;
        refreshIcons();
        await this.regenerateDailyMealSet();
      });
    }

    const jumpFavComposerBtn = currentContainer.querySelector("#btn-jump-fav-composer");
    if (jumpFavComposerBtn) {
      jumpFavComposerBtn.addEventListener("click", () => {
        activeTab = "mealset";
        mealSetSubTab = "from_favorites";
        this.render();
      });
    }

    // 從我的最愛組合三菜一湯：勾選最愛料理
    currentContainer.querySelectorAll("[data-toggle-fav-builder-key]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const key = decodeURIComponent(btn.getAttribute("data-toggle-fav-builder-key"));
        const idx = favBuilderSelectedKeys.indexOf(key);
        if (idx >= 0) {
          favBuilderSelectedKeys.splice(idx, 1);
          this.render();
          return;
        }
        const favMap = new Map((recipesData?.favorites || []).map((f) => [f.recipe_key, f]));
        const target = favMap.get(key);
        if (!target) return;
        const targetIsSoup = isSoupRecipe(target.recipe);
        const curObjs = favBuilderSelectedKeys.map((k) => favMap.get(k)).filter(Boolean);
        const curDishCount = curObjs.filter((f) => !isSoupRecipe(f.recipe)).length;
        const curSoupCount = curObjs.filter((f) => isSoupRecipe(f.recipe)).length;

        if (targetIsSoup && curSoupCount >= 1) {
          showToast("三菜一湯最多選擇 1 道湯品，請先取消原本選中的湯");
          return;
        }
        if (!targetIsSoup && curDishCount >= 3) {
          showToast("三菜一湯最多選擇 3 道菜，請先取消其中一道再換選");
          return;
        }
        favBuilderSelectedKeys.push(key);
        this.render();
      });
    });

    currentContainer.querySelector("#btn-fav-builder-clear")?.addEventListener("click", () => {
      favBuilderSelectedKeys = [];
      this.render();
    });

    const autoFillChk = currentContainer.querySelector("#chk-fav-auto-fill");
    if (autoFillChk) {
      autoFillChk.addEventListener("change", () => {
        favBuilderAutoFill = autoFillChk.checked;
        this.render();
      });
    }

    const runFavCompose = async (btnEl, smartAutoPick) => {
      if (btnEl) {
        btnEl.disabled = true;
        btnEl.innerHTML = `<i data-lucide="loader-2" class="w-3.5 h-3.5 animate-spin"></i><span>規劃套餐中...</span>`;
        refreshIcons();
      }
      const ok = await this.buildMealSetFromFavorites(smartAutoPick);
      if (!ok) this.render();
    };

    currentContainer.querySelector("#btn-fav-compose-submit")?.addEventListener("click", (e) => {
      runFavCompose(e.currentTarget, false);
    });
    currentContainer.querySelector("#btn-fav-smart-compose")?.addEventListener("click", (e) => {
      runFavCompose(e.currentTarget, true);
    });
    currentContainer.querySelector("#btn-header-smart-fav-set")?.addEventListener("click", (e) => {
      runFavCompose(e.currentTarget, true);
    });

    currentContainer.querySelectorAll("[data-select-custom-mealset]").forEach((btn) => {
      btn.addEventListener("click", () => {
        selectedCustomMealSetId = parseInt(btn.getAttribute("data-select-custom-mealset"), 10);
        this.render();
      });
    });
    currentContainer.querySelectorAll("[data-delete-custom-mealset]").forEach((btn) => {
      btn.addEventListener("click", async (e) => {
        e.stopPropagation();
        const id = parseInt(btn.getAttribute("data-delete-custom-mealset"), 10);
        await this.deleteCustomMealSet(id);
      });
    });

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

    currentContainer.querySelectorAll("[data-quick-add-ing]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const ing = btn.getAttribute("data-quick-add-ing");
        await this.addUserIngredients(ing);
      });
    });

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

    const servSelect = currentContainer.querySelector("#select-custom-servings");
    const prefSelect = currentContainer.querySelector("#select-custom-preference");
    if (servSelect) servSelect.addEventListener("change", () => (servingsDraft = servSelect.value));
    if (prefSelect) prefSelect.addEventListener("change", () => (preferenceDraft = prefSelect.value));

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

    // 自訂食譜：子模式切換（影片連結產譜 / 文字筆記整理）與表單互動綁定
    currentContainer.querySelectorAll("[data-custom-submode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const mode = btn.getAttribute("data-custom-submode");
        if (mode === "video" || mode === "text") {
          customRecipeSubMode = mode;
          this.render();
        }
      });
    });

    const updateLiveVideoHintDom = () => {
      const box = currentContainer.querySelector("#video-url-live-hint");
      if (!box) return;
      const hint = detectClientVideoHint(videoUrlDraft, videoExecutionMode, videoExtraNotesDraft);
      if (!hint) {
        box.innerHTML = "";
        return;
      }
      const cls =
        hint.resolved === "gemini_chat"
          ? "bg-sky-50/80 dark:bg-sky-950/30 border-sky-200/80 dark:border-sky-900/70 text-sky-800 dark:text-sky-200"
          : "bg-violet-50/80 dark:bg-violet-950/30 border-violet-200/80 dark:border-violet-900/70 text-violet-800 dark:text-violet-200";
      box.innerHTML = `
        <div class="rounded-xl px-3 py-2 text-xs flex items-center justify-between gap-2 flex-wrap border ${cls}">
          <div class="flex items-center gap-2 min-w-0">
            <span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-white/80 dark:bg-zinc-900/80 border border-current/20 shrink-0">
              ${escapeHtml(hint.platformLabel)}
            </span>
            <span class="truncate">${escapeHtml(hint.summary)}</span>
          </div>
          <span class="text-[11px] font-semibold shrink-0">
            ${hint.resolved === "gemini_chat" ? "⚡ 單純 Gemini 對話" : "🤖 Gemini 背景任務"}
          </span>
        </div>
      `;
    };

    const videoUrlIn = currentContainer.querySelector("#input-video-recipe-url");
    const videoModeSel = currentContainer.querySelector("#select-video-exec-mode");
    const videoTypeSel = currentContainer.querySelector("#select-video-recipe-type");
    const videoServSel = currentContainer.querySelector("#select-video-recipe-servings");
    const videoNotesArea = currentContainer.querySelector("#textarea-video-extra-notes");
    const videoAutoFavChk = currentContainer.querySelector("#chk-video-auto-favorite");

    videoUrlIn?.addEventListener("input", () => {
      videoUrlDraft = videoUrlIn.value;
      updateLiveVideoHintDom();
    });
    videoModeSel?.addEventListener("change", () => {
      videoExecutionMode = videoModeSel.value;
      updateLiveVideoHintDom();
    });
    videoTypeSel?.addEventListener("change", () => (customRecipeDishTypeHint = videoTypeSel.value));
    videoServSel?.addEventListener("change", () => (customRecipeServingsDraft = videoServSel.value));
    videoNotesArea?.addEventListener("input", () => {
      videoExtraNotesDraft = videoNotesArea.value;
      updateLiveVideoHintDom();
    });
    videoAutoFavChk?.addEventListener("change", () => (videoAutoFavorite = videoAutoFavChk.checked));

    currentContainer.querySelector("#btn-paste-video-url")?.addEventListener("click", async () => {
      try {
        if (navigator.clipboard && navigator.clipboard.readText) {
          const clip = await navigator.clipboard.readText();
          if (clip && clip.trim()) {
            videoUrlDraft = clip.trim();
            if (videoUrlIn) videoUrlIn.value = videoUrlDraft;
            updateLiveVideoHintDom();
            showToast("已貼上影片連結");
            return;
          }
        }
        showToast("剪貼簿沒有文字，請直接於輸入框貼上連結");
      } catch {
        showToast("瀏覽器限制剪貼簿讀取，請直接按 Ctrl+V / 長按貼上");
      }
    });

    currentContainer.querySelector("#custom-video-recipe-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      await this.submitVideoRecipeImport();
    });

    currentContainer.querySelectorAll("[data-load-video-task]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const tid = btn.getAttribute("data-load-video-task");
        const task = (recipesData?.video_recipe_tasks || []).find((t) => t.task_id === tid);
        if (!task || !task.parsed || !task.parsed.recipe) return;
        customRecipeParsed = JSON.parse(JSON.stringify(task.parsed));
        customRecipeCheckedIngs = new Set(
          (customRecipeParsed.recipe.ingredients || []).map((_, idx) => idx)
        );
        videoUrlDraft = task.url || videoUrlDraft;
        this.render();
        showToast(`已載入影片食譜「${customRecipeParsed.recipe.title}」`);
      });
    });

    currentContainer.querySelectorAll("[data-delete-video-task]").forEach((btn) => {
      btn.addEventListener("click", async (e) => {
        e.stopPropagation();
        const tid = btn.getAttribute("data-delete-video-task");
        await this.deleteVideoRecipeTask(tid);
      });
    });

    currentContainer.querySelector("#btn-custom-reset-form")?.addEventListener("click", () => {
      this.resetCustomRecipeEditor();
    });
    currentContainer.querySelector("#btn-jump-custom-recipe")?.addEventListener("click", () => {
      activeTab = "custom_recipe";
      this.render();
    });

    currentContainer.querySelectorAll("[data-custom-example]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const idx = parseInt(btn.getAttribute("data-custom-example"), 10);
        const ex = CUSTOM_RECIPE_EXAMPLES[idx];
        if (!ex) return;
        customRecipeTitleDraft = ex.title;
        customRecipeIngredientsDraft = ex.ingredients;
        customRecipeRawDraft = ex.raw;
        customRecipeDishTypeHint = ex.dishType || "auto";
        customRecipeParsed = null;
        this.render();
        showToast("已帶入範例，點擊「自動判斷菜名與整理食譜」即可體驗！");
      });
    });

    const customTitleIn = currentContainer.querySelector("#input-custom-recipe-title");
    const customTypeSel = currentContainer.querySelector("#select-custom-recipe-type");
    const customServSel = currentContainer.querySelector("#select-custom-recipe-servings");
    const customIngsIn = currentContainer.querySelector("#input-custom-recipe-ings");
    const customRawArea = currentContainer.querySelector("#textarea-custom-recipe-raw");
    const customPolishChk = currentContainer.querySelector("#chk-custom-recipe-polish");

    customTitleIn?.addEventListener("input", () => (customRecipeTitleDraft = customTitleIn.value));
    customTypeSel?.addEventListener("change", () => (customRecipeDishTypeHint = customTypeSel.value));
    customServSel?.addEventListener("change", () => (customRecipeServingsDraft = customServSel.value));
    customIngsIn?.addEventListener("input", () => (customRecipeIngredientsDraft = customIngsIn.value));
    customRawArea?.addEventListener("input", () => (customRecipeRawDraft = customRawArea.value));
    customPolishChk?.addEventListener("change", () => (customRecipePolishEnabled = customPolishChk.checked));

    currentContainer.querySelector("#custom-recipe-parse-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      await this.parseCustomRecipe();
    });

    if (customRecipeParsed && customRecipeParsed.recipe) {
      const rec = customRecipeParsed.recipe;

      const prevTitle = currentContainer.querySelector("#preview-custom-title");
      prevTitle?.addEventListener("input", () => {
        rec.title = prevTitle.value;
      });
      const prevType = currentContainer.querySelector("#preview-custom-type");
      prevType?.addEventListener("change", () => {
        rec.dish_type = prevType.value;
        if (prevType.value === "soup") rec.category = "家常湯品";
        else if (prevType.value === "veg") rec.category = "季節時蔬";
      });
      const prevTime = currentContainer.querySelector("#preview-custom-time");
      prevTime?.addEventListener("input", () => {
        const v = parseInt(prevTime.value, 10);
        if (Number.isFinite(v) && v >= 5) rec.prep_time_min = v;
      });
      const prevTips = currentContainer.querySelector("#preview-custom-tips");
      prevTips?.addEventListener("input", () => {
        rec.fire_tips = prevTips.value;
      });

      currentContainer.querySelectorAll("[data-pick-suggested-title]").forEach((btn) => {
        btn.addEventListener("click", () => {
          rec.title = btn.getAttribute("data-pick-suggested-title") || rec.title;
          this.render();
        });
      });

      currentContainer.querySelectorAll("[data-custom-ing-check]").forEach((chk) => {
        chk.addEventListener("change", () => {
          const idx = parseInt(chk.getAttribute("data-custom-ing-check"), 10);
          if (chk.checked) customRecipeCheckedIngs.add(idx);
          else customRecipeCheckedIngs.delete(idx);
          this.render();
        });
      });
      currentContainer.querySelectorAll("[data-custom-ing-name]").forEach((inp) => {
        inp.addEventListener("input", () => {
          const idx = parseInt(inp.getAttribute("data-custom-ing-name"), 10);
          if (rec.ingredients[idx]) rec.ingredients[idx].name = inp.value;
        });
      });
      currentContainer.querySelectorAll("[data-custom-ing-amt]").forEach((inp) => {
        inp.addEventListener("input", () => {
          const idx = parseInt(inp.getAttribute("data-custom-ing-amt"), 10);
          if (rec.ingredients[idx]) rec.ingredients[idx].amount = inp.value;
        });
      });
      currentContainer.querySelectorAll("[data-custom-ing-del]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const idx = parseInt(btn.getAttribute("data-custom-ing-del"), 10);
          rec.ingredients.splice(idx, 1);
          customRecipeCheckedIngs = new Set(rec.ingredients.map((_, i) => i));
          this.render();
        });
      });

      currentContainer.querySelector("#btn-custom-ing-all")?.addEventListener("click", () => {
        customRecipeCheckedIngs = new Set((rec.ingredients || []).map((_, i) => i));
        this.render();
      });
      currentContainer.querySelector("#btn-custom-ing-none")?.addEventListener("click", () => {
        customRecipeCheckedIngs = new Set();
        this.render();
      });
      currentContainer.querySelector("#btn-custom-add-ing-row")?.addEventListener("click", () => {
        rec.ingredients = rec.ingredients || [];
        const newIdx = rec.ingredients.length;
        rec.ingredients.push({ name: "", amount: "適量" });
        customRecipeCheckedIngs.add(newIdx);
        this.render();
      });

      currentContainer.querySelectorAll("[data-custom-seas-name]").forEach((inp) => {
        inp.addEventListener("input", () => {
          const idx = parseInt(inp.getAttribute("data-custom-seas-name"), 10);
          if (rec.seasonings[idx]) rec.seasonings[idx].name = inp.value;
        });
      });
      currentContainer.querySelectorAll("[data-custom-seas-amt]").forEach((inp) => {
        inp.addEventListener("input", () => {
          const idx = parseInt(inp.getAttribute("data-custom-seas-amt"), 10);
          if (rec.seasonings[idx]) rec.seasonings[idx].amount = inp.value;
        });
      });
      currentContainer.querySelectorAll("[data-custom-seas-del]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const idx = parseInt(btn.getAttribute("data-custom-seas-del"), 10);
          rec.seasonings.splice(idx, 1);
          this.render();
        });
      });
      currentContainer.querySelector("#btn-custom-add-seas-row")?.addEventListener("click", () => {
        rec.seasonings = rec.seasonings || [];
        rec.seasonings.push({ name: "", amount: "適量" });
        this.render();
      });
      const incSeasChk = currentContainer.querySelector("#chk-custom-include-seas");
      incSeasChk?.addEventListener("change", () => {
        customRecipeIncludeSeasonings = incSeasChk.checked;
        this.render();
      });

      currentContainer.querySelectorAll("[data-custom-step-edit]").forEach((ta) => {
        ta.addEventListener("input", () => {
          const idx = parseInt(ta.getAttribute("data-custom-step-edit"), 10);
          rec.steps[idx] = ta.value;
        });
      });
      currentContainer.querySelectorAll("[data-custom-step-del]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const idx = parseInt(btn.getAttribute("data-custom-step-del"), 10);
          rec.steps.splice(idx, 1);
          this.render();
        });
      });
      currentContainer.querySelector("#btn-custom-add-step-row")?.addEventListener("click", () => {
        rec.steps = rec.steps || [];
        rec.steps.push("");
        this.render();
      });

      const shopLocInp = currentContainer.querySelector("#input-custom-shop-loc");
      shopLocInp?.addEventListener("input", () => (customRecipeShopLocation = shopLocInp.value));
      const shopUrgSel = currentContainer.querySelector("#select-custom-shop-urgency");
      shopUrgSel?.addEventListener("change", () => (customRecipeShopUrgency = shopUrgSel.value));

      currentContainer.querySelector("#btn-custom-save-fav-only")?.addEventListener("click", () => {
        this.saveCustomRecipe({ addToShopping: false });
      });
      currentContainer.querySelector("#btn-custom-import-shop-only")?.addEventListener("click", () => {
        this.importCustomRecipeIngredientsOnly();
      });
      currentContainer.querySelector("#btn-custom-save-and-shop")?.addEventListener("click", () => {
        this.saveCustomRecipe({ addToShopping: true });
      });
    }

    // 從最愛組三菜一湯：快速篩選搜尋框
    const favBuilderSearchIn = currentContainer.querySelector("#input-fav-builder-search");
    const favBuilderClearBtn = currentContainer.querySelector("#btn-fav-builder-search-clear");
    if (favBuilderSearchIn) {
      favBuilderSearchIn.addEventListener("input", () => {
        favBuilderSearchQuery = favBuilderSearchIn.value;
        this.render();
        const nextEl = currentContainer.querySelector("#input-fav-builder-search");
        if (nextEl) {
          nextEl.focus();
          nextEl.setSelectionRange(nextEl.value.length, nextEl.value.length);
        }
      });
    }
    favBuilderClearBtn?.addEventListener("click", () => {
      favBuilderSearchQuery = "";
      this.render();
      currentContainer.querySelector("#input-fav-builder-search")?.focus();
    });

    // 我的最愛：分類膠囊篩選與 Search Dock 即時搜尋
    const refreshFavList = () => {
      const listContainer = currentContainer.querySelector("#favorites-list-container");
      const clearBtn = currentContainer.querySelector("#btn-fav-search-clear");
      if (clearBtn) clearBtn.classList.toggle("hidden", !favoriteSearchQuery.trim());
      if (listContainer) {
        listContainer.innerHTML = this.renderFavoritesListHtml(
          recipesData.favorites || [],
          recipesData.favorite_meal_sets || [],
          favoriteSearchQuery,
          favoriteFilterType
        );
        this.bindRecipeListEvents(listContainer);
        listContainer.querySelector("#btn-fav-reset-empty-filter")?.addEventListener("click", () => {
          favoriteSearchQuery = "";
          favoriteFilterType = "all";
          this.render();
        });
        listContainer.querySelectorAll("[data-recipe-tab]").forEach((btn) => {
          btn.addEventListener("click", () => {
            activeTab = btn.getAttribute("data-recipe-tab");
            this.render();
          });
        });
        refreshIcons();
      }
    };

    currentContainer.querySelectorAll("[data-fav-filter-pill]").forEach((pill) => {
      pill.addEventListener("click", () => {
        favoriteFilterType = pill.getAttribute("data-fav-filter-pill") || "all";
        currentContainer.querySelectorAll("[data-fav-filter-pill]").forEach((el) => {
          const isAct = el.getAttribute("data-fav-filter-pill") === favoriteFilterType;
          el.className = `px-3 py-1 rounded-full text-xs font-semibold border transition-all cursor-pointer ${
            isAct
              ? "bg-rose-600 text-white border-rose-600 shadow-xs"
              : "bg-white dark:bg-zinc-900 text-zinc-600 dark:text-zinc-300 border-zinc-200 dark:border-zinc-700 hover:border-rose-400"
          }`;
        });
        refreshFavList();
      });
    });

    const favSearchInput = currentContainer.querySelector("#input-fav-search");
    if (favSearchInput) {
      favSearchInput.addEventListener("input", () => {
        favoriteSearchQuery = favSearchInput.value;
        refreshFavList();
      });
    }
    currentContainer.querySelector("#btn-fav-search-clear")?.addEventListener("click", () => {
      favoriteSearchQuery = "";
      if (favSearchInput) {
        favSearchInput.value = "";
        favSearchInput.focus();
      }
      refreshFavList();
    });
    currentContainer.querySelector("#btn-fav-reset-empty-filter")?.addEventListener("click", () => {
      favoriteSearchQuery = "";
      favoriteFilterType = "all";
      this.render();
    });

    // 今日歷史：Search Dock 即時搜尋
    const histSearchInput = currentContainer.querySelector("#input-history-search");
    const histClearBtn = currentContainer.querySelector("#btn-history-search-clear");
    const refreshHistoryList = () => {
      if (histClearBtn) histClearBtn.classList.toggle("hidden", !historySearchQuery.trim());
      const wrap = currentContainer.querySelector("#history-timeline-container");
      if (wrap) {
        wrap.innerHTML = this.renderHistoryTimelineHtml(recipesData.history || [], historySearchQuery);
        this.bindRecipeListEvents(wrap);
        refreshIcons();
      }
    };
    if (histSearchInput) {
      histSearchInput.addEventListener("input", () => {
        historySearchQuery = histSearchInput.value;
        refreshHistoryList();
      });
    }
    histClearBtn?.addEventListener("click", () => {
      historySearchQuery = "";
      if (histSearchInput) {
        histSearchInput.value = "";
        histSearchInput.focus();
      }
      refreshHistoryList();
    });

    this.bindRecipeListEvents(currentContainer);
  },

  async importRecipeToShoppingList(recipe, includeSeasonings = false, customLocation = "") {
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

  async importMealSetToShoppingList(mealSet, customLocation = "") {
    const loc = String(customLocation || "").trim();
    const flatIngredients = [];
    for (const grp of mealSet?.consolidated_ingredients || []) {
      for (const it of grp.items || []) {
        flatIngredients.push({ name: it.name, amount: it.amount });
      }
    }
    if (!flatIngredients.length) {
      for (const d of mealSet?.dishes || []) {
        for (const it of d.ingredients || []) {
          flatIngredients.push({ name: it.name, amount: it.amount });
        }
      }
    }
    const res = await fetch("/api/modules/shopping/import-recipe", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        recipe_title: `三菜一湯：${mealSet.title}`,
        ingredients: flatIngredients,
        include_seasonings: false,
        location: loc,
        urgency: "urgent",
      }),
    });
    const json = await res.json();
    if (json.ok) {
      await widgetRegistry.refreshWidget("shopping");
      const locNote = loc ? ` (@ ${loc})` : "";
      showToast(`已將三菜一湯共 ${json.imported.imported_count} 項統合食材匯入採買清單${locNote}`);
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

  syncMealSetModalFavButton() {
    const favBtn = document.getElementById("btn-meal-set-modal-fav");
    if (!favBtn || !currentModalMealSet) return;
    const favorited = this.isMealSetFavorited(currentModalMealSet);
    favBtn.className = favorited
      ? "inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/60 text-rose-600 dark:text-rose-400 text-xs font-semibold transition-all cursor-pointer"
      : "inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-zinc-700 dark:text-zinc-300 text-xs font-semibold transition-all hover:border-rose-300 hover:text-rose-600 cursor-pointer";
    favBtn.innerHTML = `<i data-lucide="heart" class="w-3.5 h-3.5 ${favorited ? "fill-current" : ""}"></i><span>${favorited ? "已永久收藏整套" : "收藏整套"}</span>`;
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

    // 三菜一湯完整檢視 Modal
    const msModal = document.getElementById("meal-set-modal");
    const msCloseBtn = document.getElementById("btn-close-meal-set-modal");
    const msFavBtn = document.getElementById("btn-meal-set-modal-fav");

    if (msCloseBtn && msModal) {
      msCloseBtn.addEventListener("click", () => msModal.classList.add("hidden"));
      msModal.addEventListener("click", (e) => {
        if (e.target === msModal) msModal.classList.add("hidden");
      });
    }

    if (msFavBtn) {
      msFavBtn.addEventListener("click", async () => {
        if (!currentModalMealSet) return;
        await this.toggleFavoriteMealSet(currentModalMealSet, currentModalMealSetSource);
      });
    }
  },

  openMealSetModal(mealSet, sourceLabel = "三菜一湯套餐") {
    const modal = document.getElementById("meal-set-modal");
    if (!modal || !mealSet) return;

    currentModalMealSet = mealSet;
    currentModalMealSetSource = sourceLabel || "三菜一湯套餐";
    mealSetModalTab = "prep";
    mealSetModalDishIdx = 0;

    document.getElementById("meal-set-modal-theme").textContent = mealSet.theme || "每日三菜一湯";
    document.getElementById("meal-set-modal-meta").textContent =
      `平行總耗時約 ${mealSet.total_time_min || 35} 分鐘 • ${mealSet.servings || "2-3 人份"} • ${mealSet.total_calories_per_serving || "560 kcal"}`;
    document.getElementById("meal-set-modal-title").textContent = mealSet.title || "三菜一湯套餐";
    document.getElementById("meal-set-modal-subtitle").textContent = mealSet.subtitle || "";
    this.syncMealSetModalFavButton();
    this.renderMealSetModalBody();

    modal.classList.remove("hidden");
    refreshIcons();
  },

  renderMealSetModalBody() {
    const body = document.getElementById("meal-set-modal-body");
    const ms = currentModalMealSet;
    if (!body || !ms) return;

    const dishes = ms.dishes || [];
    const prepSteps = ms.prep_order || [];
    const consolidated = ms.consolidated_ingredients || [];

    const tabsHtml = `
      <div class="seg-tabs w-full sm:w-auto">
        <button type="button" class="seg-tab !text-xs ${mealSetModalTab === "prep" ? "active" : ""}" data-ms-modal-tab="prep">
          <i data-lucide="list-ordered" class="w-3.5 h-3.5"></i>
          <span>備菜與開火順序</span>
        </button>
        <button type="button" class="seg-tab !text-xs ${mealSetModalTab === "dishes" ? "active" : ""}" data-ms-modal-tab="dishes">
          <i data-lucide="book-open" class="w-3.5 h-3.5"></i>
          <span>四道完整食譜 (${dishes.length})</span>
        </button>
        <button type="button" class="seg-tab !text-xs ${mealSetModalTab === "shopping" ? "active" : ""}" data-ms-modal-tab="shopping">
          <i data-lucide="shopping-basket" class="w-3.5 h-3.5"></i>
          <span>統一備料與採買</span>
        </button>
      </div>
    `;

    let innerHtml = "";

    if (mealSetModalTab === "prep") {
      // 四道概覽膠囊條
      const overviewRow = `
        <div class="grid grid-cols-2 sm:grid-cols-4 gap-2">
          ${dishes
            .map(
              (d, i) => `
            <button type="button" class="text-left rounded-xl border border-zinc-200/80 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-950/60 hover:border-teal-400 p-2.5 transition-all cursor-pointer" data-jump-ms-dish="${i}">
              <div class="flex items-center justify-between gap-1">
                <span class="px-1.5 py-0.2 rounded border text-[10px] font-bold ${roleBadgeStyle(d.role)}">${escapeHtml(d.role || "菜")}</span>
                <span class="text-[10px] text-zinc-400 tabular-nums">${escapeHtml(d.prep_time_min || 15)} 分</span>
              </div>
              <div class="text-xs font-bold text-zinc-900 dark:text-zinc-100 mt-1.5 truncate">${escapeHtml(d.title)}</div>
            </button>
          `
            )
            .join("")}
        </div>
      `;

      const timelineCards = prepSteps
        .map(
          (st, i) => `
          <div class="rounded-xl border border-zinc-200/80 dark:border-zinc-800 bg-white dark:bg-zinc-950/50 p-4 flex items-start gap-3.5">
            <div class="w-7 h-7 rounded-full bg-teal-600 text-white text-xs font-bold flex items-center justify-center shrink-0 mt-0.5">${escapeHtml(st.step || i + 1)}</div>
            <div class="min-w-0 flex-1 space-y-1.5">
              <div class="flex items-center justify-between gap-2 flex-wrap">
                <h4 class="text-sm font-bold text-zinc-900 dark:text-zinc-50">${escapeHtml(st.phase)}</h4>
                ${st.time_range ? `<span class="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-teal-50 dark:bg-teal-950/70 text-teal-700 dark:text-teal-300 border border-teal-200/70 dark:border-teal-800 tabular-nums">${escapeHtml(st.time_range)}</span>` : ""}
              </div>
              ${
                st.target_dishes && st.target_dishes.length
                  ? `<div class="flex items-center gap-1.5 flex-wrap">
                      ${st.target_dishes.map((t) => `<span class="px-2 py-0.5 rounded-md bg-zinc-100 dark:bg-zinc-800 text-[11px] text-zinc-600 dark:text-zinc-300">${escapeHtml(t)}</span>`).join("")}
                     </div>`
                  : ""
              }
              <p class="text-xs sm:text-sm leading-relaxed text-zinc-700 dark:text-zinc-300">${escapeHtml(st.detail)}</p>
              ${
                st.tip
                  ? `<div class="text-xs text-amber-800 dark:text-amber-300 bg-amber-50/70 dark:bg-amber-950/30 border border-amber-200/70 dark:border-amber-900/60 rounded-lg px-3 py-1.5">
                       💡 ${escapeHtml(st.tip)}
                     </div>`
                  : ""
              }
            </div>
          </div>
        `
        )
        .join("");

      innerHtml = `
        <div class="space-y-4">
          ${overviewRow}
          <div class="space-y-2.5">${timelineCards}</div>
          ${
            ms.chef_coordination_tips
              ? `
                <div class="rounded-xl bg-teal-50/70 dark:bg-teal-950/30 border border-teal-200/80 dark:border-teal-900 p-4 text-xs leading-relaxed text-teal-900 dark:text-teal-200">
                  <div class="font-bold mb-1 flex items-center gap-1.5">
                    <i data-lucide="flame" class="w-3.5 h-3.5"></i>
                    <span>整桌動線與少洗鍋總建議</span>
                  </div>
                  ${escapeHtml(ms.chef_coordination_tips)}
                </div>
              `
              : ""
          }
        </div>
      `;
    } else if (mealSetModalTab === "dishes") {
      const selectorBar = `
        <div class="flex items-center gap-1.5 flex-wrap">
          ${dishes
            .map(
              (d, idx) => `
            <button type="button" class="px-3 py-1.5 rounded-xl border text-xs font-semibold transition-all cursor-pointer ${
              mealSetModalDishIdx === idx
                ? "border-zinc-900 dark:border-zinc-100 bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900"
                : "border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-zinc-700 dark:text-zinc-300 hover:border-zinc-400"
            }" data-ms-dish-idx="${idx}">
              ${escapeHtml(d.role || "菜")} · ${escapeHtml(d.title)}
            </button>
          `
            )
            .join("")}
          <button type="button" class="px-3 py-1.5 rounded-xl border text-xs font-semibold transition-all cursor-pointer ${
            mealSetModalDishIdx === -1
              ? "border-teal-600 bg-teal-600 text-white"
              : "border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900 text-zinc-600 dark:text-zinc-300 hover:border-zinc-400"
          }" data-ms-dish-idx="-1">
            全部展開
          </button>
        </div>
      `;

      const targetDishes = mealSetModalDishIdx === -1 ? dishes : dishes[mealSetModalDishIdx] ? [dishes[mealSetModalDishIdx]] : [];
      const dishDetailsHtml = targetDishes
        .map((d) => {
          const fav = this.isFavorited(d);
          const encDish = encodeURIComponent(JSON.stringify(d));
          return `
            <div class="rounded-xl border border-zinc-200/90 dark:border-zinc-800 bg-zinc-50/40 dark:bg-zinc-950/40 p-4 space-y-4">
              <div class="flex items-start justify-between gap-3 flex-wrap">
                <div>
                  <div class="flex items-center gap-2 flex-wrap">
                    <span class="px-2 py-0.5 rounded-md border text-[11px] font-bold ${roleBadgeStyle(d.role)}">${escapeHtml(d.role || "家常")}</span>
                    <span class="text-xs text-zinc-500 tabular-nums">⏱ ${escapeHtml(d.prep_time_min || 15)} 分 • ${escapeHtml(d.servings || ms.servings || "2-3 人份")}</span>
                  </div>
                  <h4 class="text-base font-bold text-zinc-900 dark:text-zinc-50 mt-1">${escapeHtml(d.title)}</h4>
                  <p class="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">${escapeHtml(d.subtitle || "")}</p>
                </div>
                <button
                  type="button"
                  class="inline-flex items-center gap-1 h-8 px-2.5 rounded-lg border text-xs font-semibold cursor-pointer ${
                    fav
                      ? "border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/60 text-rose-600 dark:text-rose-400"
                      : "border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-zinc-600 dark:text-zinc-300"
                  }"
                  data-toggle-fav-recipe="${encDish}"
                  data-fav-source="${encodeURIComponent(`三菜一湯 (${ms.title})`)}"
                >
                  <i data-lucide="heart" class="w-3.5 h-3.5 ${fav ? "fill-current" : ""}"></i>
                  <span>${fav ? "已收藏單道" : "收藏此道"}</span>
                </button>
              </div>

              <div class="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div class="rounded-xl border border-zinc-200/80 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-3.5">
                  <div class="text-[11px] font-bold uppercase tracking-wider text-zinc-500 mb-2">食材</div>
                  ${(d.ingredients || [])
                    .map(
                      (i) => `
                    <div class="flex items-center justify-between gap-2 py-1.5 border-b border-dashed border-zinc-200 dark:border-zinc-800 last:border-b-0 text-xs">
                      <span class="text-zinc-700 dark:text-zinc-300">${escapeHtml(i.name)}</span>
                      <span class="font-semibold text-zinc-900 dark:text-zinc-100 shrink-0">${escapeHtml(i.amount)}</span>
                    </div>
                  `
                    )
                    .join("")}
                </div>
                <div class="rounded-xl border border-zinc-200/80 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-3.5">
                  <div class="text-[11px] font-bold uppercase tracking-wider text-zinc-500 mb-2">調味料</div>
                  ${(d.seasonings || [])
                    .map(
                      (s) => `
                    <div class="flex items-center justify-between gap-2 py-1.5 border-b border-dashed border-zinc-200 dark:border-zinc-800 last:border-b-0 text-xs">
                      <span class="text-zinc-700 dark:text-zinc-300">${escapeHtml(s.name)}</span>
                      <span class="font-semibold text-zinc-900 dark:text-zinc-100 shrink-0">${escapeHtml(s.amount)}</span>
                    </div>
                  `
                    )
                    .join("")}
                </div>
              </div>

              <div class="space-y-2">
                <div class="text-[11px] font-bold uppercase tracking-wider text-zinc-500">烹飪步驟</div>
                ${(d.steps || [])
                  .map(
                    (step, sIdx) => `
                  <div class="flex items-start gap-2.5 text-xs sm:text-sm leading-relaxed text-zinc-700 dark:text-zinc-300">
                    <span class="w-5 h-5 rounded-full bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 text-[11px] font-bold flex items-center justify-center shrink-0 mt-0.5">${sIdx + 1}</span>
                    <div>${escapeHtml(step)}</div>
                  </div>
                `
                  )
                  .join("")}
              </div>

              ${
                d.fire_tips
                  ? `<div class="rounded-lg bg-amber-50/80 dark:bg-amber-950/30 border border-amber-200/70 dark:border-amber-900 p-3 text-xs text-amber-900 dark:text-amber-200">
                       <strong>🔥 火候小撇步：</strong>${escapeHtml(d.fire_tips)}
                     </div>`
                  : ""
              }
            </div>
          `;
        })
        .join("");

      innerHtml = `<div class="space-y-4">${selectorBar}${dishDetailsHtml}</div>`;
    } else {
      // Tab 3: 統一備料與採買
      const groupsHtml = consolidated
        .map(
          (grp) => `
          <div class="rounded-xl border border-zinc-200/80 dark:border-zinc-800 bg-white dark:bg-zinc-950/50 p-4 space-y-2">
            <h4 class="text-xs font-bold uppercase tracking-wider text-teal-700 dark:text-teal-400">${escapeHtml(grp.group)}</h4>
            <div class="divide-y divide-dashed divide-zinc-200 dark:divide-zinc-800">
              ${(grp.items || [])
                .map(
                  (it) => `
                <div class="py-2 flex items-center justify-between gap-2 text-xs">
                  <div class="min-w-0">
                    <div class="font-semibold text-zinc-800 dark:text-zinc-100">${escapeHtml(it.name)}</div>
                    <div class="text-[11px] text-zinc-400 truncate">用於：${escapeHtml((it.used_in || []).join("、"))}</div>
                  </div>
                  <div class="flex items-center gap-2 shrink-0">
                    <span class="font-semibold text-zinc-700 dark:text-zinc-300">${escapeHtml(it.amount)}</span>
                    <button
                      type="button"
                      class="px-2 py-0.5 rounded-md border border-zinc-200 dark:border-zinc-700 hover:bg-zinc-100 dark:hover:bg-zinc-800 text-[11px] font-medium cursor-pointer"
                      data-ms-single-ing-name="${encodeURIComponent(it.name)}"
                      data-ms-single-ing-amt="${encodeURIComponent(it.amount)}"
                    >+採買</button>
                  </div>
                </div>
              `
                )
                .join("")}
            </div>
          </div>
        `
        )
        .join("");

      innerHtml = `
        <div class="space-y-4">
          <div class="rounded-xl bg-zinc-50 dark:bg-zinc-950 border border-zinc-200/80 dark:border-zinc-800 p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div class="flex items-center gap-2 flex-wrap">
              <i data-lucide="shopping-bag" class="w-4 h-4 text-zinc-600 dark:text-zinc-400"></i>
              <span class="text-xs font-bold">整桌食材匯入採買清單</span>
              <input
                type="text"
                id="modal-ms-import-loc"
                class="ui-input !w-40 !h-8 !text-xs"
                list="shopping-locations-datalist"
                value=""
                placeholder="採買地點（選填）"
              />
            </div>
            <button type="button" class="ui-btn-primary !h-8 !text-xs" id="btn-modal-ms-import-all">
              一鍵匯入整桌食材
            </button>
          </div>
          <div class="grid grid-cols-1 md:grid-cols-2 gap-3.5">${groupsHtml}</div>
        </div>
      `;
    }

    body.innerHTML = `${tabsHtml}${innerHtml}`;

    // Bind modal internal events
    body.querySelectorAll("[data-ms-modal-tab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        mealSetModalTab = btn.getAttribute("data-ms-modal-tab");
        this.renderMealSetModalBody();
      });
    });

    body.querySelectorAll("[data-jump-ms-dish]").forEach((btn) => {
      btn.addEventListener("click", () => {
        mealSetModalTab = "dishes";
        mealSetModalDishIdx = parseInt(btn.getAttribute("data-jump-ms-dish"), 10);
        this.renderMealSetModalBody();
      });
    });

    body.querySelectorAll("[data-ms-dish-idx]").forEach((btn) => {
      btn.addEventListener("click", () => {
        mealSetModalDishIdx = parseInt(btn.getAttribute("data-ms-dish-idx"), 10);
        this.renderMealSetModalBody();
      });
    });

    body.querySelectorAll("[data-toggle-fav-recipe]").forEach((btn) => {
      btn.addEventListener("click", async (e) => {
        e.stopPropagation();
        const raw = btn.getAttribute("data-toggle-fav-recipe");
        const src = btn.getAttribute("data-fav-source");
        if (!raw) return;
        await this.toggleFavorite(JSON.parse(decodeURIComponent(raw)), src ? decodeURIComponent(src) : "三菜一湯");
      });
    });

    const locInput = body.querySelector("#modal-ms-import-loc");
    body.querySelector("#btn-modal-ms-import-all")?.addEventListener("click", async () => {
      const loc = (locInput?.value || "").trim();
      await this.importMealSetToShoppingList(ms, loc);
    });

    body.querySelectorAll("[data-ms-single-ing-name]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const loc = (locInput?.value || "").trim();
        const name = decodeURIComponent(btn.getAttribute("data-ms-single-ing-name"));
        const amt = decodeURIComponent(btn.getAttribute("data-ms-single-ing-amt"));
        await this.importSingleIngredientToShoppingList(name, amt, `三菜一湯：${ms.title}`, loc);
      });
    });

    refreshIcons();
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

    const videoSourceBannerHtml = recipe.source_url
      ? `
        <div class="rounded-xl bg-violet-50/80 dark:bg-violet-950/35 border border-violet-200/80 dark:border-violet-900/70 px-4 py-2.5 text-xs flex items-center justify-between gap-3 flex-wrap">
          <div class="flex items-center gap-2 min-w-0 text-violet-900 dark:text-violet-200">
            <i data-lucide="video" class="w-4 h-4 text-violet-600 dark:text-violet-400 shrink-0"></i>
            <div class="min-w-0">
              <div class="font-bold flex items-center gap-1.5 flex-wrap">
                <span>${
                  recipe.source_platform === "youtube"
                    ? "YouTube 影片食譜"
                    : recipe.source_platform === "instagram"
                    ? "Instagram 影片食譜"
                    : "影片來源食譜"
                }</span>
                ${
                  recipe.execution_mode === "gemini_chat"
                    ? `<span class="px-1.5 py-0.5 rounded text-[10px] bg-sky-100 dark:bg-sky-950 text-sky-700 dark:text-sky-300">⚡ Gemini 對話</span>`
                    : recipe.execution_mode === "gemini_task"
                    ? `<span class="px-1.5 py-0.5 rounded text-[10px] bg-violet-100 dark:bg-violet-900 text-violet-700 dark:text-violet-300">🤖 Gemini 任務</span>`
                    : ""
                }
              </div>
              ${
                recipe.video_title || recipe.source_author
                  ? `<div class="text-[11px] text-zinc-600 dark:text-zinc-400 truncate">${escapeHtml(
                      [recipe.video_title, recipe.source_author ? `by ${recipe.source_author}` : ""].filter(Boolean).join(" · ")
                    )}</div>`
                  : ""
              }
            </div>
          </div>
          <a
            href="${escapeHtml(recipe.source_url)}"
            target="_blank"
            rel="noopener noreferrer"
            class="ui-btn-secondary !h-8 !text-xs !border-violet-300 dark:!border-violet-800 !text-violet-700 dark:!text-violet-300 shrink-0"
          >
            <span>開啟原始影片</span>
            <i data-lucide="external-link" class="w-3.5 h-3.5"></i>
          </a>
        </div>
      `
      : "";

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
      ${videoSourceBannerHtml}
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
