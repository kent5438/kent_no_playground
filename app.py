#!/usr/bin/env python3
"""
個人每日生活與飲食儀表板 (Personal Daily Life & Meal Dashboard)
主程式與 RESTful API / 靜態檔案伺服器 (Zero-Dependency Python 3 標準庫即可直接啟動)
"""
import gzip
import json
import mimetypes
import os
import queue
import sys
import time
import urllib.parse
import urllib.request
import urllib.error
from datetime import datetime
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent
FRONTEND_DIR = BASE_DIR / "frontend"

from backend.core.cache import get_taipei_now, memory_cache
from backend.core.config import Config, get_lan_ips
from backend.core.database import init_db, get_settings, update_settings, cleanup_previous_days
from backend.core.llm import normalize_thinking_level
from backend.core.module_registry import registry
from backend.core.scheduler import scheduler
from backend.modules.weather.service import weather_module
from backend.modules.dining.service import dining_module
from backend.modules.recipes.service import recipes_module
from backend.modules.shopping.service import shopping_module
from backend.modules.stocks.service import stocks_module
from backend.modules.news.service import news_module

# 註冊核心與擴充模組（含每日價值股息 Top 10、總覽即時新聞快報）
registry.register(weather_module)
registry.register(dining_module)
registry.register(recipes_module)
registry.register(shopping_module)
registry.register(stocks_module)
registry.register(news_module)

GZIP_MIN_SIZE = 1000
COMPRESSIBLE_MIME_PREFIXES = ("text/", "application/javascript", "application/json", "image/svg+xml")


class DashboardHTTPServer(ThreadingHTTPServer):
    """多執行緒 HTTP 伺服器（原生支援並發請求與盤中 SSE 長連線）。"""
    daemon_threads = True
    allow_reuse_address = True


class DashboardRequestHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, format, *args):
        # 簡潔的伺服器日誌輸出（台灣時間）
        sys.stdout.write(f"[{get_taipei_now().strftime('%H:%M:%S')}] {args[0]}\n")

    def _accepts_gzip(self) -> bool:
        enc = self.headers.get("Accept-Encoding", "")
        return "gzip" in enc.lower()

    def _send_bytes(
        self,
        body: bytes,
        content_type: str,
        status: int = 200,
        extra_headers: dict = None,
        allow_gzip: bool = True,
    ):
        is_compressible = any(content_type.startswith(p) for p in COMPRESSIBLE_MIME_PREFIXES)
        use_gzip = allow_gzip and is_compressible and len(body) >= GZIP_MIN_SIZE and self._accepts_gzip()
        payload = gzip.compress(body, compresslevel=6) if use_gzip else body

        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(payload)))
        if use_gzip:
            self.send_header("Content-Encoding", "gzip")
            self.send_header("Vary", "Accept-Encoding")
        if extra_headers:
            for k, v in extra_headers.items():
                self.send_header(k, str(v))
        self.end_headers()
        self.wfile.write(payload)

    def _send_json(self, data: dict, status: int = 200, extra_headers: dict = None):
        body = json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        headers = {
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
            "Access-Control-Allow-Headers": "Content-Type",
            "Cache-Control": "no-cache",
        }
        if extra_headers:
            headers.update(extra_headers)
        self._send_bytes(body, "application/json; charset=utf-8", status=status, extra_headers=headers)

    def _read_json_body(self) -> dict:
        length = int(self.headers.get("Content-Length", "0"))
        if length <= 0:
            return {}
        raw = self.rfile.read(length).decode("utf-8")
        try:
            return json.loads(raw)
        except Exception:
            return {}

    def do_OPTIONS(self):
        self._send_json({"ok": True})

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        query = urllib.parse.parse_qs(parsed.query)

        # 1. 系統與插件架構資訊 API
        if path == "/api/system/status":
            lan_ips = get_lan_ips()
            port = Config.PORT
            self._send_json({
                "status": "ok",
                "server_time": get_taipei_now().isoformat(),
                "scheduler_last_tick": scheduler.last_tick,
                "performance": {
                    "server_mode": "ThreadingHTTPServer",
                    "gzip_enabled": True,
                    "gzip_min_size": GZIP_MIN_SIZE,
                    "cache": memory_cache.stats(),
                    "sse": stocks_module.quote_broker.status(),
                },
                "network": {
                    "host": Config.HOST,
                    "port": port,
                    "bind_url": f"http://{Config.HOST}:{port}",
                    "lan_ips": lan_ips,
                    "lan_urls": [f"http://{ip}:{port}" for ip in lan_ips],
                },
                "api_keys_configured": {
                    "cwa": Config.has_valid_key(Config.CWA_API_KEY),
                    "moenv": Config.has_valid_key(Config.MOENV_API_KEY),
                    "google_maps": Config.has_valid_key(Config.GOOGLE_MAPS_API_KEY),
                    "llm": Config.has_valid_key(Config.LLM_API_KEY),
                },
                "llm_config": {
                    "provider": Config.LLM_PROVIDER,
                    "model": Config.LLM_MODEL,
                    "thinking_level": normalize_thinking_level(Config.LLM_THINKING_LEVEL),
                },
                "registered_modules": registry.list_metadata(),
                "settings": get_settings(),
            })
            return

        # 1.5 每日價值股息 Top 5（RAM 快取極速回應，目標 < 20ms，不含大型歷史/重訊陣列）
        if path == "/api/top5":
            t0 = time.perf_counter()
            data, cache_status = stocks_module.get_top5_summary()
            elapsed_ms = round((time.perf_counter() - t0) * 1000, 2)
            self._send_json(
                data,
                extra_headers={
                    "X-Cache": cache_status,
                    "X-Response-Time-Ms": f"{elapsed_ms}",
                },
            )
            return

        # 1.6 單檔個股詳情懶載入（近 5 年歷史走勢、評分拆解與完整重大訊息）
        if path.startswith("/api/stock/") and path.endswith("/details"):
            code = path[len("/api/stock/"):-len("/details")].strip("/")
            t0 = time.perf_counter()
            details = stocks_module.get_stock_details(code)
            elapsed_ms = round((time.perf_counter() - t0) * 1000, 2)
            if not details:
                self._send_json({"ok": False, "error": f"Stock not found: {code}"}, status=404)
                return
            self._send_json(
                details,
                extra_headers={
                    "X-Cache": str(details.get("cache_layer", "unknown")).upper(),
                    "X-Response-Time-Ms": f"{elapsed_ms}",
                },
            )
            return

        # 1.7 盤中即時報價 SSE 推播端點（Server-Sent Events）
        if path == "/api/quotes/stream":
            self._serve_sse_quotes()
            return

        # 1.8 盤中即時報價 REST Proxy（15~30 秒記憶體快取，休市自動回傳最新收盤價）
        if path == "/api/quotes":
            raw_codes = query.get("codes", [""])[0]
            codes = [c.strip() for c in raw_codes.split(",") if c.strip()] if raw_codes else None
            data = stocks_module.quote_broker.get_quotes_proxy(codes=codes)
            self._send_json(data)
            return

        # 1.9 股市自訂查詢（代碼或中文名稱搜尋）
        if path == "/api/stocks/search":
            q = query.get("q", [""])[0]
            data = stocks_module.search_stocks(q, limit=12)
            self._send_json(data)
            return

        # 1.10 任意單檔個股即時體檢（含 5 項硬性門檻、100 分模型與雙估值）
        if path.startswith("/api/stock/") and path.endswith("/analyze"):
            code = path[len("/api/stock/"):-len("/analyze")].strip("/")
            analyzed = stocks_module.analyze_stock(code)
            if not analyzed:
                self._send_json({"ok": False, "error": f"查無上市股票：{code}"}, status=404)
                return
            self._send_json(analyzed)
            return

        # 1.11 股市我的最愛自選清單查詢
        if path == "/api/stocks/favorites":
            data = stocks_module.list_favorites()
            self._send_json(data)
            return

        # 1.12 PTT 股版近期 5 檔網友熱選標的（全數套用現行估值與評分模型）
        if path == "/api/stocks/ptt-top5":
            refresh = query.get("refresh", ["false"])[0].lower() == "true"
            t0 = time.perf_counter()
            data, cache_status = stocks_module.get_ptt_top5(force_refresh=refresh)
            elapsed_ms = round((time.perf_counter() - t0) * 1000, 2)
            self._send_json(
                data,
                extra_headers={
                    "X-Cache": cache_status,
                    "X-Response-Time-Ms": f"{elapsed_ms}",
                },
            )
            return

        # 2. 使用者地點與座標偏好設定 API
        if path == "/api/settings":
            self._send_json({
                "settings": get_settings(),
                "locations": weather_module.get_locations(),
            })
            return

        # 2.5 GPS 經緯度反查縣市/鄉鎮市區與精簡地址標籤
        if path == "/api/location/resolve":
            try:
                lat_val = float(query.get("lat", [""])[0])
                lng_val = float(query.get("lng", [""])[0])
            except (TypeError, ValueError):
                self._send_json({"ok": False, "error": "無效的經緯度參數 (lat, lng)"}, status=400)
                return
            resolved = weather_module.resolve_coordinates_to_location(lat_val, lng_val)
            self._send_json(resolved)
            return

        # 3. 模組 1：中央氣象署 (CWA) 天氣預報 API（支援 GPS 經緯度與開啟即時重抓空品 refresh_aqi）
        if path == "/api/modules/weather":
            county = query.get("county", [None])[0]
            town = query.get("town", [None])[0]
            label = query.get("label", [None])[0]
            refresh = query.get("refresh", ["false"])[0].lower() == "true"
            refresh_aqi = query.get("refresh_aqi", ["false"])[0].lower() == "true"
            lat_val = None
            lng_val = None
            if query.get("lat") and query.get("lng"):
                try:
                    lat_val = float(query["lat"][0])
                    lng_val = float(query["lng"][0])
                except (TypeError, ValueError):
                    lat_val = None
                    lng_val = None
            data = weather_module.get_forecast(
                county=county,
                town=town,
                force_refresh=refresh,
                force_aqi_refresh=refresh_aqi,
                lat=lat_val,
                lng=lng_val,
                location_label=label,
            )
            self._send_json(data)
            return

        # 3.1 模組 1：空氣品質監測即時重抓端點（每次開啟頁面時呼叫）
        if path == "/api/modules/weather/aqi":
            county = query.get("county", [None])[0]
            town = query.get("town", [None])[0]
            refresh = query.get("refresh", ["true"])[0].lower() != "false"
            lat_val = None
            lng_val = None
            if query.get("lat") and query.get("lng"):
                try:
                    lat_val = float(query["lat"][0])
                    lng_val = float(query["lng"][0])
                except (TypeError, ValueError):
                    lat_val = None
                    lng_val = None
            data = weather_module.get_air_quality_live(
                county=county,
                town=town,
                lat=lat_val,
                lng=lng_val,
                force_refresh=refresh,
            )
            self._send_json(data)
            return

        # 4. 模組 2：住家周邊 / 當前位置外食三選一 API
        if path == "/api/modules/dining":
            refresh_period = query.get("refresh", [None])[0]
            override_loc = None
            if query.get("lat") and query.get("lng"):
                try:
                    override_loc = {
                        "lat": float(query["lat"][0]),
                        "lng": float(query["lng"][0]),
                        "county": query.get("county", [None])[0],
                        "town": query.get("town", [None])[0],
                        "radius": int(query["radius"][0]) if query.get("radius") else None,
                        "label": query.get("label", [None])[0],
                        "is_gps": True,
                    }
                except (TypeError, ValueError):
                    override_loc = None
            data = dining_module.get_today_recommendations(
                force_refresh_period=refresh_period,
                override_location=override_loc,
            )
            self._send_json(data)
            return

        # 5. 模組 3：每兩小時自煮正餐推薦與歷史紀錄 API（套用 RAM 快取加速首頁讀取）
        if path == "/api/modules/recipes":
            refresh = query.get("refresh", ["false"])[0].lower() == "true"
            ram_key = f"recipes_dashboard_{get_taipei_now().strftime('%Y-%m-%d')}"
            if not refresh:
                cached, is_fresh, _ = memory_cache.get(ram_key)
                if cached is not None and is_fresh:
                    self._send_json(cached, extra_headers={"X-Cache": "HIT-RAM"})
                    return
            data = recipes_module.get_dashboard_data(force_generate_new=refresh)
            memory_cache.set(ram_key, data, ttl_seconds=600, persist_disk=False)
            self._send_json(data, extra_headers={"X-Cache": "MISS-SQLITE"})
            return

        # 模組 3：查詢永久保存的我的最愛食譜清單
        if path == "/api/modules/recipes/favorites":
            q = query.get("q", [""])[0]
            favorites = recipes_module.list_favorites(query=q)
            self._send_json({"ok": True, "favorites": favorites, "total": len(favorites)})
            return

        # 模組 3：查詢永久保存的三菜一湯套餐清單
        if path == "/api/modules/recipes/meal-set/favorites":
            q = query.get("q", [""])[0]
            fav_sets = recipes_module.list_favorite_meal_sets(query=q)
            self._send_json({"ok": True, "favorite_meal_sets": fav_sets, "total": len(fav_sets)})
            return

        # 模組 3：查詢影片自動產出食譜任務清單
        if path == "/api/modules/recipes/custom-recipe/video-tasks":
            try:
                limit = max(1, min(20, int(query.get("limit", ["8"])[0])))
            except Exception:
                limit = 8
            tasks = recipes_module.list_video_recipe_tasks(limit=limit)
            self._send_json({"ok": True, "tasks": tasks, "total": len(tasks)})
            return

        # 模組 3：輪詢單筆影片產出食譜 Gemini 任務狀態（完成時同步附帶最新儀表板資料）
        if path == "/api/modules/recipes/custom-recipe/video-tasks/status":
            task_id = (query.get("task_id", [""])[0] or "").strip()
            task = recipes_module.get_video_recipe_task(task_id)
            if not task:
                self._send_json({"ok": False, "error": "找不到指定的影片解析任務"}, status=404)
                return
            payload = {"ok": True, "task": task}
            if task.get("status") in ("completed", "failed"):
                payload["data"] = recipes_module.get_dashboard_data(force_generate_new=False)
            self._send_json(payload)
            return

        # 6. 模組 4：全方位智慧採買清單模組 API（無搜尋詞時套用 RAM 快取）
        if path == "/api/modules/shopping":
            q = query.get("q", [""])[0]
            if not q:
                cached, is_fresh, _ = memory_cache.get("shopping_dashboard")
                if cached is not None and is_fresh:
                    self._send_json(cached, extra_headers={"X-Cache": "HIT-RAM"})
                    return
            data = shopping_module.get_dashboard_data(history_query=q)
            if not q:
                memory_cache.set("shopping_dashboard", data, ttl_seconds=600, persist_disk=False)
            self._send_json(data, extra_headers={"X-Cache": "MISS-SQLITE"})
            return

        if path == "/api/modules/shopping/classify":
            name = query.get("name", [""])[0]
            res = shopping_module.classify_category(name, use_llm=True)
            self._send_json(res)
            return

        # 7. 模組 5：今日買菜行情與比價（農業部 API CORS 備援轉發代理）
        if path == "/api/modules/market/moa-proxy":
            allowed_keys = ("Start_time", "End_time", "MarketName", "CropCode", "CropName", "Page")
            forward_params = {}
            for key in allowed_keys:
                vals = query.get(key)
                if vals and vals[0].strip():
                    forward_params[key] = vals[0].strip()
            if "MarketName" not in forward_params and "CropCode" not in forward_params:
                self._send_json({"ok": False, "error": "MarketName or CropCode is required"}, status=400)
                return

            target_url = (
                "https://data.moa.gov.tw/api/v1/AgriProductsTransType/?"
                + urllib.parse.urlencode(forward_params)
            )
            req = urllib.request.Request(
                target_url,
                headers={
                    "Accept": "application/json",
                    "User-Agent": "DailyLifeDashboard/1.0",
                },
            )
            try:
                with urllib.request.urlopen(req, timeout=12) as resp:
                    raw_bytes = resp.read()
                    parsed_payload = json.loads(raw_bytes.decode("utf-8"))
                    self._send_json(parsed_payload)
            except urllib.error.HTTPError as exc:
                self._send_json({"ok": False, "error": f"MOA HTTP {exc.code}"}, status=502)
            except Exception as exc:
                self._send_json({"ok": False, "error": f"MOA proxy error: {exc}"}, status=502)
            return

        # 7.1 模組 5 擴充：農業部毛豬交易行情代理 (PorkTransType)
        if path == "/api/modules/market/pork-proxy":
            allowed_keys = ("Start_time", "End_time", "TransDate", "MarketName", "Page")
            forward_params = {}
            for key in allowed_keys:
                vals = query.get(key)
                if vals and vals[0].strip():
                    forward_params[key] = vals[0].strip()
            qs = urllib.parse.urlencode(forward_params)
            target_url = "https://data.moa.gov.tw/api/v1/PorkTransType/" + (f"?{qs}" if qs else "")
            req = urllib.request.Request(
                target_url,
                headers={"Accept": "application/json", "User-Agent": "DailyLifeDashboard/1.0"},
            )
            try:
                with urllib.request.urlopen(req, timeout=12) as resp:
                    parsed_payload = json.loads(resp.read().decode("utf-8"))
                    self._send_json(parsed_payload)
            except urllib.error.HTTPError as exc:
                self._send_json({"ok": False, "error": f"MOA Pork HTTP {exc.code}"}, status=502)
            except Exception as exc:
                self._send_json({"ok": False, "error": f"MOA Pork proxy error: {exc}"}, status=502)
            return

        # 7.2 模組 5 擴充：農業部家禽與雞蛋交易行情代理 (白肉雞/雞蛋、紅羽土雞、黑羽土雞)
        if path == "/api/modules/market/poultry-proxy":
            poultry_type = (query.get("type", ["boiled_eggs"])[0] or "boiled_eggs").strip().lower()
            endpoint_map = {
                "boiled_eggs": "https://data.moa.gov.tw/api/v1/PoultryTransType_BoiledChicken_Eggs/",
                "red_feather": "https://data.moa.gov.tw/api/v1/PoultryTransType_RedFeather/",
                "black_feather": "https://data.moa.gov.tw/api/v1/PoultryTransType_BlackFeather/",
            }
            base_url = endpoint_map.get(poultry_type, endpoint_map["boiled_eggs"])
            forward_params = {}
            for key in ("Start_time", "End_time", "Page"):
                vals = query.get(key)
                if vals and vals[0].strip():
                    forward_params[key] = vals[0].strip()
            qs = urllib.parse.urlencode(forward_params)
            target_url = base_url + (f"?{qs}" if qs else "")
            req = urllib.request.Request(
                target_url,
                headers={"Accept": "application/json", "User-Agent": "DailyLifeDashboard/1.0"},
            )
            try:
                with urllib.request.urlopen(req, timeout=12) as resp:
                    parsed_payload = json.loads(resp.read().decode("utf-8"))
                    self._send_json(parsed_payload)
            except urllib.error.HTTPError as exc:
                self._send_json({"ok": False, "error": f"MOA Poultry HTTP {exc.code}"}, status=502)
            except Exception as exc:
                self._send_json({"ok": False, "error": f"MOA Poultry proxy error: {exc}"}, status=502)
            return

        # 7.3 模組 5 擴充：農業部資料集 ID 615（畜產都市零售價格）代理
        if path == "/api/modules/market/livestock-retail-proxy":
            top_val = (query.get("top", ["500"])[0] or "500").strip()
            skip_val = (query.get("skip", ["0"])[0] or "0").strip()
            target_url = (
                "https://data.moa.gov.tw/Service/OpenData/DataFileService.aspx"
                f"?UnitId=615&$top={urllib.parse.quote(top_val)}&$skip={urllib.parse.quote(skip_val)}"
            )
            req = urllib.request.Request(
                target_url,
                headers={"Accept": "application/json", "User-Agent": "DailyLifeDashboard/1.0"},
            )
            try:
                with urllib.request.urlopen(req, timeout=12) as resp:
                    parsed_payload = json.loads(resp.read().decode("utf-8"))
                    self._send_json(parsed_payload)
            except urllib.error.HTTPError as exc:
                self._send_json({"ok": False, "error": f"MOA Retail 615 HTTP {exc.code}"}, status=502)
            except Exception as exc:
                self._send_json({"ok": False, "error": f"MOA Retail 615 proxy error: {exc}"}, status=502)
            return

        # 8. 模組 7：總覽 AI 與國內外即時焦點 10 則（每次開啟／重整預設 refresh=true 即時更新）
        if path == "/api/modules/news":
            county = query.get("county", [None])[0]
            town = query.get("town", [None])[0]
            refresh = query.get("refresh", ["true"])[0].lower() != "false"
            t0 = time.perf_counter()
            data = news_module.get_news_brief(
                county=county,
                town=town,
                force_refresh=refresh,
            )
            elapsed_ms = round((time.perf_counter() - t0) * 1000, 2)
            self._send_json(
                data,
                extra_headers={
                    "X-News-Live": "1" if data.get("is_live") else "0",
                    "X-Response-Time-Ms": f"{elapsed_ms}",
                },
            )
            return

        # 靜態前端檔案服務
        self._serve_static(path)

    def do_POST(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        body = self._read_json_body()

        # 任何寫入請求主動清理對應模組 RAM 快取，維持資料即時一致
        if path.startswith("/api/modules/recipes"):
            memory_cache.delete_prefix("recipes_dashboard_")
        elif path.startswith("/api/modules/shopping"):
            memory_cache.delete("shopping_dashboard")
        elif path == "/api/settings":
            memory_cache.delete_prefix("weather_")
            memory_cache.delete_prefix("dining_")

        # 模組 6：每日價值股息 Top 5 非阻塞手動重算（立即回傳 202 Accepted）
        if path == "/api/top5/recompute":
            started = stocks_module.trigger_recompute_async(reason="manual_button")
            self._send_json(
                {
                    "ok": True,
                    "status": "updating",
                    "already_running": not started,
                    "message": "已在背景執行全市場初篩與評分，完成後將自動刷新" if started else "背景已有重算任務執行中，已忽略重複觸發",
                },
                status=202,
            )
            return

        # 模組 6：立即重新爬取 PTT 股版近期 5 檔熱選標的並重新套用估值估算
        if path == "/api/stocks/ptt-top5/refresh":
            data, cache_status = stocks_module.get_ptt_top5(force_refresh=True)
            self._send_json(data, extra_headers={"X-Cache": cache_status})
            return

        # 模組 6：切換股市「我的最愛」收藏（新增或取消）
        if path == "/api/stocks/favorites/toggle":
            code = (body.get("code") or "").strip()
            note = (body.get("note") or "").strip()
            res = stocks_module.toggle_favorite(code, note=note)
            if not res.get("ok"):
                self._send_json(res, status=400)
                return
            self._send_json(res)
            return

        # 模組 6：移除單筆股市「我的最愛」
        if path == "/api/stocks/favorites/delete":
            code = (body.get("code") or "").strip()
            res = stocks_module.delete_favorite(code)
            self._send_json(res)
            return

        # 更新地點與半徑設定
        if path == "/api/settings":
            updated = update_settings(body)
            # 若同時勾選重新整理氣象與外食推薦（改為背景非阻塞更新，加速設定儲存回應）
            if body.get("refresh_modules", True):
                memory_cache.trigger_background(
                    "settings_refresh_weather",
                    lambda: weather_module.get_forecast(county=updated["county"], town=updated["town"], force_refresh=True),
                )
                dining_module.trigger_refresh_all_async(updated)
            self._send_json({"ok": True, "settings": updated})
            return

        # 手動觸發外食某時段重新抽選 3 間（支援當前 GPS 位置參數）
        if path == "/api/modules/dining/refresh":
            period = body.get("period", "all")
            override_loc = None
            if body.get("lat") is not None and body.get("lng") is not None:
                try:
                    override_loc = {
                        "lat": float(body["lat"]),
                        "lng": float(body["lng"]),
                        "county": body.get("county"),
                        "town": body.get("town"),
                        "radius": int(body["radius"]) if body.get("radius") is not None else None,
                        "label": body.get("label"),
                        "is_gps": True,
                    }
                except (TypeError, ValueError):
                    override_loc = None
            data = dining_module.get_today_recommendations(
                force_refresh_period=period,
                override_location=override_loc,
            )
            self._send_json(data)
            return

        # 手動觸發生成新一輪 5 道自煮正餐料理（支援 mode: balanced / soup / dishes）
        if path == "/api/modules/recipes/generate":
            mode = (body.get("mode") or "balanced").strip().lower()
            mode_tag = {"soup": "湯品推薦", "dishes": "家常菜推薦"}.get(mode, "手動推薦")
            slot_label = body.get("slot_time") or f"{datetime.now().strftime('%H:%M')} {mode_tag}"
            today_str = datetime.now().strftime("%Y-%m-%d")
            recipes_module.generate_batch(today_str, slot_label, mode=mode)
            data = recipes_module.get_dashboard_data(force_generate_new=False)
            self._send_json(data)
            return

        # 模組 3：重新生成今日「每日三菜一湯」
        if path == "/api/modules/recipes/meal-set/generate":
            servings = (body.get("servings") or "2-3 人份").strip()
            meal_set = recipes_module.get_today_meal_set(force_regenerate=True, servings=servings)
            data = recipes_module.get_dashboard_data(force_generate_new=False)
            self._send_json({"ok": True, "meal_set": meal_set, "data": data})
            return

        # 模組 3：從「我的最愛」組合製作三菜一湯
        if path == "/api/modules/recipes/meal-set/from-favorites":
            favorite_keys = body.get("favorite_keys")
            servings = (body.get("servings") or "2-3 人份").strip()
            auto_fill = bool(body.get("auto_fill", True))
            res = recipes_module.build_meal_set_from_favorites(
                favorite_keys=favorite_keys,
                servings=servings,
                auto_fill=auto_fill,
            )
            if not res.get("ok"):
                self._send_json(res, status=400)
                return
            data = recipes_module.get_dashboard_data(force_generate_new=False)
            self._send_json({"ok": True, "meal_set": res["meal_set"], "data": data})
            return

        # 模組 3：切換「三菜一湯」永久我的最愛收藏
        if path == "/api/modules/recipes/meal-set/favorites/toggle":
            meal_set = body.get("meal_set")
            source_label = body.get("source_label", "")
            res = recipes_module.toggle_favorite_meal_set(meal_set, source_label=source_label)
            if not res.get("ok"):
                self._send_json(res, status=400)
                return
            data = recipes_module.get_dashboard_data(force_generate_new=False)
            self._send_json({"ok": True, "favorited": res["favorited"], "result": res, "data": data})
            return

        # 模組 3：刪除單筆「我的最愛」三菜一湯套餐
        if path == "/api/modules/recipes/meal-set/favorites/delete":
            fav_id = body.get("id") or body.get("fav_id")
            set_key = body.get("set_key")
            res = recipes_module.delete_favorite_meal_set(
                fav_id=int(fav_id) if fav_id else None,
                set_key=set_key,
            )
            data = recipes_module.get_dashboard_data(force_generate_new=False)
            self._send_json({"ok": res.get("ok", False), "result": res, "data": data})
            return

        # 模組 3：刪除單筆從最愛組合的三菜一湯歷史
        if path == "/api/modules/recipes/meal-set/custom/delete":
            set_id = int(body.get("set_id", 0))
            res = recipes_module.delete_custom_meal_set(set_id)
            data = recipes_module.get_dashboard_data(force_generate_new=False)
            self._send_json({"ok": res.get("ok", False), "result": res, "data": data})
            return

        # 手動清理歷史紀錄
        if path == "/api/modules/recipes/cleanup":
            keep_latest = body.get("keep_latest", True)
            res = recipes_module.clear_today_history(keep_latest=keep_latest)
            data = recipes_module.get_dashboard_data(force_generate_new=False)
            self._send_json({"cleanup": res, "data": data})
            return

        # 模組 3：切換「我的最愛」永久收藏（新增或取消）
        if path == "/api/modules/recipes/favorites/toggle":
            recipe = body.get("recipe")
            source_label = body.get("source_label", "")
            res = recipes_module.toggle_favorite(recipe, source_label=source_label)
            if not res.get("ok"):
                self._send_json(res, status=400)
                return
            data = recipes_module.get_dashboard_data(force_generate_new=False)
            self._send_json({"ok": True, "favorited": res["favorited"], "result": res, "data": data})
            return

        # 模組 3：刪除單筆「我的最愛」食譜
        if path == "/api/modules/recipes/favorites/delete":
            fav_id = body.get("id") or body.get("fav_id")
            recipe_key = body.get("recipe_key")
            res = recipes_module.delete_favorite(
                fav_id=int(fav_id) if fav_id else None,
                recipe_key=recipe_key,
            )
            data = recipes_module.get_dashboard_data(force_generate_new=False)
            self._send_json({"ok": res.get("ok", False), "result": res, "data": data})
            return

        # 模組 3：解析並修飾使用者自訂食譜（自動判斷菜名、萃取食材與調味料、修飾烹飪流程）
        if path == "/api/modules/recipes/custom-recipe/parse":
            res = recipes_module.parse_custom_recipe(
                raw_text=body.get("raw_text", ""),
                user_title=body.get("title", ""),
                ingredients_text=body.get("ingredients_text", ""),
                servings=body.get("servings", "2 人份"),
                dish_type_hint=body.get("dish_type_hint", "auto"),
                polish_steps=bool(body.get("polish_steps", True)),
            )
            if not res.get("ok"):
                self._send_json(res, status=400)
                return
            self._send_json(res)
            return

        # 模組 3：將自訂食譜永久加入「我的最愛」（可選擇同步匯入所需食材至採買清單）
        if path == "/api/modules/recipes/custom-recipe/save":
            recipe_payload = body.get("recipe")
            source_label = body.get("source_label", "自訂食譜")
            res = recipes_module.save_custom_recipe_to_favorites(
                recipe=recipe_payload,
                source_label=source_label,
            )
            if not res.get("ok"):
                self._send_json(res, status=400)
                return

            imported_res = None
            if body.get("add_to_shopping"):
                memory_cache.delete("shopping_dashboard")
                selected_ings = body.get("selected_ingredients")
                saved_recipe = res.get("recipe") or recipe_payload or {}
                ings_to_import = (
                    selected_ings
                    if isinstance(selected_ings, list) and len(selected_ings) > 0
                    else (saved_recipe.get("ingredients") or [])
                )
                imported_res = shopping_module.import_from_recipe(
                    recipe_title=saved_recipe.get("title", "自訂食譜"),
                    ingredients=ings_to_import,
                    include_seasonings=bool(body.get("include_seasonings", False)),
                    seasonings=saved_recipe.get("seasonings") or [],
                    location=body.get("location", ""),
                    google_maps_url=body.get("google_maps_url", ""),
                    urgency=body.get("urgency", "urgent"),
                )

            data = recipes_module.get_dashboard_data(force_generate_new=False)
            self._send_json({
                "ok": True,
                "result": res,
                "imported": imported_res,
                "data": data,
            })
            return

        # 模組 3：從 YouTube / Instagram 影片連結自動產出食譜（智慧選擇 Gemini 背景任務或直接對話，完成自動加入我的最愛）
        if path == "/api/modules/recipes/custom-recipe/from-video":
            res = recipes_module.start_video_recipe_import(
                url=body.get("url", ""),
                extra_notes=body.get("extra_notes", ""),
                servings=body.get("servings", "2 人份"),
                dish_type_hint=body.get("dish_type_hint", "auto"),
                execution_mode=body.get("execution_mode", "auto"),
                auto_favorite=bool(body.get("auto_favorite", True)),
            )
            if not res.get("ok"):
                self._send_json(res, status=400)
                return
            status_code = 202 if res.get("async") else 200
            self._send_json(res, status=status_code)
            return

        # 模組 3：刪除單筆影片產譜任務歷史紀錄
        if path == "/api/modules/recipes/custom-recipe/video-tasks/delete":
            task_id = (body.get("task_id") or "").strip()
            res = recipes_module.delete_video_recipe_task(task_id)
            data = recipes_module.get_dashboard_data(force_generate_new=False)
            self._send_json({"ok": res.get("ok", False), "result": res, "data": data})
            return

        # 模組 3：依據使用者輸入的食材產出專屬食譜
        if path == "/api/modules/recipes/generate-by-ingredients":
            res = recipes_module.generate_from_ingredients(
                ingredients_input=body.get("ingredients", ""),
                servings=body.get("servings", "2 人份"),
                preference=body.get("preference", ""),
                count=int(body.get("count", 3)),
            )
            if not res.get("ok"):
                self._send_json(res, status=400)
                return
            data = recipes_module.get_dashboard_data(force_generate_new=False)
            self._send_json({"ok": True, "batch": res["batch"], "data": data})
            return

        # 模組 3：個人手邊食材庫（新增 / 勾選 / 全選 / 刪除 / 清空）
        if path == "/api/modules/recipes/ingredients/add":
            res = recipes_module.add_user_ingredients(
                raw_input=body.get("ingredients") or body.get("name", ""),
                category=body.get("category"),
            )
            if not res.get("ok"):
                self._send_json(res, status=400)
                return
            data = recipes_module.get_dashboard_data(force_generate_new=False)
            self._send_json({"ok": True, "added": res["added"], "data": data})
            return

        if path == "/api/modules/recipes/ingredients/toggle":
            ing_id = int(body.get("id", 0))
            res = recipes_module.toggle_user_ingredient(ing_id)
            data = recipes_module.get_dashboard_data(force_generate_new=False)
            self._send_json({"ok": res.get("ok", False), "result": res, "data": data})
            return

        if path == "/api/modules/recipes/ingredients/select-all":
            selected = bool(body.get("selected", True))
            res = recipes_module.select_all_user_ingredients(selected=selected)
            data = recipes_module.get_dashboard_data(force_generate_new=False)
            self._send_json({"ok": True, "result": res, "data": data})
            return

        if path == "/api/modules/recipes/ingredients/delete":
            ing_id = int(body.get("id", 0))
            res = recipes_module.delete_user_ingredient(ing_id)
            data = recipes_module.get_dashboard_data(force_generate_new=False)
            self._send_json({"ok": res.get("ok", False), "result": res, "data": data})
            return

        if path == "/api/modules/recipes/ingredients/clear":
            res = recipes_module.clear_user_ingredients()
            data = recipes_module.get_dashboard_data(force_generate_new=False)
            self._send_json({"ok": True, "result": res, "data": data})
            return

        # 模組 3：刪除單筆「輸入食材產出食譜」歷史批次
        if path == "/api/modules/recipes/custom/delete":
            batch_id = int(body.get("batch_id", 0))
            res = recipes_module.delete_custom_batch(batch_id)
            data = recipes_module.get_dashboard_data(force_generate_new=False)
            self._send_json({"ok": res.get("ok", False), "result": res, "data": data})
            return

        # 模組 4：新增採買品項（採買地點不預設為全聯，支援 Google Maps 連結/地址）
        if path == "/api/modules/shopping/items":
            name = (body.get("name") or "").strip()
            if not name:
                self._send_json({"ok": False, "error": "請輸入品項名稱"}, status=400)
                return
            added = shopping_module.add_item(
                name=name,
                quantity_note=body.get("quantity_note", ""),
                category=body.get("category"),
                location=body.get("location", ""),
                google_maps_url=body.get("google_maps_url", ""),
                urgency=body.get("urgency", "normal"),
                source_recipe=body.get("source_recipe", ""),
            )
            data = shopping_module.get_dashboard_data(history_query=body.get("history_query", ""))
            self._send_json({"ok": True, "added": added, "data": data})
            return

        # 模組 4：更新待買品項（修改分類、地點、Google Maps 連結、急迫性、名稱或備註）
        if path == "/api/modules/shopping/items/update":
            item_id = int(body.get("id", 0))
            res = shopping_module.update_item(item_id, body)
            data = shopping_module.get_dashboard_data(history_query=body.get("history_query", ""))
            self._send_json({"ok": res.get("ok", False), "result": res, "data": data})
            return

        # 模組 4：勾選「已購買」歸檔至歷史紀錄
        if path == "/api/modules/shopping/items/complete":
            item_id = int(body.get("id", 0))
            price = body.get("price")
            res = shopping_module.complete_item(item_id, price=price)
            data = shopping_module.get_dashboard_data(history_query=body.get("history_query", ""))
            self._send_json({"ok": res.get("ok", False), "completed": res, "data": data})
            return

        # 模組 4：刪除待買品項
        if path == "/api/modules/shopping/items/delete":
            item_id = int(body.get("id", 0))
            res = shopping_module.delete_item(item_id)
            data = shopping_module.get_dashboard_data(history_query=body.get("history_query", ""))
            self._send_json({"ok": res.get("ok", False), "data": data})
            return

        # 模組 4：從自煮食譜一鍵匯入食材（不預設為全聯）
        if path == "/api/modules/shopping/import-recipe":
            res = shopping_module.import_from_recipe(
                recipe_title=body.get("recipe_title", ""),
                ingredients=body.get("ingredients", []),
                include_seasonings=bool(body.get("include_seasonings", False)),
                seasonings=body.get("seasonings", []),
                location=body.get("location", ""),
                google_maps_url=body.get("google_maps_url", ""),
                urgency=body.get("urgency", "urgent"),
            )
            data = shopping_module.get_dashboard_data(history_query=body.get("history_query", ""))
            self._send_json({"ok": True, "imported": res, "data": data})
            return

        # 模組 4：從歷史紀錄「🔄 再次購買」
        if path == "/api/modules/shopping/history/repurchase":
            history_id = int(body.get("history_id", 0))
            urgency = body.get("urgency")
            res = shopping_module.repurchase_from_history(history_id, urgency=urgency)
            data = shopping_module.get_dashboard_data(history_query=body.get("history_query", ""))
            self._send_json({"ok": res.get("ok", False), "repurchased": res, "data": data})
            return

        # 模組 4：更新歷史紀錄購入金額
        if path == "/api/modules/shopping/history/price":
            history_id = int(body.get("history_id", 0))
            price = body.get("price")
            res = shopping_module.update_history_price(history_id, price)
            data = shopping_module.get_dashboard_data(history_query=body.get("history_query", ""))
            self._send_json({"ok": res.get("ok", False), "result": res, "data": data})
            return

        # 模組 4：刪除單筆歷史紀錄
        if path == "/api/modules/shopping/history/delete":
            history_id = int(body.get("history_id", 0))
            res = shopping_module.delete_history_item(history_id)
            data = shopping_module.get_dashboard_data(history_query=body.get("history_query", ""))
            self._send_json({"ok": res.get("ok", False), "data": data})
            return

        # 模組 4：管理常用地點清單（新增 / 更新 Google Maps / 釘選切換 / 刪除記憶地點）
        if path == "/api/modules/shopping/locations":
            action = body.get("action", "add")
            loc_name = (body.get("name") or "").strip()
            res = {"ok": False}
            if action == "add" and loc_name:
                res = shopping_module.remember_location(
                    loc_name,
                    is_pinned=True,
                    custom_url=(body.get("search_url_template") or "").strip(),
                    google_maps_url=(body.get("google_maps_url") or "").strip(),
                )
                res["ok"] = True
            elif action == "update_maps" and loc_name:
                res = shopping_module.update_location_maps(
                    loc_name,
                    google_maps_url=(body.get("google_maps_url") or "").strip(),
                )
            elif action == "delete" and loc_name:
                res = shopping_module.delete_location(loc_name)
            elif action == "toggle_pin" and loc_name:
                res = shopping_module.toggle_pin_location(loc_name)
            data = shopping_module.get_dashboard_data(history_query=body.get("history_query", ""))
            self._send_json({"ok": True, "location_result": res, "data": data})
            return

        self._send_json({"error": "Not found"}, status=404)

    def _serve_sse_quotes(self):
        """
        盤中即時報價 Server-Sent Events 串流端點：
        - 明確回傳防代理緩衝標頭（Cache-Control / Connection / X-Accel-Buffering）
        - 訂閱單一共享抓價器，前端離線時自動清理連線資源
        """
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream; charset=utf-8")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Connection", "keep-alive")
        self.send_header("X-Accel-Buffering", "no")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.end_headers()

        client_q = stocks_module.quote_broker.subscribe()
        try:
            while True:
                try:
                    event_name, payload = client_q.get(timeout=25.0)
                    msg = f"event: {event_name}\ndata: {json.dumps(payload, ensure_ascii=False, separators=(',', ':'))}\n\n"
                    self.wfile.write(msg.encode("utf-8"))
                    self.wfile.flush()
                except queue.Empty:
                    # 維持 Cloudflare Tunnel / 反向代理連線存活並即時偵測斷線
                    self.wfile.write(b": keepalive\n\n")
                    self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, OSError):
            pass
        finally:
            stocks_module.quote_broker.unsubscribe(client_q)
            self.close_connection = True

    def _serve_static(self, req_path: str):
        if req_path in ("/", ""):
            file_path = FRONTEND_DIR / "index.html"
        else:
            clean_rel = req_path.lstrip("/")
            file_path = (FRONTEND_DIR / clean_rel).resolve()
            if not str(file_path).startswith(str(FRONTEND_DIR.resolve())):
                self._send_json({"error": "Forbidden"}, status=403)
                return

        if not file_path.exists() or not file_path.is_file():
            self._send_json({"error": f"File not found: {req_path}"}, status=404)
            return

        mime_type, _ = mimetypes.guess_type(str(file_path))
        mime_type = mime_type or "application/octet-stream"
        if mime_type.startswith("text/") or mime_type in ("application/javascript", "application/json"):
            mime_type += "; charset=utf-8"

        content = file_path.read_bytes()
        self._send_bytes(
            content,
            mime_type,
            status=200,
            extra_headers={"Cache-Control": "no-cache"},
            allow_gzip=True,
        )


