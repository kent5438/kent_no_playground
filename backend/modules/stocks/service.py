"""
Module 6: 穩健價值股息每日精選（Daily Value & Dividend Top 5）服務層與盤中 SSE 報價推播
整合：
1. 三階段量化選股引擎（screener.py）：TWSE 6 支 OpenAPI + FinMind 近 5 年財報季快取 + 5 項硬性門檻 + 100 分 5 維度評分
2. 雙層快取架構：RAM 記憶體優先（< 20ms） + SQLite stock_daily_top5 磁碟持久化備援（Stale-While-Revalidate）
3. 非阻塞手動重算（POST /api/top5/recompute -> 202 Accepted）與背景任務去重
4. 單一共享盤中報價器（StockQuoteBroker）：
   - 同時支援 SSE (/api/quotes/stream) 與 REST Proxy (/api/quotes?codes=...)
   - 15~30 秒記憶體快取防限流；僅於開盤時段（週一~五 09:00–13:35 Asia/Taipei）抓證交所 MIS，休市直接回傳最新收盤價
5. 首頁瘦身懶載入：/api/top5 僅回傳卡片摘要；/api/stock/{code}/details 按需載入 5 維度細項、PE/DDM 雙估值、5 年走勢與風險標籤
"""
import concurrent.futures
import json
import queue
import threading
import time
import urllib.parse
from datetime import datetime
from typing import Any, Dict, List, Optional, Set, Tuple

from backend.core.cache import get_taipei_now, is_twse_market_open, memory_cache
from backend.core.database import get_db
from backend.core.module_registry import BaseModule
from backend.modules.stocks.ptt_crawler import PTT_TOP_N, crawl_ptt_stock_top5
from backend.modules.stocks.screener import (
    MIN_OUTLOOK_SCORE_5,
    TOP_N_STOCKS,
    analyze_single_stock,
    fetch_twse_mis_quotes_batch,
    http_get_json,
    recompute_live_metrics_for_price,
    run_daily_screening_pipeline,
    safe_float,
    search_market_directory,
)

TOP5_CACHE_KEY = "stocks_top10_summary_v4"
FAVORITES_CACHE_KEY = "stocks_favorites_v1"
PTT_TOP5_CACHE_KEY = "stocks_ptt_top5_v1"
DETAILS_CACHE_PREFIX = "stocks_detail_v3_"
MIS_PROXY_CACHE_PREFIX = "stocks_mis_proxy_"
RECOMPUTE_JOB_KEY = "stocks_top10_recompute_v4"
PTT_REFRESH_JOB_KEY = "stocks_ptt_top5_refresh_v1"
TOP5_TTL_SECONDS = 0  # 當日快取常駐 RAM，於每日 00:00、14:00 排程或手動重算時更新（盤中背景持續同步即時價）
PTT_TOP5_TTL_SECONDS = 1800  # PTT 股版熱門標的快取 30 分鐘（支援手動即時重爬）
DETAILS_TTL_SECONDS = 12 * 3600
MIS_CACHE_TTL_SECONDS = 25  # 盤中 25 秒記憶體快取（防限流）
MIS_AFTER_HOURS_TTL_SECONDS = 300  # 盤後 5 分鐘快取（確保隨時取得當日 13:30 實際收盤價）
SSE_POLL_INTERVAL_SECONDS = 30
BACKGROUND_IDLE_POLL_INTERVAL_SECONDS = 60  # 無瀏覽器連線時盤中每 60 秒於後端靜默更新
AUTO_RECOMPUTE_COOLDOWN_SECONDS = 1800  # 背景自動重算冷卻保護（避免任何異常狀態下重複迴圈觸發）
DAILY_SCHEDULE_HOURS = (0, 14)  # 每日台灣時間 00:00 與 14:00 自動背景同步重算

TWSE_MIS_API_URL = "https://mis.twse.com.tw/stock/api/getStockInfo.jsp"
TWSE_MOPS_NEWS_URL = "https://openapi.twse.com.tw/v1/opendata/t187ap04_L"


