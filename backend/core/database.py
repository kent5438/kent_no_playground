"""SQLite Database layer for persistent storage, caches, and daily histories."""
import json
import sqlite3
from contextlib import contextmanager
from datetime import datetime
from .config import Config, DB_PATH


@contextmanager
def get_db():
    conn = sqlite3.connect(str(DB_PATH), timeout=10.0)
    conn.row_factory = sqlite3.Row
    try:
        yield conn
        conn.commit()
    finally:
        conn.close()


def _ensure_column(cur: sqlite3.Cursor, table: str, column: str, definition: str) -> None:
    """Safely add a missing column to an existing SQLite table without data loss."""
    cols = [r["name"] for r in cur.execute(f"PRAGMA table_info({table})").fetchall()]
    if column not in cols:
        cur.execute(f"ALTER TABLE {table} ADD COLUMN {column} {definition}")


def init_db():
    with get_db() as conn:
        cur = conn.cursor()

        # User settings table
        cur.execute("""
            CREATE TABLE IF NOT EXISTS user_settings (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL,
                updated_at TEXT NOT NULL
            )
        """)

        # Weather cache table
        cur.execute("""
            CREATE TABLE IF NOT EXISTS weather_cache (
                location_key TEXT PRIMARY KEY,
                county TEXT NOT NULL,
                town TEXT NOT NULL,
                payload_json TEXT NOT NULL,
                source TEXT NOT NULL,
                updated_at TEXT NOT NULL
            )
        """)

        # Dining recommendations table (Module 2)
        cur.execute("""
            CREATE TABLE IF NOT EXISTS dining_recommendations (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                date_str TEXT NOT NULL,
                meal_period TEXT NOT NULL,
                scheduled_time TEXT NOT NULL,
                lat REAL NOT NULL,
                lng REAL NOT NULL,
                radius INTEGER NOT NULL,
                places_json TEXT NOT NULL,
                source TEXT NOT NULL,
                created_at TEXT NOT NULL
            )
        """)

        # Recipe batches table (Module 3 - Every 2 hours)
        cur.execute("""
            CREATE TABLE IF NOT EXISTS recipe_batches (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                date_str TEXT NOT NULL,
                slot_time TEXT NOT NULL,
                recipes_json TEXT NOT NULL,
                source TEXT NOT NULL,
                created_at TEXT NOT NULL
            )
        """)

        # Module 3: Permanent Favorite Recipes (我的最愛，永久保留，不隨隔日歷史清理刪除)
        cur.execute("""
            CREATE TABLE IF NOT EXISTS favorite_recipes (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                recipe_key TEXT UNIQUE NOT NULL,
                title TEXT NOT NULL,
                category TEXT NOT NULL DEFAULT '',
                recipe_json TEXT NOT NULL,
                source_label TEXT NOT NULL DEFAULT '',
                saved_at TEXT NOT NULL
            )
        """)

        # Module 3: Persistent User Ingredients Shelf (我的手邊食材清單，可隨時新增/勾選並製作食譜)
        cur.execute("""
            CREATE TABLE IF NOT EXISTS user_ingredients (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT UNIQUE NOT NULL,
                category TEXT NOT NULL DEFAULT '其他',
                selected INTEGER NOT NULL DEFAULT 1,
                created_at TEXT NOT NULL
            )
        """)

        # Module 3: Custom Ingredient-Based Recipe Generations (輸入食材產出食譜紀錄)
        cur.execute("""
            CREATE TABLE IF NOT EXISTS custom_recipe_batches (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                ingredients_input TEXT NOT NULL,
                ingredients_json TEXT NOT NULL,
                servings TEXT NOT NULL DEFAULT '2 人份',
                preference TEXT NOT NULL DEFAULT '',
                recipes_json TEXT NOT NULL,
                source TEXT NOT NULL,
                created_at TEXT NOT NULL
            )
        """)

        # Module 3: Daily & Custom 3-Dish-1-Soup Meal Sets (每日三菜一湯 / 從最愛組合三菜一湯)
        cur.execute("""
            CREATE TABLE IF NOT EXISTS daily_meal_sets (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                date_str TEXT NOT NULL,
                source_mode TEXT NOT NULL DEFAULT 'daily',
                title TEXT NOT NULL,
                servings TEXT NOT NULL DEFAULT '2-3 人份',
                meal_set_json TEXT NOT NULL,
                source TEXT NOT NULL,
                created_at TEXT NOT NULL
            )
        """)

        # Module 3: Permanent Favorite 3-Dish-1-Soup Meal Sets (三菜一湯我的最愛，永久保留)
        cur.execute("""
            CREATE TABLE IF NOT EXISTS favorite_meal_sets (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                set_key TEXT UNIQUE NOT NULL,
                title TEXT NOT NULL,
                subtitle TEXT NOT NULL DEFAULT '',
                servings TEXT NOT NULL DEFAULT '2-3 人份',
                meal_set_json TEXT NOT NULL,
                source_label TEXT NOT NULL DEFAULT '',
                saved_at TEXT NOT NULL
            )
        """)

        # Module 3: Video-to-Recipe Gemini Tasks (YouTube / Instagram 影片串接產譜任務紀錄)
        cur.execute("""
            CREATE TABLE IF NOT EXISTS video_recipe_tasks (
                task_id TEXT PRIMARY KEY,
                url TEXT NOT NULL,
                platform TEXT NOT NULL DEFAULT 'web',
                requested_mode TEXT NOT NULL DEFAULT 'auto',
                resolved_mode TEXT NOT NULL DEFAULT 'gemini_task',
                mode_reason TEXT NOT NULL DEFAULT '',
                status TEXT NOT NULL DEFAULT 'queued',
                progress_message TEXT NOT NULL DEFAULT '',
                gemini_interaction_id TEXT NOT NULL DEFAULT '',
                gemini_engine TEXT NOT NULL DEFAULT '',
                servings TEXT NOT NULL DEFAULT '2 人份',
                dish_type_hint TEXT NOT NULL DEFAULT 'auto',
                extra_notes TEXT NOT NULL DEFAULT '',
                auto_favorite INTEGER NOT NULL DEFAULT 1,
                favorited INTEGER NOT NULL DEFAULT 0,
                recipe_json TEXT NOT NULL DEFAULT '',
                result_meta_json TEXT NOT NULL DEFAULT '{}',
                error_message TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                finished_at TEXT NOT NULL DEFAULT ''
            )
        """)

        # Schedule execution log
        cur.execute("""
            CREATE TABLE IF NOT EXISTS cron_logs (
                job_key TEXT PRIMARY KEY,
                last_run_date TEXT NOT NULL,
                last_run_slot TEXT NOT NULL,
                updated_at TEXT NOT NULL
            )
        """)

        # Module 4: Smart Shopping List (待買清單 - 不預設特定地點，支援 Google Maps 連結)
        cur.execute("""
            CREATE TABLE IF NOT EXISTS shopping_items (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                quantity_note TEXT NOT NULL DEFAULT '',
                category TEXT NOT NULL,
                auto_categorized INTEGER NOT NULL DEFAULT 1,
                location TEXT NOT NULL DEFAULT '',
                google_maps_url TEXT NOT NULL DEFAULT '',
                urgency TEXT NOT NULL DEFAULT 'normal',
                urgency_rank INTEGER NOT NULL DEFAULT 2,
                source_recipe TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            )
        """)

        # Module 4: Smart Shopping History (已購買歸檔與歷史紀錄)
        cur.execute("""
            CREATE TABLE IF NOT EXISTS shopping_history (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                quantity_note TEXT NOT NULL DEFAULT '',
                category TEXT NOT NULL,
                location TEXT NOT NULL DEFAULT '',
                google_maps_url TEXT NOT NULL DEFAULT '',
                urgency TEXT NOT NULL DEFAULT 'normal',
                price REAL,
                purchased_date TEXT NOT NULL,
                purchased_at TEXT NOT NULL
            )
        """)

        # Module 4: Custom & Remembered Shopping Locations (自訂地點清單與記憶功能 + Google Maps 連結)
        cur.execute("""
            CREATE TABLE IF NOT EXISTS shopping_locations (
                name TEXT PRIMARY KEY,
                is_online INTEGER NOT NULL DEFAULT 0,
                search_url_template TEXT NOT NULL DEFAULT '',
                google_maps_url TEXT NOT NULL DEFAULT '',
                is_pinned INTEGER NOT NULL DEFAULT 1,
                usage_count INTEGER NOT NULL DEFAULT 1,
                last_used_at TEXT NOT NULL
            )
        """)

        # 自動升級舊版資料庫欄位，確保既有資料完整保留
        _ensure_column(cur, "shopping_items", "google_maps_url", "TEXT NOT NULL DEFAULT ''")
        _ensure_column(cur, "shopping_history", "google_maps_url", "TEXT NOT NULL DEFAULT ''")
        _ensure_column(cur, "shopping_locations", "google_maps_url", "TEXT NOT NULL DEFAULT ''")

        # Module 6: 穩健價值股息每日精選 Top 5 - 近 5 年歷史財報與現金流季度快取
        cur.execute("""
            CREATE TABLE IF NOT EXISTS stock_financial_cache_5y (
                code TEXT PRIMARY KEY,
                market TEXT NOT NULL DEFAULT 'TWSE',
                fiscal_quarter TEXT NOT NULL,
                eps_5y_json TEXT NOT NULL,
                cashflow_5y_json TEXT NOT NULL,
                dividends_5y_json TEXT NOT NULL,
                pe_5y_median REAL,
                avg_vol_5d_lots REAL,
                source TEXT NOT NULL,
                updated_at TEXT NOT NULL
            )
        """)

        # Module 6: 每日精選 Top 5 摘要與完整評分明細
        cur.execute("""
            CREATE TABLE IF NOT EXISTS stock_daily_top5 (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                trade_date TEXT NOT NULL,
                rank INTEGER NOT NULL,
                code TEXT NOT NULL,
                name TEXT NOT NULL,
                market TEXT NOT NULL DEFAULT 'TWSE',
                sector TEXT NOT NULL DEFAULT '',
                close_price REAL NOT NULL,
                prev_close REAL NOT NULL,
                avg_vol_5d_lots REAL NOT NULL,
                est_dividend REAL NOT NULL,
                est_yield_pct REAL NOT NULL,
                payout_ratio_pct REAL NOT NULL,
                fair_price_pe REAL NOT NULL,
                fair_price_ddm REAL NOT NULL,
                fair_price_conservative REAL NOT NULL,
                margin_of_safety_pct REAL NOT NULL,
                total_score REAL NOT NULL,
                rating_label TEXT NOT NULL,
                summary_json TEXT NOT NULL,
                details_json TEXT NOT NULL,
                created_at TEXT NOT NULL,
                UNIQUE(trade_date, rank)
            )
        """)

        # Module 6: 每日選股排程執行狀態與稽核紀錄
        cur.execute("""
            CREATE TABLE IF NOT EXISTS stock_screening_runs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                trade_date TEXT NOT NULL,
                trigger_reason TEXT NOT NULL,
                status TEXT NOT NULL,
                stage1_total INTEGER DEFAULT 0,
                stage1_candidates INTEGER DEFAULT 0,
                hard_gate_passed INTEGER DEFAULT 0,
                source_summary TEXT NOT NULL DEFAULT '',
                error_message TEXT NOT NULL DEFAULT '',
                started_at TEXT NOT NULL,
                finished_at TEXT
            )
        """)

        # Module 6: 股市我的最愛自選清單（永久保存，不受隔日清理影響）
        cur.execute("""
            CREATE TABLE IF NOT EXISTS stock_favorites (
                code TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                sector TEXT NOT NULL DEFAULT '',
                note TEXT NOT NULL DEFAULT '',
                summary_json TEXT NOT NULL DEFAULT '{}',
                details_json TEXT NOT NULL DEFAULT '{}',
                added_at TEXT NOT NULL
            )
        """)

        # Initialize default settings if missing
        now = datetime.now().isoformat()
        defaults = {
            "county": Config.DEFAULT_COUNTY,
            "town": Config.DEFAULT_TOWN,
            "lat": str(Config.DEFAULT_LAT),
            "lng": str(Config.DEFAULT_LNG),
            "radius": str(Config.DEFAULT_RADIUS_METERS),
        }
        for k, v in defaults.items():
            cur.execute(
                "INSERT OR IGNORE INTO user_settings (key, value, updated_at) VALUES (?, ?, ?)",
                (k, v, now),
            )


