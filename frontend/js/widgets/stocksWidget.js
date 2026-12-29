/**
 * 模組 6：穩健價值股息每日精選（Daily Value & Dividend Top 5）UI 元件
 * - 每日精選 Top 5（GET /api/top5，RAM 快取 < 20ms）
 * - 自訂查詢代碼或名稱（GET /api/stocks/search + GET /api/stock/{code}/analyze 即時 5 維度體檢）
 * - 我的最愛自選清單（SQLite 永久保存 + 盤中 SSE 同步即時跳價）
 * - 盤中即時報價使用原生 EventSource("/api/quotes/stream")，動態重算現價/漲跌幅/即時殖利率/折價幅度
 * - 點擊展開卡片按需懶載入 GET /api/stock/{code}/details（5大維度進度條、PE/DDM 雙估值對照、近5年 EPS/股利迷你圖、風險提示標籤）
 */
import { showToast, refreshIcons } from "../core/widgetRegistry.js";

const QUICK_STOCK_CHIPS = [
  { code: "2330", label: "2330 台積電" },
  { code: "2886", label: "2886 兆豐金" },
  { code: "2412", label: "2412 中華電" },
  { code: "2317", label: "2317 鴻海" },
  { code: "2303", label: "2303 聯電" },
  { code: "00878", label: "00878 高股息" },
];

const DEFAULT_VISIBLE_COUNT = 5;

let currentContainer = null;
let top5Data = null;
let pttData = null;
let pttError = null;
let isLoadingPtt = false;
let isRefreshingPtt = false;
let activeTab = "top5"; // 'top5' | 'ptt' | 'favorites'
let showAllTop10 = false; // 超過 5 檔預設收合，點按鈕可展開第 6~10 檔
let favoriteItems = [];
let favoriteCodes = new Set();
let isRecomputing = false;
let sseConnection = null;
let sseState = "connecting"; // 'connecting' | 'live' | 'closed_market' | 'error'
let sseMeta = { market_open: false, taipei_time: "", active_clients: 0, source: "" };
let unloadBound = false;
let fallbackQuoteTimer = null;

// 自訂搜尋與單檔即時體檢狀態
let searchQuery = "";
let searchResults = [];
let isSearching = false;
let searchDebounceTimer = null;
let analyzedStock = null; // { summary, details, has_full_5y_data, hard_gates_passed, hard_gates_failed }
let isAnalyzingCode = null;

// 前端記憶體快取：已展開個股詳情（避免重複請求）
const detailsCache = new Map();
const expandedCodes = new Set();
const loadingDetailsCodes = new Set();