class StockQuoteBroker:
    """
    單一共享盤中／盤後抓價器（Single Shared Poller for SSE & REST Proxy）
    - 開盤時段（週一～週五 09:00–13:35 Asia/Taipei）：即使未開啟網頁（active_sse_clients == 0），
      後端依然自動於背景持續輪詢證交所 MIS（有人看網頁每 30 秒、無人開網頁每 60 秒），隨時維持最新即時股價。
    - 休市時段（13:35 後與假日）：允許以 5 分鐘快取向證交所 MIS 校準當日 13:30 實際收盤價，杜絕股價落差。
    """

    def __init__(self, get_top5_items_fn, on_quote_update_fn=None):
        self._lock = threading.RLock()
        self._subscribers: Set[queue.Queue] = set()
        self._latest_quotes: Dict[str, Dict[str, Any]] = {}
        self._poller_thread: Optional[threading.Thread] = None
        self._poller_running = False
        self._last_poll_at: Optional[str] = None
        self._last_poll_source: str = "close_cache"
        self._get_top5_items = get_top5_items_fn
        self._on_quote_update = on_quote_update_fn

    @property
    def active_sse_clients(self) -> int:
        with self._lock:
            return len(self._subscribers)

    def status(self) -> Dict[str, Any]:
        now_tp = get_taipei_now()
        with self._lock:
            return {
                "active_sse_clients": len(self._subscribers),
                "market_open": is_twse_market_open(now_tp),
                "poller_running": self._poller_running,
                "poll_interval_seconds": SSE_POLL_INTERVAL_SECONDS,
                "proxy_cache_ttl_seconds": MIS_CACHE_TTL_SECONDS,
                "last_poll_at": self._last_poll_at,
                "last_poll_source": self._last_poll_source,
                "taipei_time": now_tp.strftime("%Y-%m-%d %H:%M:%S"),
            }

    def sync_from_top5(self, items: List[Dict[str, Any]]) -> None:
        with self._lock:
            for item in items:
                code = item["code"]
                self._latest_quotes[code] = {
                    "code": code,
                    "name": item["name"],
                    "price": item["price"],
                    "prev_close": item["prev_close"],
                    "change": item["change"],
                    "change_pct": item["change_pct"],
                    "est_dividend": item["est_dividend"],
                    "live_yield_pct": item["live_yield_pct"],
                    "fair_price_conservative": item["fair_price_conservative"],
                    "margin_of_safety_pct": item["margin_of_safety_pct"],
                    "signal": item["signal"],
                    "rating_label": item["rating_label"],
                    "quote_time": item.get("quote_time") or get_taipei_now().strftime("%H:%M:%S"),
                }

    def build_quotes_event_payload(self, source: str = "snapshot") -> Dict[str, Any]:
        now_tp = get_taipei_now()
        items = self._get_top5_items()
        with self._lock:
            if not self._latest_quotes and items:
                self.sync_from_top5(items)
            quotes = {}
            for item in items:
                code = item["code"]
                quotes[code] = self._latest_quotes.get(code) or {
                    "code": code,
                    "name": item["name"],
                    "price": item["price"],
                    "prev_close": item["prev_close"],
                    "change": item["change"],
                    "change_pct": item["change_pct"],
                    "est_dividend": item["est_dividend"],
                    "live_yield_pct": item["live_yield_pct"],
                    "fair_price_conservative": item["fair_price_conservative"],
                    "margin_of_safety_pct": item["margin_of_safety_pct"],
                    "signal": item["signal"],
                    "rating_label": item["rating_label"],
                    "quote_time": item.get("quote_time") or now_tp.strftime("%H:%M:%S"),
                }
            return {
                "timestamp": now_tp.isoformat(),
                "taipei_time": now_tp.strftime("%H:%M:%S"),
                "market_open": is_twse_market_open(now_tp),
                "active_clients": len(self._subscribers),
                "source": source,
                "quotes": quotes,
            }

    def subscribe(self) -> queue.Queue:
        q: queue.Queue = queue.Queue(maxsize=32)
        with self._lock:
            self._subscribers.add(q)
            if is_twse_market_open() and not self._poller_running:
                self._start_poller_locked()
        self._enqueue_safe(q, ("quotes", self.build_quotes_event_payload(source="initial_snapshot")))
        return q

    def unsubscribe(self, q: queue.Queue) -> None:
        with self._lock:
            self._subscribers.discard(q)

    def broadcast(self, event_name: str, payload: Dict[str, Any]) -> None:
        with self._lock:
            targets = list(self._subscribers)
        for q in targets:
            self._enqueue_safe(q, (event_name, payload))

    @staticmethod
    def _enqueue_safe(q: queue.Queue, item: Tuple[str, Dict[str, Any]]) -> None:
        try:
            q.put_nowait(item)
        except queue.Full:
            try:
                q.get_nowait()
                q.put_nowait(item)
            except Exception:
                pass

    def _start_poller_locked(self) -> None:
        self._poller_running = True
        self._poller_thread = threading.Thread(
            target=self._poll_loop,
            name="twse-mis-sse-poller",
            daemon=True,
        )
        self._poller_thread.start()

    def ensure_poller_if_needed(self) -> None:
        """開盤時段無論是否開啟網頁，自動維持後端背景抓價器持續運作。"""
        with self._lock:
            if is_twse_market_open() and not self._poller_running:
                self._start_poller_locked()

    def _poll_loop(self) -> None:
        try:
            while True:
                now_tp = get_taipei_now()
                if not is_twse_market_open(now_tp):
                    break

                updated = self._fetch_twse_mis_for_top5()
                if updated and self.active_sse_clients > 0:
                    payload = self.build_quotes_event_payload(source="twse_mis_live")
                    self.broadcast("quotes", payload)

                # 有瀏覽器連線時每 30 秒刷新；無人開網頁時仍於背景每 60 秒更新一次
                wait_sec = SSE_POLL_INTERVAL_SECONDS if self.active_sse_clients > 0 else BACKGROUND_IDLE_POLL_INTERVAL_SECONDS
                for _ in range(wait_sec):
                    time.sleep(1)
                    if not is_twse_market_open():
                        return
                    # 若原本無人開網頁但中途有人開啟網頁，提早結束等待立即切回 30 秒節奏
                    if wait_sec == BACKGROUND_IDLE_POLL_INTERVAL_SECONDS and self.active_sse_clients > 0:
                        break
        finally:
            with self._lock:
                self._poller_running = False

    def _fetch_twse_mis_raw(self, codes: List[str], force: bool = False) -> Optional[Dict[str, Dict[str, Any]]]:
        """受記憶體快取保護的證交所 MIS 批次查詢（支援盤中即時價與盤後實際收盤價校準）。"""
        clean_codes = sorted({str(c).strip() for c in codes if str(c).strip().isalnum()})
        if not clean_codes:
            return {}

        cache_key = f"{MIS_PROXY_CACHE_PREFIX}{'_'.join(clean_codes)}"
        if not force:
            cached, is_fresh, _ = memory_cache.get(cache_key)
            if cached is not None and is_fresh:
                return cached

        parsed = fetch_twse_mis_quotes_batch(clean_codes, timeout=6.0)
        if parsed:
            ttl = MIS_CACHE_TTL_SECONDS if is_twse_market_open() else MIS_AFTER_HOURS_TTL_SECONDS
            memory_cache.set(cache_key, parsed, ttl_seconds=ttl, persist_disk=False)
            return parsed
        return None

    def _fetch_twse_mis_for_top5(self, force: bool = False) -> bool:
        items = self._get_top5_items()
        if not items:
            return False
        codes = [it["code"] for it in items]
        raw_map = self._fetch_twse_mis_raw(codes, force=force)
        if not raw_map:
            return False

        item_map = {it["code"]: it for it in items}
        updated_quotes: Dict[str, Dict[str, Any]] = {}

        for code, raw_q in raw_map.items():
            base_item = item_map.get(code)
            if not base_item:
                continue
            metrics = recompute_live_metrics_for_price(
                price=raw_q["price"],
                prev_close=raw_q["prev_close"] or base_item["prev_close"],
                est_dividend=base_item["est_dividend"],
                fair_price_conservative=base_item["fair_price_conservative"],
                total_score=base_item["total_score"],
            )
            updated_quotes[code] = {
                "code": code,
                "name": base_item["name"],
                **metrics,
                "est_dividend": base_item["est_dividend"],
                "fair_price_conservative": base_item["fair_price_conservative"],
                "quote_time": raw_q["quote_time"],
            }

        if not updated_quotes:
            return False

        with self._lock:
            self._latest_quotes.update(updated_quotes)
            self._last_poll_at = get_taipei_now().isoformat()
            self._last_poll_source = "twse_mis_live" if is_twse_market_open() else "twse_mis_close_sync"

        if callable(self._on_quote_update):
            self._on_quote_update(updated_quotes)
        return True

    def get_quotes_proxy(self, codes: Optional[List[str]] = None) -> Dict[str, Any]:
        """
        REST Proxy 端點（GET /api/quotes?codes=...）：
        - 開盤時段：25 秒記憶體快取查詢證交所 MIS 即時成交價
        - 休市時段：5 分鐘記憶體快取查詢證交所 MIS 當日實際收盤價（確保與盤後真實收盤零落差）
        """
        now_tp = get_taipei_now()
        market_open = is_twse_market_open(now_tp)
        items = self._get_top5_items()
        item_map = {it["code"]: it for it in items}

        target_codes = [c.strip() for c in (codes or []) if c.strip().isalnum()]
        if not target_codes:
            target_codes = [it["code"] for it in items]

        quotes_out: Dict[str, Dict[str, Any]] = {}
        source = "close_cache"

        if target_codes:
            raw_map = self._fetch_twse_mis_raw(target_codes)
            if raw_map:
                source = "twse_mis_cached_proxy" if market_open else "twse_mis_close_sync"
                for code, raw_q in raw_map.items():
                    base = item_map.get(code)
                    if base:
                        metrics = recompute_live_metrics_for_price(
                            price=raw_q["price"],
                            prev_close=raw_q["prev_close"] or base["prev_close"],
                            est_dividend=base["est_dividend"],
                            fair_price_conservative=base["fair_price_conservative"],
                            total_score=base["total_score"],
                        )
                        quotes_out[code] = {
                            "code": code,
                            "name": base["name"],
                            **metrics,
                            "est_dividend": base["est_dividend"],
                            "fair_price_conservative": base["fair_price_conservative"],
                            "quote_time": raw_q["quote_time"],
                        }
                    else:
                        change = round(raw_q["price"] - raw_q["prev_close"], 2)
                        change_pct = round((change / raw_q["prev_close"]) * 100.0, 2) if raw_q["prev_close"] > 0 else 0.0
                        quotes_out[code] = {
                            **raw_q,
                            "change": change,
                            "change_pct": change_pct,
                        }

        # 休市或 MIS 查無時，直接以最新收盤快取補足
        for code in target_codes:
            if code in quotes_out:
                continue
            with self._lock:
                if code in self._latest_quotes:
                    quotes_out[code] = self._latest_quotes[code]
                    continue
            base = item_map.get(code)
            if base:
                quotes_out[code] = {
                    "code": code,
                    "name": base["name"],
                    "price": base["price"],
                    "prev_close": base["prev_close"],
                    "change": base["change"],
                    "change_pct": base["change_pct"],
                    "est_dividend": base["est_dividend"],
                    "live_yield_pct": base["live_yield_pct"],
                    "fair_price_conservative": base["fair_price_conservative"],
                    "margin_of_safety_pct": base["margin_of_safety_pct"],
                    "signal": base["signal"],
                    "rating_label": base["rating_label"],
                    "quote_time": base.get("quote_time") or now_tp.strftime("%H:%M:%S"),
                }

        return {
            "timestamp": now_tp.isoformat(),
            "taipei_time": now_tp.strftime("%H:%M:%S"),
            "market_open": market_open,
            "cache_ttl_seconds": MIS_CACHE_TTL_SECONDS,
            "source": source,
            "quotes": quotes_out,
        }