def get_settings() -> dict:
    with get_db() as conn:
        rows = conn.execute("SELECT key, value FROM user_settings").fetchall()
        res = {r["key"]: r["value"] for r in rows}
        return {
            "county": res.get("county", Config.DEFAULT_COUNTY),
            "town": res.get("town", Config.DEFAULT_TOWN),
            "lat": float(res.get("lat", Config.DEFAULT_LAT)),
            "lng": float(res.get("lng", Config.DEFAULT_LNG)),
            "radius": int(res.get("radius", Config.DEFAULT_RADIUS_METERS)),
        }


def update_settings(new_settings: dict) -> dict:
    now = datetime.now().isoformat()
    with get_db() as conn:
        for k in ("county", "town", "lat", "lng", "radius"):
            if k in new_settings and new_settings[k] is not None:
                conn.execute(
                    "INSERT OR REPLACE INTO user_settings (key, value, updated_at) VALUES (?, ?, ?)",
                    (k, str(new_settings[k]), now),
                )
    return get_settings()


def cleanup_previous_days(today_str: str) -> dict:
    """Cleanup history before today_str (runs automatically at 00:00 / 05:59 or on date rollover)."""
    with get_db() as conn:
        c1 = conn.execute("DELETE FROM recipe_batches WHERE date_str < ?", (today_str,)).rowcount
        c2 = conn.execute("DELETE FROM dining_recommendations WHERE date_str < ?", (today_str,)).rowcount
        c3 = conn.execute(
            "DELETE FROM daily_meal_sets WHERE source_mode = 'daily' AND date_str < ?",
            (today_str,),
        ).rowcount
        return {
            "deleted_recipe_batches": c1,
            "deleted_dining_batches": c2,
            "deleted_daily_meal_sets": c3,
            "kept_from_date": today_str,
        }