function escapeHtml(str = "") {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function getRatingStyles(signal) {
  if (signal === "buy") {
    return {
      border: "border-emerald-500/75 dark:border-emerald-500/60",
      badge: "bg-emerald-600 text-white",
      mosText: "text-emerald-600 dark:text-emerald-400",
    };
  }
  if (signal === "hold") {
    return {
      border: "border-sky-400/75 dark:border-sky-700",
      badge: "bg-sky-600 text-white",
      mosText: "text-sky-600 dark:text-sky-400",
    };
  }
  return {
    border: "border-amber-400/75 dark:border-amber-700",
    badge: "bg-amber-500 text-white",
    mosText: "text-amber-600 dark:text-amber-400",
  };
}

/** 台股習慣：紅漲綠跌 */
function getChangeColorClass(change) {
  const n = Number(change) || 0;
  if (n > 0) return "text-rose-600 dark:text-rose-400";
  if (n < 0) return "text-emerald-600 dark:text-emerald-400";
  return "text-zinc-500 dark:text-zinc-400";
}

function formatChangeText(change, changePct) {
  const c = Number(change) || 0;
  const p = Number(changePct) || 0;
  if (c === 0) return "0.00 (0.00%)";
  const sign = c > 0 ? "+" : "";
  const arrow = c > 0 ? "▲" : "▼";
  return `${arrow} ${sign}${c.toFixed(2)} (${sign}${p.toFixed(2)}%)`;
}

function formatMosText(mosPct) {
  const n = Number(mosPct) || 0;
  if (n >= 0) return `折價 ${n.toFixed(1)}%`;
  return `溢價 ${Math.abs(n).toFixed(1)}%`;
}

/** 繪製近 5 年 EPS 與現金股利 SVG 迷你走勢圖 */
function renderEpsDividendMiniChart(historyRows = []) {
  if (!Array.isArray(historyRows) || historyRows.length === 0) {
    return `<div class="text-xs text-zinc-400 py-4 text-center">此標的無完整近 5 年企業 EPS / 現金股利財報資料</div>`;
  }

  const width = 460;
  const height = 152;
  const padLeft = 28;
  const padRight = 16;
  const padTop = 22;
  const padBottom = 26;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  const maxVal = Math.max(
    1,
    ...historyRows.map((r) => Math.max(Number(r.eps) || 0, Number(r.cash_dividend) || 0))
  ) * 1.15;

  const groupW = plotW / historyRows.length;
  const barW = Math.min(24, groupW * 0.3);
  const toY = (v) => padTop + (1 - Math.max(0, v) / maxVal) * plotH;
  const baseY = padTop + plotH;

  const barsSvg = historyRows
    .map((r, i) => {
      const cx = padLeft + groupW * (i + 0.5);
      const epsVal = Number(r.eps) || 0;
      const divVal = Number(r.cash_dividend) || 0;
      const epsY = toY(epsVal);
      const divY = toY(divVal);
      const epsH = Math.max(2, baseY - epsY);
      const divH = Math.max(2, baseY - divY);

      return `
        <g>
          <rect x="${(cx - barW - 2).toFixed(1)}" y="${epsY.toFixed(1)}" width="${barW.toFixed(1)}" height="${epsH.toFixed(1)}" rx="4" fill="#0ea5e9" fill-opacity="0.88" />
          <text x="${(cx - barW / 2 - 2).toFixed(1)}" y="${(epsY - 4).toFixed(1)}" text-anchor="middle" font-size="9.5" font-weight="700" fill="#0284c7">${epsVal.toFixed(1)}</text>
          <rect x="${(cx + 2).toFixed(1)}" y="${divY.toFixed(1)}" width="${barW.toFixed(1)}" height="${divH.toFixed(1)}" rx="4" fill="#10b981" fill-opacity="0.92" />
          <text x="${(cx + barW / 2 + 2).toFixed(1)}" y="${(divY - 4).toFixed(1)}" text-anchor="middle" font-size="9.5" font-weight="700" fill="#059669">${divVal.toFixed(1)}</text>
          <text x="${cx.toFixed(1)}" y="${(height - 7).toFixed(1)}" text-anchor="middle" font-size="10.5" font-weight="600" fill="#71717a">${escapeHtml(r.year)}</text>
        </g>
      `;
    })
    .join("");

  const epsLinePts = historyRows
    .map((r, i) => {
      const cx = padLeft + groupW * (i + 0.5) - barW / 2 - 2;
      return `${cx.toFixed(1)},${toY(Number(r.eps) || 0).toFixed(1)}`;
    })
    .join(" ");

  return `
    <div class="rounded-xl bg-white dark:bg-zinc-900 border border-zinc-200/80 dark:border-zinc-800 p-3">
      <div class="flex items-center justify-between gap-2 text-[11px] mb-1.5 flex-wrap">
        <span class="font-bold text-zinc-800 dark:text-zinc-200">近 5 年 EPS 與現金股利走勢（元）</span>
        <div class="flex items-center gap-3 text-zinc-500 dark:text-zinc-400">
          <span class="inline-flex items-center gap-1"><span class="w-2.5 h-2.5 rounded-sm bg-sky-500"></span>EPS</span>
          <span class="inline-flex items-center gap-1"><span class="w-2.5 h-2.5 rounded-sm bg-emerald-500"></span>現金股利</span>
        </div>
      </div>
      <svg viewBox="0 0 ${width} ${height}" class="w-full h-36 block" role="img" aria-label="近5年EPS與現金股利走勢圖">
        <line x1="${padLeft}" y1="${baseY}" x2="${width - padRight}" y2="${baseY}" stroke="#d4d4d8" stroke-width="1" />
        ${barsSvg}
        <polyline points="${epsLinePts}" fill="none" stroke="#0369a1" stroke-width="1.4" stroke-dasharray="3 3" opacity="0.55" />
      </svg>
    </div>
  `;
}

function getRiskTagStyle(level) {
  if (level === "danger") {
    return "bg-rose-100 text-rose-800 border-rose-200 dark:bg-rose-950/60 dark:text-rose-300 dark:border-rose-800";
  }
  if (level === "warn") {
    return "bg-amber-100 text-amber-800 border-amber-200 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-800";
  }
  if (level === "safe") {
    return "bg-emerald-100 text-emerald-800 border-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-800";
  }
  return "bg-sky-50 text-sky-800 border-sky-200 dark:bg-sky-950/50 dark:text-sky-300 dark:border-sky-800";
}

/** 渲染單檔個股展開明細（5 大維度進度條、PE/DDM 雙估值對照、近 5 年 EPS & 股利圖、風險提示標籤） */
function renderStockDetailsBody(code, explicitDetail = null) {
  if (!explicitDetail && loadingDetailsCodes.has(code)) {
    return `
      <div class="p-4 text-xs text-zinc-500 dark:text-zinc-400 flex items-center gap-2">
        <i data-lucide="loader-2" class="w-4 h-4 animate-spin text-emerald-600"></i>
        <span>懶載入 ${escapeHtml(code)} 五維度評分、雙估值對照與近 5 年財報中...</span>
      </div>
    `;
  }

  const detail = explicitDetail || detailsCache.get(code);
  if (!detail) {
    return `<div class="p-4 text-xs text-rose-500">暫時無法載入個股明細，請稍後再試。</div>`;
  }

  const hasDimensions = Array.isArray(detail.dimensions) && detail.dimensions.length > 0;
  const dimensionsHtml = hasDimensions
    ? detail.dimensions
        .map((dim) => {
          const pct = Math.min(100, Math.round((Number(dim.score_5) / 5.0) * 100));
          const barColor =
            dim.score_5 >= 4.0
              ? "bg-emerald-500"
              : dim.score_5 >= 3.0
              ? "bg-sky-500"
              : "bg-amber-500";
          return `
            <div class="space-y-1">
              <div class="flex items-center justify-between gap-2 text-xs">
                <span class="font-bold text-zinc-800 dark:text-zinc-200">
                  ${escapeHtml(dim.label)} <span class="text-[11px] font-normal text-zinc-500">(${dim.weight_pct}%)</span>
                </span>
                <span class="tabular-nums text-[11px] font-semibold text-zinc-700 dark:text-zinc-300">
                  <strong class="text-zinc-900 dark:text-zinc-50">${Number(dim.score_5).toFixed(1)}</strong>/5分 · ${Number(dim.weighted_score).toFixed(1)}/${dim.max_score}
                </span>
              </div>
              <div class="h-2 rounded-full bg-zinc-200 dark:bg-zinc-800 overflow-hidden">
                <div class="h-full rounded-full ${barColor}" style="width: ${pct}%"></div>
              </div>
              <div class="text-[11px] text-zinc-500 dark:text-zinc-400">${escapeHtml(dim.note || "")}</div>
            </div>
          `;
        })
        .join("")
    : `<div class="text-xs text-zinc-500 dark:text-zinc-400 py-3">此標的無完整近 5 年企業財報（例如 ETF 或尚未補齊歷史財報），僅提供即時殖利率與 DDM 估值參考。</div>`;

  const vc = detail.valuation_comparison || {};
  const isPeConservative = vc.conservative_method === "PE 合理價法";

  const hasHistory = Array.isArray(detail.history_5y) && detail.history_5y.length > 0;
  const historyRowsHtml = hasHistory
    ? detail.history_5y
        .map(
          (r) => `
          <tr class="border-t border-zinc-200/70 dark:border-zinc-800">
            <td class="py-1.5 font-semibold text-zinc-800 dark:text-zinc-200 tabular-nums">${r.year}</td>
            <td class="py-1.5 text-right font-bold text-sky-700 dark:text-sky-400 tabular-nums">${Number(r.eps).toFixed(2)}</td>
            <td class="py-1.5 text-right font-bold text-emerald-700 dark:text-emerald-400 tabular-nums">${Number(r.cash_dividend).toFixed(2)}</td>
            <td class="py-1.5 text-right tabular-nums">${Number(r.ocf).toFixed(1)}</td>
            <td class="py-1.5 text-right tabular-nums">${Number(r.fcf).toFixed(1)}</td>
            <td class="py-1.5 text-right tabular-nums">${Number(r.roe).toFixed(1)}%</td>
          </tr>
        `
        )
        .join("")
    : "";

  const riskTagsHtml = (detail.risk_tags || [])
    .map(
      (tag) => `
      <span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-xs font-semibold ${getRiskTagStyle(tag.level)}">
        <i data-lucide="${tag.level === "safe" ? "shield-check" : "alert-triangle"}" class="w-3.5 h-3.5 shrink-0"></i>
        <span>${escapeHtml(tag.text)}</span>
      </span>
    `
    )
    .join("");

  const newsSectionHtml =
    Array.isArray(detail.material_news) && detail.material_news.length > 0
      ? `
      <div class="space-y-1.5">
        <div class="text-xs font-bold text-zinc-800 dark:text-zinc-200 flex items-center gap-1.5">
          <i data-lucide="newspaper" class="w-3.5 h-3.5 text-sky-600"></i>
          <span>最新公開資訊觀測站重大訊息</span>
        </div>
        <div class="grid grid-cols-1 md:grid-cols-2 gap-2">
          ${detail.material_news
            .map(
              (n) => `
            <div class="rounded-xl border border-zinc-200/80 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-2.5 text-xs space-y-1">
              <div class="flex items-center justify-between text-[11px] text-zinc-500">
                <span class="font-bold text-zinc-800 dark:text-zinc-200 truncate">${escapeHtml(n.title)}</span>
                <span class="tabular-nums shrink-0 ml-2">${escapeHtml(n.date)}</span>
              </div>
              <p class="text-[11px] text-zinc-600 dark:text-zinc-400 line-clamp-3">${escapeHtml(n.content)}</p>
            </div>
          `
            )
            .join("")}
        </div>
      </div>
    `
      : "";

  return `
    <div class="border-t border-zinc-200/80 dark:border-zinc-800 bg-zinc-50/75 dark:bg-zinc-950/45 p-4 space-y-4">
      <div class="flex items-center gap-2 flex-wrap">
        <span class="text-[11px] font-bold text-zinc-500 dark:text-zinc-400">風險與硬性門檻檢核：</span>
        ${riskTagsHtml}
      </div>

      <div class="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <div class="lg:col-span-5 rounded-xl border border-zinc-200/80 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-3.5 space-y-3">
          <div class="flex items-center justify-between">
            <span class="text-xs font-extrabold text-zinc-900 dark:text-zinc-100">5 大維度評分明細（100 分制）</span>
            ${
              Number(detail.total_score) > 0
                ? `<span class="px-2 py-0.5 rounded-md bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 text-[11px] font-bold tabular-nums">總分 ${Number(detail.total_score).toFixed(1)}</span>`
                : `<span class="px-2 py-0.5 rounded-md bg-zinc-100 dark:bg-zinc-800 text-zinc-500 text-[11px] font-semibold">簡易體檢</span>`
            }
          </div>
          <div class="space-y-3">${dimensionsHtml}</div>
        </div>

        <div class="lg:col-span-7 space-y-3">
          <div class="rounded-xl border border-zinc-200/80 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-3.5 space-y-2.5">
            <div class="flex items-center justify-between gap-2 flex-wrap">
              <span class="text-xs font-extrabold text-zinc-900 dark:text-zinc-100">雙重保守估值對照（取較保守值）</span>
              <span class="text-[11px] font-bold text-emerald-700 dark:text-emerald-400 tabular-nums">
                採納保守合理價：$${Number(vc.fair_price_conservative || 0).toFixed(2)}（${formatMosText(vc.margin_of_safety_pct)}）
              </span>
            </div>
            <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
              <div class="rounded-xl p-2.5 border ${
                isPeConservative && Number(vc.fair_price_pe) > 0
                  ? "border-emerald-500/80 bg-emerald-50/50 dark:bg-emerald-950/25"
                  : "border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-950/50"
              }">
                <div class="flex items-center justify-between">
                  <span class="font-bold text-zinc-800 dark:text-zinc-200">1. PE 合理價法</span>
                  ${
                    isPeConservative && Number(vc.fair_price_pe) > 0
                      ? `<span class="text-[10px] font-bold px-1.5 py-0.5 rounded bg-emerald-600 text-white">較保守採納</span>`
                      : ""
                  }
                </div>
                <div class="text-lg font-extrabold text-zinc-900 dark:text-zinc-50 tabular-nums mt-0.5">
                  ${Number(vc.fair_price_pe) > 0 ? `$${Number(vc.fair_price_pe).toFixed(2)}` : "N/A"}
                </div>
                <div class="text-[11px] text-zinc-500 dark:text-zinc-400 tabular-nums mt-0.5">
                  ${
                    Number(vc.fair_price_pe) > 0
                      ? `正常化 EPS ${Number(vc.normalized_eps || 0).toFixed(2)} × min(5年PE ${Number(vc.pe_5y_median || 0).toFixed(1)}, 15) = ${Number(vc.fair_pe_applied || 0).toFixed(1)}x`
                      : "需 5 年企業 EPS 資料"
                  }
                </div>
              </div>

              <div class="rounded-xl p-2.5 border ${
                !isPeConservative
                  ? "border-emerald-500/80 bg-emerald-50/50 dark:bg-emerald-950/25"
                  : "border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-950/50"
              }">
                <div class="flex items-center justify-between">
                  <span class="font-bold text-zinc-800 dark:text-zinc-200">2. DDM 股利折現法</span>
                  ${!isPeConservative ? `<span class="text-[10px] font-bold px-1.5 py-0.5 rounded bg-emerald-600 text-white">較保守採納</span>` : ""}
                </div>
                <div class="text-lg font-extrabold text-zinc-900 dark:text-zinc-50 tabular-nums mt-0.5">$${Number(vc.fair_price_ddm || 0).toFixed(2)}</div>
                <div class="text-[11px] text-zinc-500 dark:text-zinc-400 tabular-nums mt-0.5">
                  D₁ ($${(Number(vc.est_dividend || 0) * 1.02).toFixed(2)}) ÷ (r=${vc.ddm_r_pct || 8}% − g=${vc.ddm_g_pct || 2}%)
                </div>
              </div>
            </div>
          </div>

          ${renderEpsDividendMiniChart(detail.history_5y)}

          ${
            hasHistory
              ? `
            <div class="overflow-x-auto rounded-xl border border-zinc-200/80 dark:border-zinc-800 bg-white dark:bg-zinc-900 px-3 py-2">
              <table class="w-full text-[11px]">
                <thead>
                  <tr class="text-zinc-500 dark:text-zinc-400">
                    <th class="text-left pb-1 font-semibold">年度</th>
                    <th class="text-right pb-1 font-semibold">EPS(元)</th>
                    <th class="text-right pb-1 font-semibold">現金股利</th>
                    <th class="text-right pb-1 font-semibold">OCF(億)</th>
                    <th class="text-right pb-1 font-semibold">FCF(億)</th>
                    <th class="text-right pb-1 font-semibold">ROE</th>
                  </tr>
                </thead>
                <tbody>${historyRowsHtml}</tbody>
              </table>
            </div>
          `
              : ""
          }
        </div>
      </div>

      ${newsSectionHtml}
    </div>
  `;
}

function getPttSentimentClasses(sentimentKey) {
  if (sentimentKey === "bullish") {
    return "bg-rose-100 text-rose-700 border-rose-200 dark:bg-rose-950/60 dark:text-rose-300 dark:border-rose-800";
  }
  if (sentimentKey === "bearish") {
    return "bg-emerald-100 text-emerald-700 border-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-800";
  }
  if (sentimentKey === "mixed") {
    return "bg-amber-100 text-amber-800 border-amber-200 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-800";
  }
  return "bg-sky-100 text-sky-800 border-sky-200 dark:bg-sky-950/60 dark:text-sky-300 dark:border-sky-800";
}

function renderPttMetaStrip(pttMeta) {
  if (!pttMeta) return "";
  const posts = Array.isArray(pttMeta.posts) ? pttMeta.posts : [];
  const postsHtml = posts
    .slice(0, 3)
    .map((p) => {
      const pushStr = String(p.push || "0");
      const pushCls =
        pushStr === "爆" || Number(p.push_num) >= 50
          ? "bg-rose-500 text-white"
          : Number(p.push_num) >= 10
          ? "bg-amber-500 text-white"
          : "bg-zinc-200 dark:bg-zinc-700 text-zinc-700 dark:text-zinc-200";
      return `
        <a
          href="${escapeHtml(p.url || "https://www.ptt.cc/bbs/Stock/index.html")}"
          target="_blank"
          rel="noopener noreferrer"
          class="group/ptt flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-white/85 dark:bg-zinc-900/85 border border-zinc-200/80 dark:border-zinc-800 hover:border-orange-400 dark:hover:border-orange-600 transition-colors text-xs min-w-0"
        >
          <div class="flex items-center gap-2 min-w-0 flex-1">
            <span class="shrink-0 min-w-[24px] px-1 py-0.5 rounded text-[10px] font-extrabold text-center tabular-nums ${pushCls}">${escapeHtml(pushStr)}</span>
            <span class="truncate text-zinc-700 dark:text-zinc-200 group-hover/ptt:text-orange-600 dark:group-hover/ptt:text-orange-400 font-medium">${escapeHtml(p.title || "")}</span>
          </div>
          <span class="shrink-0 text-[10px] text-zinc-400 tabular-nums flex items-center gap-1">
            <span>${escapeHtml(p.date || "")}</span>
            <i data-lucide="external-link" class="w-3 h-3"></i>
          </span>
        </a>
      `;
    })
    .join("");

  return `
    <div class="mt-3 pt-3 border-t border-dashed border-orange-200/80 dark:border-orange-900/60 space-y-2">
      <div class="flex items-center justify-between gap-2 flex-wrap text-[11px]">
        <div class="flex items-center gap-1.5 flex-wrap">
          <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-orange-100 dark:bg-orange-950/70 text-orange-800 dark:text-orange-300 font-bold">
            <i data-lucide="flame" class="w-3 h-3"></i>
            <span>PTT 股版網友熱選</span>
          </span>
          <span class="inline-flex items-center px-2 py-0.5 rounded-md border font-bold ${getPttSentimentClasses(pttMeta.sentiment_key)}">
            ${escapeHtml(pttMeta.sentiment || "熱議討論")}
          </span>
        </div>
        <div class="text-zinc-500 dark:text-zinc-400 tabular-nums">
          [標的] <strong>${Number(pttMeta.target_post_count || 0)}</strong> 篇 · 近期討論 <strong>${Number(pttMeta.mention_count || 0)}</strong> 篇 · 累計推文 <strong>${Number(pttMeta.push_score || 0)}</strong>
        </div>
      </div>
      ${postsHtml ? `<div class="grid grid-cols-1 md:grid-cols-2 gap-1.5">${postsHtml}</div>` : ""}
    </div>
  `;
}

/** 渲染共用單檔股票卡片（同時用於 Top 10、PTT 股版熱議、我的最愛與自訂查詢體檢結果） */
function renderStockCardHtml(item, { badgeLabel = "", isAnalyzedPreview = false, explicitDetail = null, showPttMeta = false } = {}) {
  const st = getRatingStyles(item.signal);
  const isFav = favoriteCodes.has(item.code);
  const isOpen = isAnalyzedPreview ? true : expandedCodes.has(item.code);
  const chipsHtml = (item.highlights || [])
    .map(
      (h) =>
        `<span class="px-2 py-0.5 rounded-md bg-zinc-100 dark:bg-zinc-800 text-[11px] font-medium text-zinc-600 dark:text-zinc-300">${escapeHtml(h)}</span>`
    )
    .join("");

  const rankBadge = badgeLabel
    ? badgeLabel
    : item.rank
    ? `#${item.rank}`
    : "★";

  return `
    <div
      class="rounded-2xl border ${st.border} bg-white dark:bg-zinc-900/90 shadow-sm overflow-hidden transition-colors"
      data-stock-card="${escapeHtml(item.code)}"
    >
      <div class="p-4">
        <div class="flex flex-col lg:flex-row lg:items-center justify-between gap-3.5">
          <!-- 左側：排名/標記、代碼名稱、產業、總分、評級與收藏愛心 -->
          <div class="flex items-start gap-3 min-w-0">
            <div class="w-9 h-9 rounded-xl bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 text-xs font-extrabold flex items-center justify-center shrink-0 tabular-nums">
              ${escapeHtml(rankBadge)}
            </div>
            <div class="min-w-0 flex-1">
              <div class="flex items-center gap-2 flex-wrap">
                <span class="text-base sm:text-lg font-extrabold tracking-tight text-zinc-900 dark:text-zinc-50">${escapeHtml(item.name)}</span>
                <code class="px-1.5 py-0.5 rounded bg-zinc-100 dark:bg-zinc-800 text-xs font-bold text-zinc-700 dark:text-zinc-300 tabular-nums">${escapeHtml(item.code)}</code>
                ${
                  Number(item.total_score) > 0
                    ? `<span class="px-2 py-0.5 rounded-md bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 text-xs font-extrabold tabular-nums">${Number(item.total_score).toFixed(1)} / 100</span>`
                    : ""
                }
                <span data-field="rating" class="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-bold ${st.badge}">
                  ${escapeHtml(item.rating_label)}
                </span>
                <button
                  type="button"
                  data-stock-fav="${escapeHtml(item.code)}"
                  class="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold border transition-colors cursor-pointer ${
                    isFav
                      ? "bg-rose-50 dark:bg-rose-950/60 text-rose-600 dark:text-rose-300 border-rose-200 dark:border-rose-800"
                      : "bg-white dark:bg-zinc-900 text-zinc-500 dark:text-zinc-400 border-zinc-200 dark:border-zinc-700 hover:border-rose-400 hover:text-rose-600"
                  }"
                  title="${isFav ? "移出我的最愛" : "加入我的最愛"}"
                >
                  <i data-lucide="heart" class="w-3.5 h-3.5 ${isFav ? "fill-rose-500 text-rose-500" : ""}"></i>
                  <span>${isFav ? "已收藏" : "收藏"}</span>
                </button>
              </div>
              <div class="text-xs text-zinc-500 dark:text-zinc-400 mt-1 flex items-center gap-2 flex-wrap">
                <span>${escapeHtml(item.sector || "台灣上市股")}</span>
                <span>· 5日均量 <strong class="text-zinc-700 dark:text-zinc-300 tabular-nums">${Math.round(Number(item.avg_vol_5d_lots) || 0).toLocaleString("zh-TW")}</strong> 張</span>
                <span>· 報價 <span data-field="quote_time" class="tabular-nums">${escapeHtml(item.quote_time || "--:--")}</span></span>
              </div>
              <div class="flex items-center gap-1.5 flex-wrap mt-2">${chipsHtml}</div>
            </div>
          </div>

          <!-- 右側：即時資訊列 -->
          <div class="grid grid-cols-2 sm:grid-cols-4 gap-2.5 shrink-0">
            <div class="rounded-xl bg-zinc-50 dark:bg-zinc-950/70 border border-zinc-200/70 dark:border-zinc-800 px-3 py-2">
              <div class="text-[10px] text-zinc-500 dark:text-zinc-400">即時股價</div>
              <div data-field="price" class="text-lg font-extrabold text-zinc-900 dark:text-zinc-50 tabular-nums leading-tight mt-0.5">${Number(item.price).toFixed(2)}</div>
              <div data-field="change" class="text-xs font-bold tabular-nums ${getChangeColorClass(item.change)}">${formatChangeText(item.change, item.change_pct)}</div>
            </div>

            <div class="rounded-xl bg-zinc-50 dark:bg-zinc-950/70 border border-zinc-200/70 dark:border-zinc-800 px-3 py-2">
              <div class="text-[10px] text-zinc-500 dark:text-zinc-400">即時預估殖利率</div>
              <div data-field="yield" class="text-lg font-extrabold text-emerald-600 dark:text-emerald-400 tabular-nums leading-tight mt-0.5">${Number(item.live_yield_pct).toFixed(2)}%</div>
              <div class="text-[11px] text-zinc-500 dark:text-zinc-400 tabular-nums">保守股利 $${Number(item.est_dividend).toFixed(2)}</div>
            </div>

            <div class="rounded-xl bg-zinc-50 dark:bg-zinc-950/70 border border-zinc-200/70 dark:border-zinc-800 px-3 py-2">
              <div class="text-[10px] text-zinc-500 dark:text-zinc-400">保守合理價折價</div>
              <div data-field="mos" class="text-sm font-extrabold tabular-nums mt-1 ${st.mosText}">${formatMosText(item.margin_of_safety_pct)}</div>
              <div class="text-[11px] text-zinc-500 dark:text-zinc-400 tabular-nums">保守價 $${Number(item.fair_price_conservative).toFixed(1)}</div>
            </div>

            <div class="flex flex-col justify-between rounded-xl bg-zinc-50 dark:bg-zinc-950/70 border border-zinc-200/70 dark:border-zinc-800 px-3 py-2">
              <div class="text-[10px] text-zinc-500 dark:text-zinc-400">PE / PB / 發放率</div>
              <div class="text-[11px] font-bold text-zinc-800 dark:text-zinc-200 tabular-nums">
                ${Number(item.pe_ratio) > 0 ? `${Number(item.pe_ratio).toFixed(1)}x` : "--"} · ${
    Number(item.pb_ratio) > 0 ? Number(item.pb_ratio).toFixed(2) : "--"
  } · ${Number(item.payout_ratio_pct) > 0 ? `${Math.round(Number(item.payout_ratio_pct))}%` : "--"}
              </div>
              ${
                isAnalyzedPreview
                  ? `<button type="button" id="btn-close-analyzed-card" class="mt-1 inline-flex items-center justify-center gap-1 text-[11px] font-bold text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 cursor-pointer"><i data-lucide="x" class="w-3.5 h-3.5"></i><span>關閉體檢</span></button>`
                  : `<button type="button" data-stock-toggle="${escapeHtml(item.code)}" aria-expanded="${isOpen ? "true" : "false"}" class="mt-1 inline-flex items-center justify-center gap-1 text-[11px] font-bold text-emerald-700 dark:text-emerald-400 hover:underline cursor-pointer"><i data-lucide="${isOpen ? "chevron-up" : "chevron-down"}" class="w-3.5 h-3.5"></i><span>${isOpen ? "收合明細" : "展開評分與估值"}</span></button>`
              }
            </div>
          </div>
        </div>
        ${showPttMeta && item.ptt_meta ? renderPttMetaStrip(item.ptt_meta) : ""}
      </div>

      <!-- 懶載入展開明細區 -->
      <div data-stock-detail-panel="${escapeHtml(item.code)}" class="${isOpen ? "" : "hidden"}">
        ${isOpen ? renderStockDetailsBody(item.code, explicitDetail) : ""}
      </div>
    </div>
  `;
}

/** 展開或收合單檔個股明細（展開時懶載入 /api/stock/{code}/details 並快取於前端 Map） */
async function toggleStockDetails(code) {
  if (expandedCodes.has(code)) {
    expandedCodes.delete(code);
    updateSingleDetailContainer(code);
    return;
  }

  expandedCodes.add(code);
  if (!detailsCache.has(code)) {
    loadingDetailsCodes.add(code);
    updateSingleDetailContainer(code);
    try {
      const res = await fetch(`/api/stock/${encodeURIComponent(code)}/details`);
      if (res.ok) {
        const detailJson = await res.json();
        detailsCache.set(code, detailJson);
      }
    } catch {
      // 交由渲染呈現錯誤
    } finally {
      loadingDetailsCodes.delete(code);
      updateSingleDetailContainer(code);
    }
  } else {
    updateSingleDetailContainer(code);
  }
}

function updateSingleDetailContainer(code) {
  if (!currentContainer) return;
  const panels = currentContainer.querySelectorAll(`[data-stock-detail-panel="${CSS.escape(code)}"]`);
  const btns = currentContainer.querySelectorAll(`[data-stock-toggle="${CSS.escape(code)}"]`);
  const isOpen = expandedCodes.has(code);

  panels.forEach((panel) => {
    // 搜尋結果體檢卡永遠維持展開，不影響它
    if (panel.closest("#stocks-analyzed-wrap")) return;
    panel.innerHTML = isOpen ? renderStockDetailsBody(code) : "";
    panel.classList.toggle("hidden", !isOpen);
  });
  btns.forEach((btn) => {
    btn.setAttribute("aria-expanded", isOpen ? "true" : "false");
    btn.innerHTML = isOpen
      ? `<i data-lucide="chevron-up" class="w-3.5 h-3.5"></i><span>收合明細</span>`
      : `<i data-lucide="chevron-down" class="w-3.5 h-3.5"></i><span>展開評分與估值</span>`;
  });
  refreshIcons();
}

/** 切換我的最愛（同步寫入 SQLite 並即時更新按鈕狀態、分頁計數與我的最愛列表） */
async function toggleFavoriteStock(code) {
  try {
    const res = await fetch("/api/stocks/favorites/toggle", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code }),
    });
    const data = await res.json();
    if (!data.ok) {
      showToast(data.error || "操作我的最愛失敗");
      return;
    }
    favoriteItems = Array.isArray(data.favorites) ? data.favorites : [];
    favoriteCodes = new Set(data.favorite_codes || favoriteItems.map((f) => f.code));
    showToast(
      data.favorited
        ? `❤️ 已收藏「${data.name} (${data.code})」至我的最愛`
        : `已從我的最愛移除「${data.name} (${data.code})」`
    );

    // 同步更新搜尋結果與目前檢視（保留搜尋框輸入不中斷）
    syncFavoriteButtonsInDom();
    if (activeTab === "favorites") {
      renderMainTabContent();
    }
  } catch {
    showToast("更新我的最愛失敗，請檢查連線");
  }
}