def run_server(port: int = None, host: str = None):
    init_db()
    scheduler.start()
    host = host or Config.HOST  # 一律綁定為 0.0.0.0
    port = port or Config.PORT
    lan_ips = get_lan_ips()
    server = DashboardHTTPServer((host, port), DashboardRequestHandler)
    print("=" * 72)
    print(" 🌿 個人每日生活與飲食儀表板 (Personal Daily Life & Meal Dashboard)")
    print(f" 🚀 伺服器模式： ThreadingHTTPServer + Gzip (>= {GZIP_MIN_SIZE}B) + 雙層 RAM/磁碟快取 + 盤中 SSE")
    print(f" 🌐 網路綁定設定： Host 已綁定為 {host}:{port} (相容 Docker Port 映射與 Tailscale / Cloudflare Tunnel)")
    print(f" 💻 本機瀏覽網址： http://0.0.0.0:{port}")
    if lan_ips:
        print(" 📱 區網連線提示（手機 / 平板 / 同網路下其他裝置請直接開啟以下網址）：")
        for ip in lan_ips:
            print(f"    👉 http://{ip}:{port}")
    else:
        print(f" 📱 區網連線提示：請使用本機區網 IP 連線 http://<您的區網IP>:{port}")
    print(" 📦 已載入模組：", ", ".join([m["name"] for m in registry.list_metadata()]))
    print("=" * 72)
    sys.stdout.flush()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n正在關閉伺服器與排程器...")
        scheduler.stop()
        server.server_close()


if __name__ == "__main__":
    run_server()
