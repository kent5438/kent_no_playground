/**
 * 前端 Widget / Plugin 註冊與生命週期管理器
 * 搭配 Tailwind CSS + Lucide Icons 自動初始化向量圖示與現代化 Toast 提示
 */
export class WidgetRegistry {
  constructor() {
    this.widgets = new Map();
  }

  register(widgetConfig) {
    if (!widgetConfig || !widgetConfig.id) {
      throw new Error("Widget must have a valid id");
    }
    this.widgets.set(widgetConfig.id, {
      ...widgetConfig,
      enabled: widgetConfig.enabled !== false,
    });
  }

  async mountAll(context = {}) {
    const tasks = [];
    for (const [, widget] of this.widgets.entries()) {
      if (!widget.enabled) continue;
      const container = document.querySelector(widget.slotSelector);
      if (container && typeof widget.mount === "function") {
        tasks.push(widget.mount(container, context));
      }
    }
    await Promise.all(tasks);
    refreshIcons();
  }

  async refreshWidget(id) {
    const widget = this.widgets.get(id);
    if (widget && typeof widget.refresh === "function") {
      await widget.refresh();
      refreshIcons();
    }
  }

  listWidgets() {
    return Array.from(this.widgets.values());
  }
}

export const widgetRegistry = new WidgetRegistry();

let _iconFlushScheduled = false;
let _lucideLoadListenerBound = false;

function flushIconsNow() {
  _iconFlushScheduled = false;
  if (!window.lucide || typeof window.lucide.createIcons !== "function") {
    if (!_lucideLoadListenerBound) {
      _lucideLoadListenerBound = true;
      window.addEventListener(
        "load",
        () => {
          if (window.lucide && typeof window.lucide.createIcons === "function") {
            if (document.querySelector("[data-lucide]")) {
              window.lucide.createIcons();
            }
          }
        },
        { once: true }
      );
    }
    return;
  }
  if (!document.querySelector("[data-lucide]")) return;
  window.lucide.createIcons();
}

export function refreshIcons() {
  if (_iconFlushScheduled) return;
  _iconFlushScheduled = true;
  if (typeof queueMicrotask === "function") {
    queueMicrotask(flushIconsNow);
  } else {
    Promise.resolve().then(flushIconsNow);
  }
}

export function showToast(message, durationMs = 3200) {
  const container = document.getElementById("toast-container");
  if (!container) return;
  const el = document.createElement("div");
  el.className =
    "toast-item flex items-center gap-2.5 px-4 py-3 rounded-xl bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 text-xs sm:text-sm font-medium shadow-elevated border border-zinc-800 dark:border-zinc-200";
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => {
    el.style.opacity = "0";
    el.style.transform = "translateY(6px)";
    el.style.transition = "all 0.2s ease";
    setTimeout(() => el.remove(), 220);
  }, durationMs);
}