function syncFavoriteButtonsInDom() {
  if (!currentContainer) return;
  const favCountEl = currentContainer.querySelector("#stocks-fav-count");
  if (favCountEl) favCountEl.textContent = String(favoriteCodes.size);

  currentContainer.querySelectorAll("[data-stock-fav]").forEach((btn) => {
    const code = btn.getAttribute("data-stock-fav");
    const isFav = favoriteCodes.has(code);
    btn.className = `inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold border transition-colors cursor-pointer ${
      isFav
        ? "bg-rose-50 dark:bg-rose-950/60 text-rose-600 dark:text-rose-300 border-rose-200 dark:border-rose-800"
        : "bg-white dark:bg-zinc-900 text-zinc-500 dark:text-zinc-400 border-zinc-200 dark:border-zinc-700 hover:border-rose-400 hover:text-rose-600"
    }`;
    btn.innerHTML = `<i data-lucide="heart" class="w-3.5 h-3.5 ${isFav ? "fill-rose-500 text-rose-500" : ""}"></i><span>${
      isFav ? "已收藏" : "收藏"
    }</span>`;
  });
  refreshIcons();
}

/** 執行代碼/名稱即時搜尋（只局部更新搜尋下拉區，絕不打斷輸入框焦點） */
async function performStockSearch(query) {
  const q = String(query || "").trim();
  searchQuery = q;
  if (!q) {
    searchResults = [];
    isSearching = false;
    renderSearchDropdown();
    return;
  }

  isSearching = true;
  renderSearchDropdown();
  try {
    const res = await fetch(`/api/stocks/search?q=${encodeURIComponent(q)}`);
    const data = await res.json();
    if (searchQuery === q) {
      searchResults = Array.isArray(data.results) ? data.results : [];
    }
  } catch {
    searchResults = [];
  } finally {
    isSearching = false;
    renderSearchDropdown();
  }
}