class StocksDividendModule(BaseModule):
    module_id = "stocks"
    name = "穩健價值股息每日精選 Top 10"
    description = "證交所 6 支 OpenAPI + MIS 即時價校準 + FinMind 5年財報、每日 00:00/14:00 同步與盤中背景更新"

    def __init__(self):
        self._auto_recompute_lock = threading.RLock()
        self._ptt_build_lock = threading.Lock()
        self._last_auto_recompute_ts: float = 0.0
        self.quote_broker = StockQuoteBroker(
            get_top5_items_fn=self._get_current_top5_items_fast,
            on_quote_update_fn=self._apply_live_quotes_to_ram,
        )

    def _trigger_auto_recompute_with_cooldown(self, reason: str) -> bool:
        """受冷卻時間保護的自動背景重算，杜絕快取狀態異常時造成重複重算迴圈。"""
        now_ts = time.time()
        with self._auto_recompute_lock:
            if (now_ts - self._last_auto_recompute_ts) < AUTO_RECOMPUTE_COOLDOWN_SECONDS:
                return False
            started = self.trigger_recompute_async(reason=reason)
            if started:
                self._last_auto_recompute_ts = now_ts
            return started

    def _get_current_top5_items_fast(self) -> List[Dict[str, Any]]:
        """合併 Top 10、PTT 股版熱選 Top 5 與「我的最愛」自選股供盤中單一共享 SSE 抓價器同步追蹤。"""
        merged: Dict[str, Dict[str, Any]] = {}
        val, _, _ = memory_cache.get(TOP5_CACHE_KEY)
        if val and isinstance(val.get("items"), list):
            for it in val["items"]:
                merged[it["code"]] = it

        ptt_val, _, _ = memory_cache.get(PTT_TOP5_CACHE_KEY)
        if ptt_val and isinstance(ptt_val.get("items"), list):
            for it in ptt_val["items"]:
                code = it.get("code")
                if code and code not in merged:
                    merged[code] = it

        favs = self._get_favorites_ram_or_db()
        for fav in favs:
            code = fav.get("code")
            if code and code not in merged:
                merged[code] = fav
        return list(merged.values())

    def _apply_live_quotes_to_ram(self, updated_quotes: Dict[str, Dict[str, Any]]) -> None:
        val, _, ts = memory_cache.get(TOP5_CACHE_KEY)
        if val and isinstance(val.get("items"), list):
            changed = False
            for item in val["items"]:
                q = updated_quotes.get(item["code"])
                if q:
                    item["price"] = q["price"]
                    item["prev_close"] = q["prev_close"]
                    item["change"] = q["change"]
                    item["change_pct"] = q["change_pct"]
                    item["live_yield_pct"] = q["live_yield_pct"]
                    item["margin_of_safety_pct"] = q["margin_of_safety_pct"]
                    item["signal"] = q["signal"]
                    item["rating_label"] = q["rating_label"]
                    item["quote_time"] = q["quote_time"]
                    changed = True
            if changed:
                memory_cache.set(TOP5_CACHE_KEY, val, ttl_seconds=TOP5_TTL_SECONDS, persist_disk=False, updated_at=ts)

        ptt_val, _, ptt_ts = memory_cache.get(PTT_TOP5_CACHE_KEY)
        if ptt_val and isinstance(ptt_val.get("items"), list):
            ptt_changed = False
            for item in ptt_val["items"]:
                q = updated_quotes.get(item.get("code"))
                if q:
                    item["price"] = q["price"]
                    item["prev_close"] = q["prev_close"]
                    item["change"] = q["change"]
                    item["change_pct"] = q["change_pct"]
                    item["live_yield_pct"] = q["live_yield_pct"]
                    item["margin_of_safety_pct"] = q["margin_of_safety_pct"]
                    item["signal"] = q["signal"]
                    item["rating_label"] = q["rating_label"]
                    item["quote_time"] = q["quote_time"]
                    ptt_changed = True
            if ptt_changed:
                memory_cache.set(
                    PTT_TOP5_CACHE_KEY,
                    ptt_val,
                    ttl_seconds=PTT_TOP5_TTL_SECONDS,
                    persist_disk=False,
                    updated_at=ptt_ts,
                )

        favs, _, fav_ts = memory_cache.get(FAVORITES_CACHE_KEY)
        if isinstance(favs, list):
            fav_changed = False
            for item in favs:
                q = updated_quotes.get(item.get("code"))
                if q:
                    item["price"] = q["price"]
                    item["prev_close"] = q["prev_close"]
                    item["change"] = q["change"]
                    item["change_pct"] = q["change_pct"]
                    item["live_yield_pct"] = q["live_yield_pct"]
                    item["margin_of_safety_pct"] = q["margin_of_safety_pct"]
                    item["signal"] = q["signal"]
                    item["rating_label"] = q["rating_label"]
                    item["quote_time"] = q["quote_time"]
                    fav_changed = True
            if fav_changed:
                memory_cache.set(FAVORITES_CACHE_KEY, favs, ttl_seconds=TOP5_TTL_SECONDS, persist_disk=False, updated_at=fav_ts)

    # ------------------------------------------------------------------
    # SQLite 讀寫（stock_daily_top5 + stock_screening_runs）
    # ------------------------------------------------------------------
    def _save_screening_result_to_db(self, result: Dict[str, Any], trigger_reason: str, started_at: str) -> Dict[str, Any]:
        now_iso = get_taipei_now().isoformat()
        trade_date = result["trade_date"]
        top5_pairs = result["top5_pairs"]

        summary_items = [pair[0] for pair in top5_pairs]

        with get_db() as conn:
            conn.execute("DELETE FROM stock_daily_top5 WHERE trade_date = ?", (trade_date,))
            for summary, details in top5_pairs:
                val = details["valuation_comparison"]
                conn.execute(
                    """
                    INSERT OR REPLACE INTO stock_daily_top5
                    (trade_date, rank, code, name, market, sector, close_price, prev_close,
                     avg_vol_5d_lots, est_dividend, est_yield_pct, payout_ratio_pct,
                     fair_price_pe, fair_price_ddm, fair_price_conservative,
                     margin_of_safety_pct, total_score, rating_label,
                     summary_json, details_json, created_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        trade_date,
                        summary["rank"],
                        summary["code"],
                        summary["name"],
                        summary.get("market", "TWSE"),
                        summary["sector"],
                        summary["price"],
                        summary["prev_close"],
                        summary["avg_vol_5d_lots"],
                        summary["est_dividend"],
                        summary["live_yield_pct"],
                        summary["payout_ratio_pct"],
                        val["fair_price_pe"],
                        val["fair_price_ddm"],
                        val["fair_price_conservative"],
                        summary["margin_of_safety_pct"],
                        summary["total_score"],
                        summary["rating_label"],
                        json.dumps(summary, ensure_ascii=False),
                        json.dumps(details, ensure_ascii=False),
                        now_iso,
                    ),
                )

            stats = result.get("stats", {})
            conn.execute(
                """
                INSERT INTO stock_screening_runs
                (trade_date, trigger_reason, status, stage1_total, stage1_candidates,
                 hard_gate_passed, source_summary, error_message, started_at, finished_at)
                VALUES (?, ?, 'success', ?, ?, ?, ?, '', ?, ?)
                """,
                (
                    trade_date,
                    trigger_reason,
                    int(stats.get("stage1_total", 0)),
                    int(stats.get("stage1_candidates", 0)),
                    int(stats.get("hard_gate_passed", 0)),
                    result["source"],
                    started_at,
                    now_iso,
                ),
            )

        top5_payload = {
            "trade_date": trade_date,
            "updated_at": result["updated_at"],
            "updated_at_display": result["updated_at_display"],
            "fiscal_quarter": result["fiscal_quarter"],
            "is_live_data": result["is_live_data"],
            "source": result["source"],
            "stats": result["stats"],
            "items": summary_items,
        }

        # 同步寫入 RAM Cache 與磁碟 JSON 備援
        memory_cache.set(TOP5_CACHE_KEY, top5_payload, ttl_seconds=TOP5_TTL_SECONDS, persist_disk=True)
        for summary, details in top5_pairs:
            memory_cache.set(
                f"{DETAILS_CACHE_PREFIX}{summary['code']}",
                details,
                ttl_seconds=DETAILS_TTL_SECONDS,
                persist_disk=False,
            )
        self.quote_broker.sync_from_top5(summary_items)
        return top5_payload

    def _load_latest_top5_from_sqlite(self) -> Optional[Dict[str, Any]]:
        """冷啟動時直接從 SQLite stock_daily_top5 讀取最近一個交易日的 Top 5 摘要與明細。"""
        with get_db() as conn:
            latest_row = conn.execute(
                "SELECT trade_date FROM stock_daily_top5 ORDER BY trade_date DESC LIMIT 1"
            ).fetchone()
            if not latest_row:
                return None
            trade_date = latest_row["trade_date"]
            rows = conn.execute(
                "SELECT summary_json, details_json, created_at FROM stock_daily_top5 WHERE trade_date = ? ORDER BY rank ASC",
                (trade_date,),
            ).fetchall()
            if not rows:
                return None

            run_row = conn.execute(
                "SELECT * FROM stock_screening_runs WHERE trade_date = ? AND status = 'success' ORDER BY id DESC LIMIT 1",
                (trade_date,),
            ).fetchone()

        summary_items = []
        for r in rows:
            s = json.loads(r["summary_json"])
            d = json.loads(r["details_json"])
            summary_items.append(s)
            memory_cache.set(f"{DETAILS_CACHE_PREFIX}{s['code']}", d, ttl_seconds=DETAILS_TTL_SECONDS, persist_disk=False)

        # 若為舊版僅存 5 檔的快取，忽略舊快取以自動升級為 10 檔並完成最新 MIS 即時價校準
        if len(summary_items) < TOP_N_STOCKS:
            return None

        source_str = run_row["source_summary"] if run_row else "SQLite 持久化歷史選股快取"
        if "MIS 即時校準" not in source_str:
            return None
        updated_iso = rows[0]["created_at"]
        try:
            updated_disp = datetime.fromisoformat(updated_iso).strftime("%Y-%m-%d %H:%M")
        except Exception:
            updated_disp = updated_iso[:16]

        payload = {
            "trade_date": trade_date,
            "updated_at": updated_iso,
            "updated_at_display": updated_disp,
            "is_live_data": "離線" not in source_str,
            "source": source_str,
            "stats": {
                "stage1_total": run_row["stage1_total"] if run_row else len(summary_items),
                "stage1_candidates": run_row["stage1_candidates"] if run_row else len(summary_items),
                "hard_gate_passed": run_row["hard_gate_passed"] if run_row else len(summary_items),
            },
            "items": summary_items,
        }
        memory_cache.set(TOP5_CACHE_KEY, payload, ttl_seconds=TOP5_TTL_SECONDS, persist_disk=False)
        self.quote_broker.sync_from_top5(summary_items)
        return payload

    # ------------------------------------------------------------------
    # 對外讀取 API（永遠從 RAM / SQLite 毫秒級回傳，絕不阻塞外部網路）
    # ------------------------------------------------------------------
    def get_top5_summary(self) -> Tuple[Dict[str, Any], str]:
        today_str = get_taipei_now().strftime("%Y-%m-%d")

        # 1. RAM 記憶體快取優先（當日已算好就直接回傳，不重複觸發重算；僅跨日尚未更新時背景補算一次）
        cached, is_fresh, _ = memory_cache.get(TOP5_CACHE_KEY)
        if cached is not None:
            is_today = cached.get("trade_date") == today_str
            if not is_today:
                self._trigger_auto_recompute_with_cooldown(reason="daily_date_rollover")
            payload = dict(cached)
            payload["cache_layer"] = "ram"
            payload["is_updating"] = memory_cache.is_job_running(RECOMPUTE_JOB_KEY)
            payload["favorite_codes"] = [f["code"] for f in self._get_favorites_ram_or_db()]
            payload["sse_status"] = self.quote_broker.status()
            return payload, ("HIT-RAM" if (is_fresh and is_today) else "STALE-RAM")

        # 2. 冷啟動 SQLite 磁碟備援
        db_val = self._load_latest_top5_from_sqlite()
        if db_val is not None:
            if db_val.get("trade_date") != today_str:
                self._trigger_auto_recompute_with_cooldown(reason="cold_start_sqlite_rollover")
            payload = dict(db_val)
            payload["cache_layer"] = "disk_sqlite"
            payload["is_updating"] = memory_cache.is_job_running(RECOMPUTE_JOB_KEY)
            payload["favorite_codes"] = [f["code"] for f in self._get_favorites_ram_or_db()]
            payload["sse_status"] = self.quote_broker.status()
            return payload, "DISK-BACKUP"

        # 3. 磁碟 JSON 備援
        disk_val, disk_fresh, _ = memory_cache.load_disk(TOP5_CACHE_KEY, ttl_seconds=TOP5_TTL_SECONDS)
        if disk_val is not None:
            self.quote_broker.sync_from_top5(disk_val.get("items", []))
            if disk_val.get("trade_date") != today_str:
                self._trigger_auto_recompute_with_cooldown(reason="cold_start_json_rollover")
            payload = dict(disk_val)
            payload["cache_layer"] = "disk_json"
            payload["is_updating"] = memory_cache.is_job_running(RECOMPUTE_JOB_KEY)
            payload["favorite_codes"] = [f["code"] for f in self._get_favorites_ram_or_db()]
            payload["sse_status"] = self.quote_broker.status()
            return payload, "DISK-BACKUP"

        # 4. 全新環境首次啟動（立即以內建 5 年基準池通過相同硬性門檻與 100 分模型產出，背景同時抓證交所與 FinMind）
        started_at = get_taipei_now().isoformat()
        bootstrap_res = run_daily_screening_pipeline(allow_live_network=False)
        top5_payload = self._save_screening_result_to_db(bootstrap_res, "first_boot_baseline", started_at)
        self._trigger_auto_recompute_with_cooldown(reason="first_boot_live_fetch")

        payload = dict(top5_payload)
        payload["cache_layer"] = "bootstrap_ram"
        payload["is_updating"] = True
        payload["favorite_codes"] = [f["code"] for f in self._get_favorites_ram_or_db()]
        payload["sse_status"] = self.quote_broker.status()
        return payload, "BOOTSTRAP"

    def trigger_recompute_async(self, reason: str = "manual") -> bool:
        """非阻塞背景觸發完整三階段選股；已有任務執行中則忽略重複觸發。"""
        return memory_cache.trigger_background(
            RECOMPUTE_JOB_KEY,
            lambda: self._run_recompute_sync(reason=reason),
        )

    def _run_recompute_sync(self, reason: str = "manual") -> Dict[str, Any]:
        started_at = get_taipei_now().isoformat()
        result = run_daily_screening_pipeline(allow_live_network=True)
        top5_payload = self._save_screening_result_to_db(result, reason, started_at)
        self.quote_broker.broadcast(
            "top5_updated",
            {
                "updated_at": top5_payload["updated_at"],
                "updated_at_display": top5_payload["updated_at_display"],
                "source": top5_payload["source"],
                "reason": reason,
            },
        )
        return top5_payload

    # ------------------------------------------------------------------
    # 個股詳情懶載入（GET /api/stock/{code}/details）
    # ------------------------------------------------------------------
    def _fetch_mops_news_for_code(self, code: str) -> List[Dict[str, Any]]:
        mops_key = "twse_mops_all_news_v2"
        all_news, is_fresh, _ = memory_cache.get(mops_key)
        if all_news is None or not is_fresh:
            fetched = http_get_json(TWSE_MOPS_NEWS_URL, timeout=5.0)
            if isinstance(fetched, list) and fetched:
                all_news = fetched
                memory_cache.set(mops_key, all_news, ttl_seconds=1800, persist_disk=False)
            elif all_news is None:
                all_news = []

        matched = []
        for row in all_news:
            if str(row.get("公司代號") or "").strip() == code:
                matched.append({
                    "date": str(row.get("發言日期") or ""),
                    "time": str(row.get("發言時間") or ""),
                    "title": str(row.get("主旨 ") or row.get("主旨") or "重大訊息公告").strip(),
                    "content": str(row.get("說明") or "").strip() or "請參閱公開資訊觀測站完整公告。",
                })
                if len(matched) >= 4:
                    break
        return matched

    def get_stock_details(self, code: str) -> Optional[Dict[str, Any]]:
        clean_code = str(code or "").strip()
        if not clean_code or not clean_code.isalnum():
            return None

        # 確保 Top 5 已載入
        self.get_top5_summary()

        cache_key = f"{DETAILS_CACHE_PREFIX}{clean_code}"
        detail, _, _ = memory_cache.get(cache_key)
        cache_layer = "ram"

        if detail is None:
            with get_db() as conn:
                row = conn.execute(
                    "SELECT details_json FROM stock_daily_top5 WHERE code = ? ORDER BY trade_date DESC LIMIT 1",
                    (clean_code,),
                ).fetchone()
                if row:
                    detail = json.loads(row["details_json"])
                    memory_cache.set(cache_key, detail, ttl_seconds=DETAILS_TTL_SECONDS, persist_disk=False)
                    cache_layer = "disk_sqlite"
                else:
                    fav_row = conn.execute(
                        "SELECT details_json FROM stock_favorites WHERE code = ?",
                        (clean_code,),
                    ).fetchone()
                    if fav_row and fav_row["details_json"] not in ("", "{}"):
                        detail = json.loads(fav_row["details_json"])
                        memory_cache.set(cache_key, detail, ttl_seconds=DETAILS_TTL_SECONDS, persist_disk=False)
                        cache_layer = "favorites_sqlite"

        # 若仍無快取（例如使用者自行搜尋非 Top 5 個股），即時執行單檔體檢並快取
        if detail is None:
            analyzed = analyze_single_stock(clean_code, allow_live_network=True)
            if not analyzed:
                return None
            detail = analyzed["details"]
            memory_cache.set(cache_key, detail, ttl_seconds=DETAILS_TTL_SECONDS, persist_disk=False)
            cache_layer = "analyzed_live"

        # 同步最新盤中即時價至估值比較區塊
        top5_items = self._get_current_top5_items_fast()
        live_item = next((x for x in top5_items if x["code"] == clean_code), None)
        out = dict(detail)
        if live_item and "valuation_comparison" in out:
            vc = dict(out["valuation_comparison"])
            vc["current_price"] = live_item["price"]
            vc["margin_of_safety_pct"] = live_item["margin_of_safety_pct"]
            out["valuation_comparison"] = vc

        # 補上最新重大訊息（RAM 30 分鐘快取）
        if "material_news" not in out:
            out["material_news"] = self._fetch_mops_news_for_code(clean_code)
            memory_cache.set(cache_key, out, ttl_seconds=DETAILS_TTL_SECONDS, persist_disk=False)

        out["cache_layer"] = cache_layer
        return out

    # ------------------------------------------------------------------
    # 自訂搜尋代碼/名稱、單檔即時體檢與「我的最愛」自選股清單 CRUD
    # ------------------------------------------------------------------
    def _get_favorites_ram_or_db(self) -> List[Dict[str, Any]]:
        cached, _, _ = memory_cache.get(FAVORITES_CACHE_KEY)
        if isinstance(cached, list):
            return cached

        items: List[Dict[str, Any]] = []
        with get_db() as conn:
            rows = conn.execute(
                "SELECT code, name, sector, note, summary_json, details_json, added_at FROM stock_favorites ORDER BY added_at DESC"
            ).fetchall()
            for r in rows:
                try:
                    summary = json.loads(r["summary_json"]) if r["summary_json"] else {}
                except Exception:
                    summary = {}
                if not summary or not summary.get("code"):
                    summary = {
                        "code": r["code"],
                        "name": r["name"],
                        "sector": r["sector"],
                        "price": 0.0,
                        "prev_close": 0.0,
                        "change": 0.0,
                        "change_pct": 0.0,
                        "est_dividend": 0.0,
                        "live_yield_pct": 0.0,
                        "fair_price_conservative": 0.0,
                        "margin_of_safety_pct": 0.0,
                        "payout_ratio_pct": 0.0,
                        "avg_vol_5d_lots": 0.0,
                        "pe_ratio": 0.0,
                        "pb_ratio": 0.0,
                        "total_score": 0.0,
                        "signal": "watch",
                        "rating_label": "自選觀察",
                        "highlights": [],
                    }
                summary["note"] = r["note"] or ""
                summary["added_at"] = r["added_at"]
                summary["is_favorite"] = True
                items.append(summary)

        memory_cache.set(FAVORITES_CACHE_KEY, items, ttl_seconds=TOP5_TTL_SECONDS, persist_disk=False)
        if items:
            self.quote_broker.sync_from_top5(items)
        return items

    def list_favorites(self) -> Dict[str, Any]:
        favs = self._get_favorites_ram_or_db()
        return {
            "ok": True,
            "total": len(favs),
            "favorite_codes": [f["code"] for f in favs],
            "items": favs,
        }

    def search_stocks(self, query: str, limit: int = 12) -> Dict[str, Any]:
        matches = search_market_directory(query, limit=limit)
        fav_codes = {f["code"] for f in self._get_favorites_ram_or_db()}
        top5_map = {it["code"]: it for it in self._get_current_top5_items_fast()}
        results = []
        for m in matches:
            code = m["code"]
            live = top5_map.get(code)
            results.append({
                "code": code,
                "name": m["name"],
                "sector": m.get("sector", "台灣上市股"),
                "price": live["price"] if live else m["close"],
                "change": live["change"] if live else m["change"],
                "change_pct": live["change_pct"] if live else m["change_pct"],
                "pe_ratio": m.get("pe_now", 0.0),
                "pb_ratio": m.get("pb_now", 0.0),
                "twse_yield": m.get("twse_yield", 0.0),
                "day_vol_lots": m.get("day_vol_lots", 0.0),
                "is_favorite": code in fav_codes,
                "in_top5": code in top5_map and bool(top5_map[code].get("rank")),
            })
        return {
            "ok": True,
            "query": query,
            "total": len(results),
            "results": results,
        }

    def analyze_stock(self, code: str) -> Optional[Dict[str, Any]]:
        clean_code = str(code or "").strip().upper()
        if not clean_code or not clean_code.isalnum():
            return None

        fav_codes = {f["code"] for f in self._get_favorites_ram_or_db()}
        # 1. 若已在今日 Top 5，直接複用精準評分與明細（零重複計算）
        top5_val, _ = self.get_top5_summary()
        top5_match = next((x for x in top5_val.get("items", []) if x["code"] == clean_code), None)
        if top5_match:
            details = self.get_stock_details(clean_code)
            summary = dict(top5_match)
            summary["is_favorite"] = clean_code in fav_codes
            summary["hard_gates_passed"] = True
            summary["hard_gates_failed"] = []
            return {
                "ok": True,
                "summary": summary,
                "details": details,
                "has_full_5y_data": True,
                "hard_gates_passed": True,
                "hard_gates_failed": [],
                "is_favorite": clean_code in fav_codes,
            }

        # 2. 否則執行任意上市個股即時體檢
        analyzed = analyze_single_stock(clean_code, allow_live_network=True)
        if not analyzed:
            return None

        summary = dict(analyzed["summary"])
        details = dict(analyzed["details"])
        summary["is_favorite"] = clean_code in fav_codes

        # 快取明細於 RAM，展開或收藏後瞬間回應
        memory_cache.set(
            f"{DETAILS_CACHE_PREFIX}{clean_code}",
            details,
            ttl_seconds=DETAILS_TTL_SECONDS,
            persist_disk=False,
        )
        return {
            "ok": True,
            "summary": summary,
            "details": details,
            "has_full_5y_data": analyzed["has_full_5y_data"],
            "hard_gates_passed": analyzed["hard_gates_passed"],
            "hard_gates_failed": analyzed["hard_gates_failed"],
            "is_favorite": clean_code in fav_codes,
        }

    def toggle_favorite(self, code: str, note: str = "") -> Dict[str, Any]:
        clean_code = str(code or "").strip().upper()
        if not clean_code or not clean_code.isalnum():
            return {"ok": False, "error": "無效的股票代號"}

        removed_name = None
        with get_db() as conn:
            existing = conn.execute(
                "SELECT code, name FROM stock_favorites WHERE code = ?",
                (clean_code,),
            ).fetchone()
            if existing:
                conn.execute("DELETE FROM stock_favorites WHERE code = ?", (clean_code,))
                removed_name = existing["name"]

        if removed_name is not None:
            memory_cache.delete(FAVORITES_CACHE_KEY)
            favs = self._get_favorites_ram_or_db()
            return {
                "ok": True,
                "favorited": False,
                "code": clean_code,
                "name": removed_name,
                "favorites": favs,
                "favorite_codes": [f["code"] for f in favs],
            }

        # 尚未收藏：取得該股最新體檢摘要與明細後寫入 SQLite 永久保存
        analyzed = self.analyze_stock(clean_code)
        if not analyzed:
            return {"ok": False, "error": f"查無此上市股票代號：{clean_code}"}

        summary = dict(analyzed["summary"])
        details = dict(analyzed["details"])
        now_iso = get_taipei_now().isoformat()
        summary["added_at"] = now_iso
        summary["note"] = str(note or "").strip()
        summary["is_favorite"] = True

        with get_db() as conn:
            conn.execute(
                """
                INSERT OR REPLACE INTO stock_favorites
                (code, name, sector, note, summary_json, details_json, added_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    clean_code,
                    summary["name"],
                    summary.get("sector", ""),
                    summary["note"],
                    json.dumps(summary, ensure_ascii=False),
                    json.dumps(details, ensure_ascii=False),
                    now_iso,
                ),
            )

        memory_cache.delete(FAVORITES_CACHE_KEY)
        favs = self._get_favorites_ram_or_db()
        self.quote_broker.sync_from_top5([summary])
        return {
            "ok": True,
            "favorited": True,
            "code": clean_code,
            "name": summary["name"],
            "item": summary,
            "favorites": favs,
            "favorite_codes": [f["code"] for f in favs],
        }

    def delete_favorite(self, code: str) -> Dict[str, Any]:
        clean_code = str(code or "").strip().upper()
        if not clean_code:
            return {"ok": False, "error": "請提供股票代號"}
        with get_db() as conn:
            cur = conn.execute("DELETE FROM stock_favorites WHERE code = ?", (clean_code,))
            deleted = cur.rowcount > 0
        memory_cache.delete(FAVORITES_CACHE_KEY)
        favs = self._get_favorites_ram_or_db()
        return {
            "ok": deleted,
            "code": clean_code,
            "favorites": favs,
            "favorite_codes": [f["code"] for f in favs],
        }

    # ------------------------------------------------------------------
    # PTT 股版爬蟲：近期 5 檔網友熱選標的（全數套用現行 100 分與雙估值估算模型，極速無阻塞）
    # ------------------------------------------------------------------
    def _enrich_ptt_5y_background(self, codes: List[str]) -> None:
        """背景補齊尚未快取 5 年財報之 PTT 標的（避免阻塞首屏 API 回應）。"""
        upgraded: Dict[str, Dict[str, Any]] = {}
        for code in codes:
            try:
                analyzed = analyze_single_stock(code, allow_live_network=True)
                if analyzed and analyzed.get("summary"):
                    upgraded[code] = analyzed
                    memory_cache.set(
                        f"{DETAILS_CACHE_PREFIX}{code}",
                        analyzed["details"],
                        ttl_seconds=DETAILS_TTL_SECONDS,
                        persist_disk=False,
                    )
            except Exception:
                continue

        if not upgraded:
            return

        cached, _, ts = memory_cache.get(PTT_TOP5_CACHE_KEY)
        if not cached or not isinstance(cached.get("items"), list):
            return

        fav_codes = {f["code"] for f in self._get_favorites_ram_or_db()}
        new_items = []
        for item in cached["items"]:
            code = item.get("code")
            if code in upgraded:
                ana = upgraded[code]
                merged = dict(ana["summary"])
                merged["ptt_rank"] = item.get("ptt_rank")
                merged["ptt_meta"] = item.get("ptt_meta")
                merged["is_favorite"] = code in fav_codes
                merged["hard_gates_passed"] = bool(ana.get("hard_gates_passed"))
                merged["hard_gates_failed"] = list(ana.get("hard_gates_failed") or [])
                merged["has_full_5y_data"] = bool(ana.get("has_full_5y_data"))
                new_items.append(merged)
            else:
                new_items.append(item)

        updated_payload = dict(cached)
        updated_payload["items"] = new_items
        memory_cache.set(
            PTT_TOP5_CACHE_KEY,
            updated_payload,
            ttl_seconds=PTT_TOP5_TTL_SECONDS,
            persist_disk=True,
            updated_at=ts,
        )
        self.quote_broker.sync_from_top5(new_items)

    def _build_ptt_top5_payload(self, force_crawl: bool = True) -> Dict[str, Any]:
        with self._ptt_build_lock:
            if not force_crawl:
                existing, is_fresh, _ = memory_cache.get(PTT_TOP5_CACHE_KEY)
                if existing is not None and is_fresh:
                    return existing

            crawl_res = crawl_ptt_stock_top5(max_pages=5, top_n=PTT_TOP_N)
            picks = crawl_res.get("picks") or []
            fav_codes = {f["code"] for f in self._get_favorites_ram_or_db()}
            top5_val, _ = self.get_top5_summary()
            top5_by_code = {x["code"]: x for x in (top5_val.get("items") or []) if x.get("code")}

            pick_codes = [p["code"] for p in picks if p.get("code")]
            # 單次批次向證交所 MIS 抓取全部 5 檔最新成交／收盤價（僅 1 次 HTTP 請求，< 0.5 秒）
            mis_map = fetch_twse_mis_quotes_batch(pick_codes, timeout=3.0) if pick_codes else {}

            evaluated_items: List[Dict[str, Any]] = []
            codes_needing_bg_5y: List[str] = []

            for pick in picks:
                code = pick["code"]
                top_match = top5_by_code.get(code)
                if top_match:
                    summary = dict(top_match)
                    has_5y = True
                    gates_passed = True
                    gates_failed: List[str] = []
                else:
                    # 先以本地目錄 + SQLite 5 年財報季快取 / 基準池毫秒級完成估值，不在此處同步等待 FinMind 6 次連線！
                    analyzed = analyze_single_stock(code, allow_live_network=False)
                    if not analyzed or not analyzed.get("summary"):
                        continue
                    summary = dict(analyzed["summary"])
                    details = dict(analyzed["details"])
                    has_5y = bool(analyzed.get("has_full_5y_data"))
                    gates_passed = bool(analyzed.get("hard_gates_passed"))
                    gates_failed = list(analyzed.get("hard_gates_failed") or [])
                    memory_cache.set(
                        f"{DETAILS_CACHE_PREFIX}{code}",
                        details,
                        ttl_seconds=DETAILS_TTL_SECONDS,
                        persist_disk=False,
                    )
                    if not has_5y and not code.startswith("00"):
                        codes_needing_bg_5y.append(code)

                # 套用剛剛批次取得的證交所 MIS 即時價／當日收盤價重算即時殖利率與安全邊際
                mis_q = mis_map.get(code)
                if mis_q and safe_float(mis_q.get("price"), 0.0) > 0:
                    live_m = recompute_live_metrics_for_price(
                        price=mis_q["price"],
                        prev_close=mis_q["prev_close"] or summary["prev_close"],
                        est_dividend=summary["est_dividend"],
                        fair_price_conservative=summary["fair_price_conservative"],
                        total_score=summary["total_score"],
                    )
                    summary.update(live_m)
                    summary["quote_time"] = mis_q["quote_time"]

                summary["ptt_rank"] = pick["ptt_rank"]
                summary["is_favorite"] = code in fav_codes
                summary["hard_gates_passed"] = gates_passed
                summary["hard_gates_failed"] = gates_failed
                summary["has_full_5y_data"] = has_5y
                summary["ptt_meta"] = {
                    "ptt_rank": pick["ptt_rank"],
                    "mention_count": pick["mention_count"],
                    "target_post_count": pick["target_post_count"],
                    "push_score": pick["push_score"],
                    "heat_score": pick["heat_score"],
                    "sentiment": pick["sentiment"],
                    "sentiment_key": pick["sentiment_key"],
                    "posts": pick.get("posts") or [],
                }
                evaluated_items.append(summary)

            evaluated_items.sort(key=lambda x: int(x.get("ptt_rank") or 99))
            for idx, item in enumerate(evaluated_items, start=1):
                item["ptt_rank"] = idx
                if isinstance(item.get("ptt_meta"), dict):
                    item["ptt_meta"]["ptt_rank"] = idx

            payload = {
                "ok": True,
                "is_live_ptt": bool(crawl_res.get("is_live_ptt")),
                "source": crawl_res.get("source") or "PTT 股版即時爬蟲",
                "updated_at": crawl_res.get("updated_at") or get_taipei_now().isoformat(),
                "updated_at_display": crawl_res.get("updated_at_display") or get_taipei_now().strftime("%Y-%m-%d %H:%M"),
                "scanned_pages": int(crawl_res.get("scanned_pages") or 0),
                "scanned_posts": int(crawl_res.get("scanned_posts") or 0),
                "target_posts_found": int(crawl_res.get("target_posts_found") or 0),
                "estimation_note": "全數套用現行 5 項硬性門檻、100 分 5 維度評分與 PE/DDM 保守雙估值模型",
                "items": evaluated_items,
            }

            memory_cache.set(PTT_TOP5_CACHE_KEY, payload, ttl_seconds=PTT_TOP5_TTL_SECONDS, persist_disk=True)
            if evaluated_items:
                self.quote_broker.sync_from_top5(evaluated_items)

            if codes_needing_bg_5y:
                memory_cache.trigger_background(
                    "stocks_ptt_finmind_bg_enrich",
                    lambda: self._enrich_ptt_5y_background(codes_needing_bg_5y),
                )

            return payload

    def trigger_ptt_refresh_async(self) -> bool:
        return memory_cache.trigger_background(
            PTT_REFRESH_JOB_KEY,
            lambda: self._build_ptt_top5_payload(force_crawl=True),
        )

    def get_ptt_top5(self, force_refresh: bool = False) -> Tuple[Dict[str, Any], str]:
        fav_codes = {f["code"] for f in self._get_favorites_ram_or_db()}

        if not force_refresh:
            cached, is_fresh, _ = memory_cache.get(PTT_TOP5_CACHE_KEY)
            if cached is not None:
                if not is_fresh:
                    self.trigger_ptt_refresh_async()
                out = dict(cached)
                for it in out.get("items") or []:
                    it["is_favorite"] = it.get("code") in fav_codes
                out["is_updating"] = memory_cache.is_job_running(PTT_REFRESH_JOB_KEY)
                out["cache_layer"] = "ram"
                return out, ("HIT-RAM" if is_fresh else "STALE-RAM")

            disk_val, disk_fresh, _ = memory_cache.load_disk(
                PTT_TOP5_CACHE_KEY, ttl_seconds=PTT_TOP5_TTL_SECONDS
            )
            if disk_val is not None:
                if not disk_fresh:
                    self.trigger_ptt_refresh_async()
                self.quote_broker.sync_from_top5(disk_val.get("items") or [])
                out = dict(disk_val)
                for it in out.get("items") or []:
                    it["is_favorite"] = it.get("code") in fav_codes
                out["is_updating"] = memory_cache.is_job_running(PTT_REFRESH_JOB_KEY)
                out["cache_layer"] = "disk_json"
                return out, "DISK-BACKUP"

        fresh = self._build_ptt_top5_payload(force_crawl=force_refresh)
        out = dict(fresh)
        for it in out.get("items") or []:
            it["is_favorite"] = it.get("code") in fav_codes
        out["is_updating"] = False
        out["cache_layer"] = "live_crawl"
        return out, "LIVE-CRAWL"

    # ------------------------------------------------------------------
    # 啟動預熱 & 背景持續更新（開盤自動背景抓價 + 每日 00:00 與 14:00 靜默排程）
    # ------------------------------------------------------------------
    def _sync_mis_quotes_background(self, force: bool = False) -> None:
        memory_cache.trigger_background(
            "stocks_mis_quote_sync",
            lambda: self._run_mis_quote_sync_and_broadcast(force=force),
        )

    def _run_mis_quote_sync_and_broadcast(self, force: bool = False) -> None:
        updated = self.quote_broker._fetch_twse_mis_for_top5(force=force)
        if updated and self.quote_broker.active_sse_clients > 0:
            payload = self.quote_broker.build_quotes_event_payload(
                source="twse_mis_live" if is_twse_market_open() else "twse_mis_close_sync"
            )
            self.quote_broker.broadcast("quotes", payload)

    def on_startup(self) -> None:
        today_str = get_taipei_now().strftime("%Y-%m-%d")
        loaded = self._load_latest_top5_from_sqlite()
        if loaded is not None:
            if loaded.get("trade_date") != today_str:
                self._trigger_auto_recompute_with_cooldown(reason="startup_warmup_refresh")
            else:
                # 即使今日已算好，啟動後仍立刻在背景向證交所 MIS 校準一次最新成交／收盤價
                self._sync_mis_quotes_background(force=True)
        else:
            started_at = get_taipei_now().isoformat()
            bootstrap_res = run_daily_screening_pipeline(allow_live_network=False)
            self._save_screening_result_to_db(bootstrap_res, "startup_baseline", started_at)
            self._trigger_auto_recompute_with_cooldown(reason="startup_warmup_live")

        # 若啟動時正值盤中，立即啟用背景抓價器（不需等待瀏覽器連線）
        self.quote_broker.ensure_poller_if_needed()

        # 背景預熱 PTT 股版近期 5 檔網友熱選標的（不阻塞啟動）
        self.trigger_ptt_refresh_async()

    def on_cron_tick(self, now_dt: datetime) -> None:
        now_tp = get_taipei_now()
        # 1. 開市時段（週一~五 09:00–13:35）無論是否開啟網頁，自動維持後端背景持續抓取即時股價
        self.quote_broker.ensure_poller_if_needed()

        # 2. 週一~五收盤後 13:35 立即向證交所 MIS 鎖定當日最終收盤價
        if now_tp.weekday() < 5 and now_tp.hour == 13 and now_tp.minute == 35:
            self._sync_mis_quotes_background(force=True)

        # 3. 每日台灣時間 00:00 與 14:00 準時於後端背景靜默重算 Top 10 並同步實際最新價格（免開網頁）
        if now_tp.hour in DAILY_SCHEDULE_HOURS and now_tp.minute == 0:
            today_str = now_tp.strftime("%Y-%m-%d")
            slot_str = f"{now_tp.hour:02d}:00"
            job_key = f"stocks_daily_{now_tp.hour:02d}00"
            with get_db() as conn:
                row = conn.execute(
                    "SELECT last_run_date FROM cron_logs WHERE job_key = ?",
                    (job_key,),
                ).fetchone()
                if row and row["last_run_date"] == today_str:
                    return
                conn.execute(
                    "INSERT OR REPLACE INTO cron_logs (job_key, last_run_date, last_run_slot, updated_at) VALUES (?, ?, ?, ?)",
                    (job_key, today_str, slot_str, now_tp.isoformat()),
                )
            self.trigger_recompute_async(reason=f"daily_{now_tp.hour:02d}00_scheduled")


stocks_module = StocksDividendModule()