/** 對指定代碼執行即時單檔價值股息體檢（含 5 項硬性門檻、100 分模型與 PE/DDM 雙估值） */
async function analyzeAndShowStock(code) {
  const cleanCode = String(code || "").trim().toUpperCase();
  if (!cleanCode) return;

  isAnalyzingCode = cleanCode;
  analyzedStock = null;
  renderAnalyzedPanel();

  try {
    const res = await fetch(`/api/stock/${encodeURIComponent(cleanCode)}/analyze`);
    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      showToast(errData.error || `查無上市股票：${cleanCode}`);
      isAnalyzingCode = null;
      renderAnalyzedPanel();
      return;
    }
    const data = await res.json();
    analyzedStock = data;
    if (data.details) {
      detailsCache.set(cleanCode, data.details);
    }
  } catch {
    showToast("個股即時體檢失敗，請稍後再試");
  } finally {
    isAnalyzingCode = null;
    renderAnalyzedPanel();
  }
}

function renderSearchDropdown() {
  if (!currentContainer) return;
  const wrap = currentContainer.querySelector("#stocks-search-results-list");
  if (!wrap) return;

  if (!searchQuery) {
    wrap.innerHTML = "";
    return;
  }

  if (isSearching) {
    wrap.innerHTML = `
      <div class="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 px-3.5 py-2.5 text-xs text-zinc-500 flex items-center gap-2">
        <i data-lucide="loader-2" class="w-3.5 h-3.5 animate-spin text-emerald-600"></i>
        <span>搜尋上市股票「${escapeHtml(searchQuery)}」中...</span>
      </div>
    `;
    refreshIcons();
    return;
  }

  if (searchResults.length === 0) {
    wrap.innerHTML = `
      <div class="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950/60 px-3.5 py-3 text-xs text-zinc-500">
        查無符合「${escapeHtml(searchQuery)}」的上市股票，請確認 4 碼代碼或中文名稱。
      </div>
    `;
    return;
  }

  wrap.innerHTML = `
    <div class="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 divide-y divide-zinc-100 dark:divide-zinc-800 max-h-64 overflow-y-auto custom-scrollbar shadow-sm">
      ${searchResults
        .map((r) => {
          const isFav = favoriteCodes.has(r.code);
          return `
            <div class="px-3.5 py-2.5 flex items-center justify-between gap-2 hover:bg-zinc-50 dark:hover:bg-zinc-800/60 transition-colors">
              <button
                type="button"
                data-analyze-code="${escapeHtml(r.code)}"
                class="min-w-0 flex-1 text-left flex items-center gap-2.5 cursor-pointer"
              >
                <code class="px-2 py-0.5 rounded-md bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 text-xs font-extrabold tabular-nums shrink-0">${escapeHtml(r.code)}</code>
                <div class="min-w-0">
                  <div class="text-sm font-bold text-zinc-900 dark:text-zinc-50 truncate">
                    ${escapeHtml(r.name)}
                    <span class="text-[11px] font-normal text-zinc-400 ml-1">${escapeHtml(r.sector)}</span>
                  </div>
                  <div class="text-[11px] text-zinc-500 dark:text-zinc-400 tabular-nums">
                    現價 <strong class="text-zinc-800 dark:text-zinc-200">$${Number(r.price).toFixed(2)}</strong>
                    <span class="${getChangeColorClass(r.change)} ml-1">${formatChangeText(r.change, r.change_pct)}</span>
                    ${Number(r.twse_yield) > 0 ? ` · 殖利率 ${Number(r.twse_yield).toFixed(2)}%` : ""}
                  </div>
                </div>
              </button>

              <div class="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  data-analyze-code="${escapeHtml(r.code)}"
                  class="px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold cursor-pointer"
                >即時體檢</button>
                <button
                  type="button"
                  data-stock-fav="${escapeHtml(r.code)}"
                  class="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold border transition-colors cursor-pointer ${
                    isFav
                      ? "bg-rose-50 dark:bg-rose-950/60 text-rose-600 dark:text-rose-300 border-rose-200 dark:border-rose-800"
                      : "bg-white dark:bg-zinc-900 text-zinc-500 dark:text-zinc-400 border-zinc-200 dark:border-zinc-700 hover:border-rose-400 hover:text-rose-600"
                  }"
                >
                  <i data-lucide="heart" class="w-3.5 h-3.5 ${isFav ? "fill-rose-500 text-rose-500" : ""}"></i>
                  <span>${isFav ? "已收藏" : "收藏"}</span>
                </button>
              </div>
            </div>
          `;
        })
        .join("")}
    </div>
  `;

  wrap.querySelectorAll("[data-analyze-code]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const code = btn.getAttribute("data-analyze-code");
      if (code) analyzeAndShowStock(code);
    });
  });

  wrap.querySelectorAll("[data-stock-fav]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const code = btn.getAttribute("data-stock-fav");
      if (code) toggleFavoriteStock(code);
    });
  });

  refreshIcons();
}

function renderAnalyzedPanel() {
  if (!currentContainer) return;
  const wrap = currentContainer.querySelector("#stocks-analyzed-wrap");
  if (!wrap) return;

  if (isAnalyzingCode) {
    wrap.innerHTML = `
      <div class="rounded-2xl border border-emerald-200 dark:border-emerald-900 bg-emerald-50/50 dark:bg-emerald-950/20 p-4 text-xs text-emerald-800 dark:text-emerald-300 flex items-center gap-2.5">
        <i data-lucide="loader-2" class="w-4 h-4 animate-spin"></i>
        <span>正在對 <strong>${escapeHtml(isAnalyzingCode)}</strong> 執行 5 項硬性門檻、PE/DDM 雙估值與 100 分模型體檢...</span>
      </div>
    `;
    refreshIcons();
    return;
  }

  if (!analyzedStock || !analyzedStock.summary) {
    wrap.innerHTML = "";
    return;
  }

  wrap.innerHTML = `
    <div class="space-y-2">
      <div class="flex items-center justify-between text-xs px-1">
        <span class="font-bold text-emerald-700 dark:text-emerald-400 flex items-center gap-1.5">
          <i data-lucide="search-check" class="w-4 h-4"></i>
          <span>自訂查詢即時體檢結果</span>
        </span>
        <span class="text-[11px] font-semibold ${
          analyzedStock.hard_gates_passed ? "text-emerald-600 dark:text-emerald-400" : "text-amber-600 dark:text-amber-400"
        }">
          ${analyzedStock.hard_gates_passed ? "✓ 通過全部 5 項硬性門檻" : "⚠ 未完全符合 5 項硬性門檻（詳見下方檢核）"}
        </span>
      </div>
      ${renderStockCardHtml(analyzedStock.summary, {
        badgeLabel: "查詢",
        isAnalyzedPreview: true,
        explicitDetail: analyzedStock.details,
      })}
    </div>
  `;

  const closeBtn = wrap.querySelector("#btn-close-analyzed-card");
  if (closeBtn) {
    closeBtn.addEventListener("click", () => {
      analyzedStock = null;
      renderAnalyzedPanel();
    });
  }

  wrap.querySelectorAll("[data-stock-fav]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const code = btn.getAttribute("data-stock-fav");
      if (code) toggleFavoriteStock(code);
    });
  });

  refreshIcons();
}

async function loadPttTop5Data({ forceRefresh = false } = {}) {
  if (forceRefresh) {
    isRefreshingPtt = true;
  } else {
    isLoadingPtt = true;
  }
  pttError = null;
  if (activeTab === "ptt") {
    renderMainTabContent();
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 10000);

  try {
    const url = forceRefresh
      ? `/api/stocks/ptt-top5?refresh=true&_ts=${Date.now()}`
      : `/api/stocks/ptt-top5?_ts=${Date.now()}`;
    const res = await fetch(url, {
      cache: "no-store",
      signal: controller.signal,
    });
    if (!res.ok) {
      if (res.status === 404) {
        throw new Error(
          "後端服務尚未重啟載入新版 PTT 爬蟲 API（HTTP 404）。請於 Docker 主機執行：docker restart kent-no-playground 後重新整理。"
        );
      }
      throw new Error(`後端回應 HTTP ${res.status}`);
    }
    pttData = await res.json();
    pttError = null;
    const pttCountEl = currentContainer?.querySelector("#stocks-ptt-count");
    if (pttCountEl) {
      pttCountEl.textContent = String((pttData.items || []).length || 5);
    }
    if (forceRefresh) {
      showToast(
        pttData.is_live_ptt
          ? `🔥 已更新 PTT 股版近期 ${(pttData.items || []).length} 檔熱選標的`
          : "PTT 暫時無法連線，已套用備援熱門標的估值"
      );
    }
  } catch (err) {
    pttError =
      err?.name === "AbortError"
        ? "爬取 PTT 股版逾時（超過 10 秒），請點擊右上角「重新爬取 PTT」再試一次。"
        : err?.message || "讀取 PTT 股版標的失敗，請稍後再試。";
    if (forceRefresh) {
      showToast(pttError, 4500);
    }
  } finally {
    clearTimeout(timeoutId);
    isLoadingPtt = false;
    isRefreshingPtt = false;
    if (activeTab === "ptt") {
      renderMainTabContent();
    }
  }
}

function renderMainTabContent() {
  if (!currentContainer || !top5Data) return;
  const listWrap = currentContainer.querySelector("#stocks-tab-content-wrap");
  if (!listWrap) return;

  if (activeTab === "ptt") {
    if (isLoadingPtt && !pttData) {
      listWrap.innerHTML = `
        <div class="rounded-2xl border border-orange-200/80 dark:border-orange-900/70 bg-orange-50/40 dark:bg-orange-950/20 p-6 flex items-center justify-center gap-2.5 text-xs sm:text-sm text-orange-800 dark:text-orange-300">
          <i data-lucide="loader-2" class="w-4 h-4 animate-spin"></i>
          <span>正在爬取 PTT 股版近期熱門 [標的] 並套用 100 分與雙估值模型估算中...</span>
        </div>
      `;
      refreshIcons();
      return;
    }

    const pttItems = pttData?.items || [];
    const headerBanner = `
      <div class="rounded-2xl border border-orange-200/80 dark:border-orange-900/70 bg-orange-50/60 dark:bg-orange-950/25 px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
        <div class="min-w-0 space-y-0.5">
          <div class="flex items-center gap-2 flex-wrap">
            <span class="inline-flex items-center gap-1 text-xs font-extrabold text-orange-800 dark:text-orange-300">
              <i data-lucide="flame" class="w-4 h-4"></i>
              <span>PTT 股版近期 5 檔網友熱選標的</span>
            </span>
            <span class="px-2 py-0.5 rounded-full text-[10px] font-bold ${
              pttData?.is_live_ptt
                ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300"
                : "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300"
            }">${pttData?.is_live_ptt ? "PTT 即時爬蟲" : "離線備援"}</span>
            ${
              pttData?.updated_at_display
                ? `<span class="text-[11px] text-zinc-500 dark:text-zinc-400 tabular-nums">更新 ${escapeHtml(pttData.updated_at_display)}</span>`
                : ""
            }
          </div>
          <p class="text-[11px] text-zinc-600 dark:text-zinc-400">
            ${escapeHtml(pttData?.source || "PTT 股版")} · ${escapeHtml(pttData?.estimation_note || "全數套用現行 100 分與 PE/DDM 保守雙估值估算")}
          </p>
        </div>
        <button
          type="button"
          id="btn-stocks-refresh-ptt"
          ${isRefreshingPtt ? "disabled" : ""}
          class="shrink-0 inline-flex items-center justify-center gap-1.5 h-8 px-3 rounded-xl bg-orange-600 hover:bg-orange-700 disabled:opacity-60 text-white text-xs font-bold transition-colors cursor-pointer"
        >
          <i data-lucide="refresh-cw" class="w-3.5 h-3.5 ${isRefreshingPtt ? "animate-spin" : ""}"></i>
          <span>${isRefreshingPtt ? "重爬估算中..." : "重新爬取 PTT"}</span>
        </button>
      </div>
    `;

    if (pttItems.length === 0) {
      listWrap.innerHTML = `
        <div class="space-y-3">
          ${headerBanner}
          <div class="rounded-2xl border border-amber-300/85 dark:border-amber-800/80 bg-amber-50/75 dark:bg-amber-950/30 p-5 text-xs sm:text-sm text-amber-900 dark:text-amber-200 flex items-start gap-2.5">
            <i data-lucide="alert-circle" class="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5"></i>
            <div class="space-y-1">
              <div class="font-bold">目前無法載入 PTT 股版標的清單</div>
              <p class="text-xs text-amber-800/90 dark:text-amber-300/90 break-words">${escapeHtml(
                pttError || "暫無可估算之 PTT 股版標的，請點擊右上角「重新爬取 PTT」。"
              )}</p>
            </div>
          </div>
        </div>
      `;
    } else {
      listWrap.innerHTML = `
        <div class="space-y-3">
          ${headerBanner}
          ${pttItems
            .map((item, idx) =>
              renderStockCardHtml(item, {
                badgeLabel: `P${item.ptt_rank || idx + 1}`,
                showPttMeta: true,
              })
            )
            .join("")}
        </div>
      `;
    }

    const refreshPttBtn = listWrap.querySelector("#btn-stocks-refresh-ptt");
    if (refreshPttBtn) {
      refreshPttBtn.addEventListener("click", () => loadPttTop5Data({ forceRefresh: true }));
    }
  } else if (activeTab === "favorites") {
    if (favoriteItems.length === 0) {
      listWrap.innerHTML = `
        <div class="rounded-2xl border border-dashed border-zinc-300 dark:border-zinc-700 bg-zinc-50/70 dark:bg-zinc-950/40 p-8 text-center space-y-2">
          <div class="w-10 h-10 rounded-xl bg-rose-50 dark:bg-rose-950/50 text-rose-500 mx-auto flex items-center justify-center">
            <i data-lucide="heart" class="w-5 h-5"></i>
          </div>
          <div class="text-sm font-bold text-zinc-800 dark:text-zinc-200">我的最愛自選股清單目前是空的</div>
          <p class="text-xs text-zinc-500 dark:text-zinc-400">
            你可以在「每日精選 Top 5」或上方搜尋任意台股代碼／名稱，點擊「❤️ 收藏」永久加入追蹤（盤中同樣享 SSE 即時跳價）。
          </p>
        </div>
      `;
      refreshIcons();
      return;
    }

    listWrap.innerHTML = `
      <div class="space-y-3">
        ${favoriteItems
          .map((item) => renderStockCardHtml(item, { badgeLabel: "★" }))
          .join("")}
      </div>
    `;
  } else {
    const items = top5Data.items || [];
    if (items.length === 0) {
      listWrap.innerHTML = `<div class="text-sm text-zinc-500 text-center py-6">暫無符合 5 項硬性門檻之標的</div>`;
    } else {
      const hasOverflow = items.length > DEFAULT_VISIBLE_COUNT;
      const visibleItems = showAllTop10 || !hasOverflow ? items : items.slice(0, DEFAULT_VISIBLE_COUNT);
      const hiddenCount = Math.max(0, items.length - DEFAULT_VISIBLE_COUNT);

      const toggleOverflowBtnHtml = hasOverflow
        ? `
          <div class="pt-1 flex justify-center">
            <button
              type="button"
              id="btn-stocks-toggle-overflow"
              aria-expanded="${showAllTop10 ? "true" : "false"}"
              class="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl border border-zinc-200 dark:border-zinc-700 bg-zinc-50 hover:bg-zinc-100 dark:bg-zinc-900 dark:hover:bg-zinc-800 text-xs sm:text-sm font-bold text-zinc-700 dark:text-zinc-200 transition-colors cursor-pointer shadow-sm"
            >
              <i data-lucide="${showAllTop10 ? "chevron-up" : "chevron-down"}" class="w-4 h-4 text-emerald-600 dark:text-emerald-400"></i>
              <span>${
                showAllTop10
                  ? `收合第 ${DEFAULT_VISIBLE_COUNT + 1} ~ ${items.length} 檔（僅顯示前 ${DEFAULT_VISIBLE_COUNT} 檔）`
                  : `展開其餘 ${hiddenCount} 檔精選標的（#${DEFAULT_VISIBLE_COUNT + 1} ~ #${items.length}）`
              }</span>
            </button>
          </div>
        `
        : "";

      listWrap.innerHTML = `
        <div class="space-y-3">
          ${visibleItems.map((item) => renderStockCardHtml(item)).join("")}
        </div>
        ${toggleOverflowBtnHtml}
      `;
    }
  }

  const toggleOverflowBtn = listWrap.querySelector("#btn-stocks-toggle-overflow");
  if (toggleOverflowBtn) {
    toggleOverflowBtn.addEventListener("click", () => {
      showAllTop10 = !showAllTop10;
      renderMainTabContent();
    });
  }

  listWrap.querySelectorAll("[data-stock-toggle]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const code = btn.getAttribute("data-stock-toggle");
      if (code) toggleStockDetails(code);
    });
  });

  listWrap.querySelectorAll("[data-stock-fav]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const code = btn.getAttribute("data-stock-fav");
      if (code) toggleFavoriteStock(code);
    });
  });

  refreshIcons();
}

function updateSseStatusBadge() {
  if (!currentContainer) return;
  const badge = currentContainer.querySelector("#stocks-sse-badge");
  if (!badge) return;

  if (sseState === "live") {
    badge.className =
      "inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-bold bg-emerald-100 text-emerald-800 dark:bg-emerald-950/70 dark:text-emerald-300 border border-emerald-200/80 dark:border-emerald-800";
    badge.innerHTML = `<span class="w-2 h-2 rounded-full bg-emerald-500 animate-pulse"></span><span>盤中每 30 秒背景刷新 (${escapeHtml(sseMeta.taipei_time || "")})</span>`;
  } else if (sseState === "closed_market") {
    badge.className =
      "inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-zinc-100 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300 border border-zinc-200 dark:border-zinc-700";
    badge.innerHTML = `<span class="w-2 h-2 rounded-full bg-sky-500"></span><span>休市 · 每日 00:00 / 14:00 背景自動同步</span>`;
  } else if (sseState === "error") {
    badge.className =
      "inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-amber-100 text-amber-800 dark:bg-amber-950/70 dark:text-amber-300 border border-amber-200 dark:border-amber-800";
    badge.innerHTML = `<span class="w-2 h-2 rounded-full bg-amber-500"></span><span>報價背景重連中...</span>`;
  } else {
    badge.className =
      "inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-400";
    badge.innerHTML = `<span class="w-2 h-2 rounded-full bg-zinc-400 animate-pulse"></span><span>連線報價中...</span>`;
  }
}

/** 收到 SSE quotes 事件後，同步局部更新 Top 5、我的最愛與體檢卡的即時現價/漲跌幅/殖利率/折價幅度 */
function applyQuotesToDom(eventPayload) {
  if (!eventPayload || !eventPayload.quotes) return;

  sseMeta = {
    market_open: Boolean(eventPayload.market_open),
    taipei_time: eventPayload.taipei_time || "",
    active_clients: eventPayload.active_clients || 1,
    source: eventPayload.source || "",
  };
  sseState = sseMeta.market_open ? "live" : "closed_market";
  updateSseStatusBadge();

  if (!currentContainer) return;

  // 合併更新 Top 10、PTT 股版熱選 5 檔、我的最愛與當前體檢卡記憶體物件
  const allTracked = [
    ...(top5Data?.items || []),
    ...(pttData?.items || []),
    ...favoriteItems,
    ...(analyzedStock?.summary ? [analyzedStock.summary] : []),
  ];

  const updatedCodes = new Set();
  for (const item of allTracked) {
    const q = eventPayload.quotes[item.code];
    if (!q) continue;

    const priceChanged = Number(item.price) !== Number(q.price);
    Object.assign(item, {
      price: q.price,
      prev_close: q.prev_close,
      change: q.change,
      change_pct: q.change_pct,
      live_yield_pct: q.live_yield_pct,
      margin_of_safety_pct: q.margin_of_safety_pct,
      signal: q.signal,
      rating_label: q.rating_label,
      quote_time: q.quote_time,
    });

    if (updatedCodes.has(item.code)) continue;
    updatedCodes.add(item.code);

    const cards = currentContainer.querySelectorAll(`[data-stock-card="${CSS.escape(item.code)}"]`);
    const st = getRatingStyles(item.signal);

    cards.forEach((card) => {
      const priceEl = card.querySelector("[data-field='price']");
      const changeEl = card.querySelector("[data-field='change']");
      const yieldEl = card.querySelector("[data-field='yield']");
      const mosEl = card.querySelector("[data-field='mos']");
      const ratingEl = card.querySelector("[data-field='rating']");
      const timeEl = card.querySelector("[data-field='quote_time']");

      if (priceEl) priceEl.textContent = Number(item.price).toFixed(2);
      if (changeEl) {
        changeEl.textContent = formatChangeText(item.change, item.change_pct);
        changeEl.className = `text-xs font-bold tabular-nums ${getChangeColorClass(item.change)}`;
      }
      if (yieldEl) yieldEl.textContent = `${Number(item.live_yield_pct).toFixed(2)}%`;
      if (mosEl) {
        mosEl.textContent = formatMosText(item.margin_of_safety_pct);
        mosEl.className = `text-sm font-extrabold tabular-nums ${st.mosText}`;
      }
      if (ratingEl) {
        ratingEl.textContent = item.rating_label;
        ratingEl.className = `inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-bold ${st.badge}`;
      }
      if (timeEl && item.quote_time) {
        timeEl.textContent = item.quote_time;
      }

      if (priceChanged) {
        card.classList.remove("stock-quote-flash");
        void card.offsetWidth;
        card.classList.add("stock-quote-flash");
      }
    });
  }

  // 同步更新總覽頁價值股息卡片的即時現價與殖利率
  if (top5Data) {
    window.dispatchEvent(
      new CustomEvent("dashboard:widget-data", {
        detail: {
          id: "stocks",
          data: {
            items: (top5Data.items || []).slice(0, 3),
            totalItems: (top5Data.items || []).length,
            favoritesCount: favoriteItems.length || favoriteCodes.size,
            sseState,
            marketOpen: Boolean(sseMeta.market_open),
            updatedAt: top5Data.updated_at_display || "",
          },
        },
      })
    );
  }
}

function stopFallbackQuotePolling() {
  if (fallbackQuoteTimer) {
    clearInterval(fallbackQuoteTimer);
    fallbackQuoteTimer = null;
  }
}

function startFallbackQuotePollingIfNeeded() {
  if (fallbackQuoteTimer || !sseMeta.market_open) return;
  fallbackQuoteTimer = setInterval(async () => {
    if (document.hidden || sseState === "live" || !sseMeta.market_open) {
      if (sseState === "live" || !sseMeta.market_open) {
        stopFallbackQuotePolling();
      }
      return;
    }
    try {
      const res = await fetch("/api/quotes");
      if (res.ok) {
        applyQuotesToDom(await res.json());
      }
    } catch {
      // ignore silent background error
    }
  }, 30000);
}

function closeSseConnection() {
  stopFallbackQuotePolling();
  if (sseConnection) {
    try {
      sseConnection.close();
    } catch {
      // ignore
    }
    sseConnection = null;
  }
}

function connectSseStream() {
  if (typeof window === "undefined" || typeof window.EventSource === "undefined") {
    return;
  }
  closeSseConnection();
  sseState = "connecting";
  updateSseStatusBadge();

  const es = new EventSource("/api/quotes/stream");
  sseConnection = es;

  es.addEventListener("quotes", (ev) => {
    try {
      stopFallbackQuotePolling();
      applyQuotesToDom(JSON.parse(ev.data));
    } catch {
      // ignore
    }
  });

  es.addEventListener("top5_updated", async () => {
    detailsCache.clear();
    isRecomputing = false;
    // 背景靜默刷新，不跳出右下角通知 Toast
    await StocksWidget.loadInitialData();
  });

  es.onerror = () => {
    sseState = "error";
    updateSseStatusBadge();
    startFallbackQuotePollingIfNeeded();
  };

  if (!unloadBound) {
    unloadBound = true;
    window.addEventListener("beforeunload", closeSseConnection);
    window.addEventListener("pagehide", closeSseConnection);
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden && (!sseConnection || sseConnection.readyState === EventSource.CLOSED)) {
        connectSseStream();
      }
    });
  }
}

export const StocksWidget = {
  id: "stocks",
  name: "穩健價值股息每日精選 Top 10",
  description: "證交所 6 支 OpenAPI + MIS 即時校準 + FinMind 5年財報、每日 00:00/14:00 背景同步與盤中 SSE 推播",
  slotSelector: "#widget-slot-stocks",

  async mount(container) {
    currentContainer = container;
    await this.loadInitialData();
    connectSseStream();
  },

  async refresh() {
    await this.triggerRecompute();
  },

  async loadInitialData() {
    try {
      const [top5Res, favRes] = await Promise.all([
        fetch("/api/top5"),
        fetch("/api/stocks/favorites"),
      ]);
      if (!top5Res.ok) throw new Error(`HTTP ${top5Res.status}`);
      const cacheHeader = top5Res.headers.get("X-Cache") || "";
      const respMs = top5Res.headers.get("X-Response-Time-Ms") || "";
      top5Data = await top5Res.json();
      top5Data._x_cache = cacheHeader;
      top5Data._resp_ms = respMs;
      isRecomputing = Boolean(top5Data.is_updating);

      if (favRes.ok) {
        const favJson = await favRes.json();
        favoriteItems = Array.isArray(favJson.items) ? favJson.items : [];
        favoriteCodes = new Set(favJson.favorite_codes || favoriteItems.map((f) => f.code));
      } else if (Array.isArray(top5Data.favorite_codes)) {
        favoriteCodes = new Set(top5Data.favorite_codes);
      }

      if (top5Data.sse_status) {
        sseMeta = {
          ...sseMeta,
          market_open: Boolean(top5Data.sse_status.market_open),
          taipei_time: top5Data.sse_status.taipei_time || "",
        };
      }
      this.render();
      // 延遲 700ms 非阻塞背景預載 PTT 股版標的，優先將首屏連線通道讓給總覽即時新聞與氣象
      if (!pttData && !isLoadingPtt) {
        setTimeout(() => {
          if (!pttData && !isLoadingPtt) {
            loadPttTop5Data({ forceRefresh: false });
          }
        }, 700);
      }
    } catch (err) {
      if (currentContainer) {
        currentContainer.innerHTML = `
          <article class="ui-card p-6 text-center text-sm text-rose-600">
            載入每日精選 Top 5 失敗：${escapeHtml(err?.message || "連線異常")}
          </article>
        `;
      }
    }
  },

  async triggerRecompute() {
    if (isRecomputing) {
      showToast("背景選股運算進行中，完成後將自動刷新畫面");
      return;
    }
    isRecomputing = true;
    this.render();
    try {
      const res = await fetch("/api/top5/recompute", { method: "POST" });
      const data = await res.json();
      if (res.status === 202 || data.status === "updating") {
        showToast(data.message || "已於背景執行三階段選股，完成後自動更新");
        setTimeout(async () => {
          await this.loadInitialData();
        }, 3500);
      } else {
        isRecomputing = false;
        await this.loadInitialData();
      }
    } catch {
      isRecomputing = false;
      this.render();
      showToast("觸發重新運算失敗，請檢查連線");
    }
  },

  render() {
    if (!currentContainer || !top5Data) return;
    window.dispatchEvent(
      new CustomEvent("dashboard:widget-data", {
        detail: {
          id: "stocks",
          data: {
            items: (top5Data.items || []).slice(0, 3),
            totalItems: (top5Data.items || []).length,
            favoritesCount: favoriteItems.length || favoriteCodes.size,
            sseState,
            marketOpen: Boolean(sseMeta.market_open),
            updatedAt: top5Data.updated_at_display || "",
          },
        },
      })
    );

    const stats = top5Data.stats || {};
    const cachePill = top5Data._x_cache
      ? `<span class="px-2 py-0.5 rounded-md bg-zinc-100 dark:bg-zinc-800 text-[11px] font-mono text-zinc-600 dark:text-zinc-300">${escapeHtml(top5Data._x_cache)}${
          top5Data._resp_ms ? ` · ${escapeHtml(top5Data._resp_ms)}ms` : ""
        }</span>`
      : "";

    const quickChipsHtml = QUICK_STOCK_CHIPS.map(
      (c) => `
      <button
        type="button"
        data-quick-stock-code="${escapeHtml(c.code)}"
        class="shrink-0 px-2.5 py-1 rounded-full text-xs font-semibold border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-zinc-700 dark:text-zinc-200 hover:border-emerald-500 hover:text-emerald-700 dark:hover:text-emerald-300 transition-colors cursor-pointer"
      >${escapeHtml(c.label)}</button>
    `
    ).join("");

    currentContainer.innerHTML = `
      <article class="ui-card">
        <div class="ui-card-header">
          <div class="flex items-center gap-3 min-w-0">
            <div class="w-10 h-10 rounded-xl bg-emerald-50 dark:bg-emerald-950/60 text-emerald-600 dark:text-emerald-400 border border-emerald-200/70 dark:border-emerald-900 flex items-center justify-center shrink-0">
              <i data-lucide="trending-up" class="w-5 h-5"></i>
            </div>
            <div class="min-w-0">
              <div class="flex items-center gap-2 flex-wrap">
                <h2 class="text-base sm:text-lg font-extrabold tracking-tight truncate">每日精選 Top ${(top5Data.items || []).length || 10}（穩健價值股息）</h2>
                ${cachePill}
              </div>
              <p class="text-xs text-zinc-500 dark:text-zinc-400 truncate">
                最後更新：${escapeHtml(top5Data.updated_at_display || "")} · 掃描 ${stats.stage1_total || "-"} 檔 → 精選 ${(top5Data.items || []).length || 10} 檔（預設顯示前 5 檔，可展開其餘標的）
              </p>
            </div>
          </div>

          <div class="flex items-center gap-2 flex-wrap">
            <span id="stocks-sse-badge"></span>
            <button
              type="button"
              id="btn-stocks-recompute"
              class="ui-btn-primary !h-9 text-xs"
              ${isRecomputing ? "disabled" : ""}
            >
              <i data-lucide="refresh-cw" class="w-3.5 h-3.5 ${isRecomputing ? "animate-spin" : ""}"></i>
              <span>${isRecomputing ? "背景運算中..." : "立即重新運算"}</span>
            </button>
          </div>
        </div>

        <div class="ui-card-body space-y-4">
          <!-- 置頂醒目台股查詢與即時體檢 Search Dock -->
          <div class="ui-search-dock space-y-3" data-search-theme="emerald">
            <div class="flex items-center justify-between gap-2 flex-wrap">
              <div class="flex items-center gap-2 flex-wrap">
                <span class="ui-search-dock-pill">
                  <i data-lucide="search" class="w-3.5 h-3.5"></i>
                  <span>任意台股代碼／名稱即時體檢搜尋</span>
                </span>
                <span class="text-xs text-zinc-500 dark:text-zinc-400">支援 4 碼代碼或中文名稱，輸入後按 Enter 或點擊查詢</span>
              </div>
              <kbd class="ui-search-kbd" title="按 / 快速聚焦搜尋欄">/</kbd>
            </div>

            <div class="ui-search-shell">
              <span class="ui-search-icon-badge">
                <i data-lucide="search" class="w-4 h-4"></i>
              </span>
              <input
                id="stocks-search-input"
                data-module-search-input
                type="search"
                autocomplete="off"
                value="${escapeHtml(searchQuery)}"
                placeholder="輸入台股代碼或股名，如：2330、台積電、兆豐金、00878..."
                class="ui-search-input"
              />
              <button
                type="button"
                id="btn-stocks-search-clear"
                aria-label="清除查詢"
                class="ui-search-clear-btn ${searchQuery ? "" : "hidden"}"
              >
                <i data-lucide="x" class="w-3.5 h-3.5"></i>
                <span>清除</span>
              </button>
              <button
                type="button"
                id="btn-stocks-search-submit"
                class="ui-search-action-btn"
              >
                <i data-lucide="search-check" class="w-3.5 h-3.5"></i>
                <span class="hidden sm:inline">立即體檢</span>
              </button>
            </div>

            <!-- 熱門台股快選 Chips -->
            <div class="flex items-center gap-1.5 overflow-x-auto pb-0.5 market-chips-scroll">
              <span class="text-[11px] font-bold text-emerald-700 dark:text-emerald-300 shrink-0 mr-0.5">熱門快查：</span>
              ${quickChipsHtml}
            </div>
          </div>

          <!-- 搜尋下拉結果區 & 單檔體檢區（緊接搜尋欄下方，立即看見結果） -->
          <div id="stocks-search-results-list"></div>
          <div id="stocks-analyzed-wrap"></div>

          <!-- 分頁切換（每日精選 Top 10 / PTT 股版熱議 5 檔 / 我的最愛） -->
          <div class="flex items-center justify-between gap-3 flex-wrap pt-1">
            <div class="seg-tabs" role="tablist" aria-label="股市檢視切換">
              <button
                type="button"
                role="tab"
                data-stocks-tab="top5"
                class="seg-tab ${activeTab === "top5" ? "active" : ""}"
              >
                <i data-lucide="award" class="w-3.5 h-3.5"></i>
                <span>每日精選 Top ${(top5Data.items || []).length || 10}</span>
              </button>
              <button
                type="button"
                role="tab"
                data-stocks-tab="ptt"
                class="seg-tab ${activeTab === "ptt" ? "active" : ""}"
              >
                <i data-lucide="flame" class="w-3.5 h-3.5 text-orange-500"></i>
                <span>PTT 股版標的 (<span id="stocks-ptt-count">${(pttData?.items || []).length || 5}</span>)</span>
              </button>
              <button
                type="button"
                role="tab"
                data-stocks-tab="favorites"
                class="seg-tab ${activeTab === "favorites" ? "active" : ""}"
              >
                <i data-lucide="heart" class="w-3.5 h-3.5 text-rose-500"></i>
                <span>我的最愛 (<span id="stocks-fav-count">${favoriteCodes.size}</span>)</span>
              </button>
            </div>
          </div>

          <!-- 主清單（每日精選 Top 10 或 我的最愛） -->
          <div id="stocks-tab-content-wrap"></div>
        </div>

        <div class="ui-card-footer">
          <span>資料來源：臺灣證券交易所公開資料 + MIS 即時校準（盤中免開網頁背景持續更新 · 每日 00:00 / 14:00 自動同步）</span>
          <span class="font-semibold text-zinc-600 dark:text-zinc-300">本資訊僅為個人量化研究紀錄，非投資建議</span>
        </div>
      </article>
    `;

    updateSseStatusBadge();
    renderSearchDropdown();
    renderAnalyzedPanel();
    renderMainTabContent();
    this.bindEvents();
    refreshIcons();
  },

  bindEvents() {
    if (!currentContainer) return;

    const recomputeBtn = currentContainer.querySelector("#btn-stocks-recompute");
    if (recomputeBtn) {
      recomputeBtn.addEventListener("click", () => this.triggerRecompute());
    }

    currentContainer.querySelectorAll("[data-stocks-tab]").forEach((tabBtn) => {
      tabBtn.addEventListener("click", () => {
        const nextTab = tabBtn.getAttribute("data-stocks-tab");
        if (!nextTab || nextTab === activeTab) return;
        activeTab = nextTab;
        currentContainer.querySelectorAll("[data-stocks-tab]").forEach((b) => {
          b.classList.toggle("active", b.getAttribute("data-stocks-tab") === activeTab);
        });
        if (activeTab === "ptt" && !pttData && !isLoadingPtt) {
          loadPttTop5Data({ forceRefresh: false });
          return;
        }
        renderMainTabContent();
      });
    });

    const searchInput = currentContainer.querySelector("#stocks-search-input");
    const clearBtn = currentContainer.querySelector("#btn-stocks-search-clear");
    const submitBtn = currentContainer.querySelector("#btn-stocks-search-submit");
    const runSubmitSearch = () => {
      const val = (searchInput?.value || "").trim();
      if (!val) {
        searchInput?.focus();
        return;
      }
      if (/^[0-9A-Za-z]{4,6}$/.test(val)) {
        analyzeAndShowStock(val);
      } else if (searchResults.length > 0) {
        analyzeAndShowStock(searchResults[0].code);
      } else {
        performStockSearch(val);
      }
    };
    if (searchInput) {
      searchInput.addEventListener("input", () => {
        const val = searchInput.value;
        if (clearBtn) clearBtn.classList.toggle("hidden", !val.trim());
        clearTimeout(searchDebounceTimer);
        searchDebounceTimer = setTimeout(() => {
          performStockSearch(val);
        }, 180);
      });
      searchInput.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          runSubmitSearch();
        }
      });
    }
    if (submitBtn) {
      submitBtn.addEventListener("click", runSubmitSearch);
    }

    if (clearBtn) {
      clearBtn.addEventListener("click", () => {
        if (searchInput) {
          searchInput.value = "";
          searchInput.focus();
        }
        clearBtn.classList.add("hidden");
        searchQuery = "";
        searchResults = [];
        renderSearchDropdown();
      });
    }

    currentContainer.querySelectorAll("[data-quick-stock-code]").forEach((chip) => {
      chip.addEventListener("click", () => {
        const code = chip.getAttribute("data-quick-stock-code");
        if (code) analyzeAndShowStock(code);
      });
    });
  },
};
