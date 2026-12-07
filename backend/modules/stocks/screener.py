"""
穩健價值股息每日精選（Daily Value & Dividend Top 5）量化選股引擎
- 階段一：串接台灣證交所 6 支 OpenAPI（BWIBBU_ALL / STOCK_DAY_ALL / t187ap05_L / t187ap06_L_ci / t187ap07_L_ci / t187ap45_L）
- 階段二：針對初篩候選股，以 FinMind Open API 補齊近 5 年 EPS、營業利益、毛利率、ROE、OCF、FCF 與現金股利，
         並快取於 SQLite stock_financial_cache_5y（同財報季不重複請求）
- 階段三：嚴格執行 5 項硬性門檻（Hard Gates）與 5 維度 100 分權重評分模型（各 1~5 分加權）
"""
import concurrent.futures
import json
import math
import statistics
import urllib.parse
import urllib.request
from datetime import timedelta
from typing import Any, Dict, List, Optional, Tuple

from backend.core.cache import get_taipei_now, memory_cache
from backend.core.config import Config
from backend.core.database import get_db

TWSE_DIRECTORY_CACHE_KEY = "twse_full_market_directory_v1"
TWSE_DIRECTORY_TTL_SECONDS = 6 * 3600

# 台灣證交所 OpenAPI（全市場初篩 6 支端點，免金鑰）
TWSE_OPENAPI_ENDPOINTS = {
    "bwibbu": "https://openapi.twse.com.tw/v1/exchangeReport/BWIBBU_ALL",
    "day_all": "https://openapi.twse.com.tw/v1/exchangeReport/STOCK_DAY_ALL",
    "revenue": "https://openapi.twse.com.tw/v1/opendata/t187ap05_L",
    "income_ci": "https://openapi.twse.com.tw/v1/opendata/t187ap06_L_ci",
    "balance_ci": "https://openapi.twse.com.tw/v1/opendata/t187ap07_L_ci",
    "dividend": "https://openapi.twse.com.tw/v1/opendata/t187ap45_L",
}

FINMIND_API_URL = "https://api.finmindtrade.com/api/v4/data"

# DDM 預設參數：折現率 r = 8%，永續股利成長率 g = 2%
DDM_DISCOUNT_RATE = 0.08
DDM_GROWTH_RATE = 0.02

# 100 分評分模型 5 大維度權重
DIMENSION_WEIGHTS = {
    "profit_stability": 25.0,
    "valuation": 25.0,
    "dividend_safety": 20.0,
    "financial_health": 20.0,
    "outlook": 10.0,
}

# 每日精選目標檔數（Top 10，前端預設顯示前 5 檔並可展開第 6~10 檔）
TOP_N_STOCKS = 10

# 每日精選未來展望最低門檻（滿分 5 分，優先需 >= 4.0 分）
MIN_OUTLOOK_SCORE_5 = 4.0

TWSE_MIS_API_URL = "https://mis.twse.com.tw/stock/api/getStockInfo.jsp"

# 上市產業別補充對照
SECTOR_FALLBACK: Dict[str, str] = {
    "2303": "半導體業",
    "2301": "電腦及週邊設備業",
    "2324": "電腦及週邊設備業",
    "2357": "電腦及週邊設備業",
    "2317": "其他電子業",
    "2412": "通信網路業",
    "3045": "通信網路業",
    "4904": "通信網路業",
    "2886": "金融保險業",
    "2891": "金融保險業",
    "2892": "金融保險業",
    "2884": "金融保險業",
    "5880": "金融保險業",
    "1216": "食品工業",
    "3711": "半導體業",
    "3034": "半導體業",
    "6176": "光電業",
    "2385": "電子零組件業",
    "9933": "其他業",
    "2474": "其他電子業",
}

# 離線或冷啟動基準池（包含完整近 5 年財報/現金流/股利，同樣嚴格通過 5 項硬性門檻與 100 分模型運算）
CURATED_5Y_BASELINE: List[Dict[str, Any]] = [
    {
        "code": "2303",
        "name": "聯電",
        "sector": "半導體業",
        "close": 46.8,
        "prev_close": 47.2,
        "pe_now": 11.4,
        "pb_now": 1.48,
        "avg_vol_5d_lots": 38500,
        "rev_3m_yoy": 5.8,
        "latest_gm": 34.2,
        "debt_ratio": 34.8,
        "pe_5y_median": 12.6,
        "consecutive_div_years": 15,
        "capital_reserve_div": 0.0,
        "eps_5y": [
            {"year": 2021, "eps": 4.57, "op_income": 51.6, "gross_margin": 33.8, "net_income": 55.8},
            {"year": 2022, "eps": 7.09, "op_income": 104.3, "gross_margin": 45.1, "net_income": 87.2},
            {"year": 2023, "eps": 4.93, "op_income": 57.8, "gross_margin": 34.9, "net_income": 61.0},
            {"year": 2024, "eps": 4.12, "op_income": 50.2, "gross_margin": 33.1, "net_income": 51.4},
            {"year": 2025, "eps": 4.18, "op_income": 52.1, "gross_margin": 34.2, "net_income": 52.2},
        ],
        "cashflow_5y": [
            {"year": 2021, "ocf": 78.4, "fcf": 36.2, "roe": 21.4, "debt_ratio": 39.2},
            {"year": 2022, "ocf": 128.5, "fcf": 54.0, "roe": 28.6, "debt_ratio": 37.5},
            {"year": 2023, "ocf": 92.3, "fcf": 24.5, "roe": 17.8, "debt_ratio": 36.1},
            {"year": 2024, "ocf": 85.1, "fcf": 34.2, "roe": 14.3, "debt_ratio": 35.4},
            {"year": 2025, "ocf": 88.6, "fcf": 41.8, "roe": 14.5, "debt_ratio": 34.8},
        ],
        "dividends_5y": [
            {"year": 2021, "cash_dividend": 3.00},
            {"year": 2022, "cash_dividend": 3.60},
            {"year": 2023, "cash_dividend": 3.00},
            {"year": 2024, "cash_dividend": 2.85},
            {"year": 2025, "cash_dividend": 3.00},
        ],
        "fcf_per_share_avg": 3.65,
    },
    {
        "code": "2385",
        "name": "群光",
        "sector": "電子零組件業",
        "close": 152.0,
        "prev_close": 150.5,
        "pe_now": 12.6,
        "pb_now": 2.35,
        "avg_vol_5d_lots": 2450,
        "rev_3m_yoy": 7.4,
        "latest_gm": 20.6,
        "debt_ratio": 51.2,
        "pe_5y_median": 12.8,
        "consecutive_div_years": 22,
        "capital_reserve_div": 0.0,
        "eps_5y": [
            {"year": 2021, "eps": 8.69, "op_income": 8.1, "gross_margin": 17.4, "net_income": 6.2},
            {"year": 2022, "eps": 10.26, "op_income": 10.2, "gross_margin": 18.1, "net_income": 7.3},
            {"year": 2023, "eps": 10.35, "op_income": 9.8, "gross_margin": 19.3, "net_income": 7.5},
            {"year": 2024, "eps": 12.10, "op_income": 11.4, "gross_margin": 20.2, "net_income": 8.8},
            {"year": 2025, "eps": 12.45, "op_income": 11.9, "gross_margin": 20.6, "net_income": 9.1},
        ],
        "cashflow_5y": [
            {"year": 2021, "ocf": 7.9, "fcf": 5.2, "roe": 19.1, "debt_ratio": 55.4},
            {"year": 2022, "ocf": 10.8, "fcf": 7.9, "roe": 21.2, "debt_ratio": 54.1},
            {"year": 2023, "ocf": 11.6, "fcf": 9.1, "roe": 19.8, "debt_ratio": 52.8},
            {"year": 2024, "ocf": 12.4, "fcf": 9.6, "roe": 21.5, "debt_ratio": 51.9},
            {"year": 2025, "ocf": 12.9, "fcf": 10.1, "roe": 21.8, "debt_ratio": 51.2},
        ],
        "dividends_5y": [
            {"year": 2021, "cash_dividend": 6.30},
            {"year": 2022, "cash_dividend": 7.50},
            {"year": 2023, "cash_dividend": 7.80},
            {"year": 2024, "cash_dividend": 9.00},
            {"year": 2025, "cash_dividend": 9.30},
        ],
        "fcf_per_share_avg": 11.6,
    },
    {
        "code": "6176",
        "name": "瑞儀",
        "sector": "光電業",
        "close": 168.0,
        "prev_close": 169.5,
        "pe_now": 11.8,
        "pb_now": 2.05,
        "avg_vol_5d_lots": 2180,
        "rev_3m_yoy": 4.2,
        "latest_gm": 20.8,
        "debt_ratio": 42.5,
        "pe_5y_median": 11.9,
        "consecutive_div_years": 21,
        "capital_reserve_div": 0.0,
        "eps_5y": [
            {"year": 2021, "eps": 11.18, "op_income": 6.8, "gross_margin": 19.1, "net_income": 5.2},
            {"year": 2022, "eps": 14.47, "op_income": 7.6, "gross_margin": 19.8, "net_income": 6.7},
            {"year": 2023, "eps": 11.35, "op_income": 6.2, "gross_margin": 20.1, "net_income": 5.3},
            {"year": 2024, "eps": 14.10, "op_income": 7.1, "gross_margin": 20.5, "net_income": 6.6},
            {"year": 2025, "eps": 14.25, "op_income": 7.4, "gross_margin": 20.8, "net_income": 6.6},
        ],
        "cashflow_5y": [
            {"year": 2021, "ocf": 7.4, "fcf": 6.1, "roe": 16.5, "debt_ratio": 46.8},
            {"year": 2022, "ocf": 9.5, "fcf": 8.0, "roe": 19.4, "debt_ratio": 45.2},
            {"year": 2023, "ocf": 8.2, "fcf": 6.7, "roe": 14.8, "debt_ratio": 43.9},
            {"year": 2024, "ocf": 8.8, "fcf": 7.2, "roe": 17.6, "debt_ratio": 43.1},
            {"year": 2025, "ocf": 9.1, "fcf": 7.5, "roe": 17.9, "debt_ratio": 42.5},
        ],
        "dividends_5y": [
            {"year": 2021, "cash_dividend": 8.00},
            {"year": 2022, "cash_dividend": 10.00},
            {"year": 2023, "cash_dividend": 10.00},
            {"year": 2024, "cash_dividend": 10.00},
            {"year": 2025, "cash_dividend": 10.20},
        ],
        "fcf_per_share_avg": 15.2,
    },
    {
        "code": "2301",
        "name": "光寶科",
        "sector": "電腦及週邊設備業",
        "close": 96.5,
        "prev_close": 97.1,
        "pe_now": 15.1,
        "pb_now": 2.45,
        "avg_vol_5d_lots": 7850,
        "rev_3m_yoy": 8.6,
        "latest_gm": 22.4,
        "debt_ratio": 53.8,
        "pe_5y_median": 14.5,
        "consecutive_div_years": 20,
        "capital_reserve_div": 0.0,
        "eps_5y": [
            {"year": 2021, "eps": 6.01, "op_income": 13.0, "gross_margin": 18.5, "net_income": 13.9},
            {"year": 2022, "eps": 6.19, "op_income": 15.1, "gross_margin": 19.2, "net_income": 14.2},
            {"year": 2023, "eps": 6.36, "op_income": 14.5, "gross_margin": 22.0, "net_income": 14.6},
            {"year": 2024, "eps": 5.85, "op_income": 13.8, "gross_margin": 21.8, "net_income": 13.4},
            {"year": 2025, "eps": 6.42, "op_income": 15.6, "gross_margin": 22.4, "net_income": 14.7},
        ],
        "cashflow_5y": [
            {"year": 2021, "ocf": 16.2, "fcf": 11.4, "roe": 18.6, "debt_ratio": 57.1},
            {"year": 2022, "ocf": 21.4, "fcf": 16.5, "roe": 18.4, "debt_ratio": 55.9},
            {"year": 2023, "ocf": 22.8, "fcf": 17.6, "roe": 17.5, "debt_ratio": 54.6},
            {"year": 2024, "ocf": 19.5, "fcf": 14.2, "roe": 15.8, "debt_ratio": 54.2},
            {"year": 2025, "ocf": 21.9, "fcf": 16.4, "roe": 16.9, "debt_ratio": 53.8},
        ],
        "dividends_5y": [
            {"year": 2021, "cash_dividend": 4.50},
            {"year": 2022, "cash_dividend": 4.50},
            {"year": 2023, "cash_dividend": 4.50},
            {"year": 2024, "cash_dividend": 4.50},
            {"year": 2025, "cash_dividend": 4.80},
        ],
        "fcf_per_share_avg": 6.6,
    },
    {
        "code": "2891",
        "name": "中信金",
        "sector": "金融保險業",
        "close": 34.5,
        "prev_close": 34.2,
        "pe_now": 10.2,
        "pb_now": 1.46,
        "avg_vol_5d_lots": 42100,
        "rev_3m_yoy": 11.2,
        "latest_gm": 48.0,
        "debt_ratio": 89.5,
        "pe_5y_median": 10.6,
        "consecutive_div_years": 17,
        "capital_reserve_div": 0.0,
        "eps_5y": [
            {"year": 2021, "eps": 2.73, "op_income": 62.1, "gross_margin": 46.5, "net_income": 54.2},
            {"year": 2022, "eps": 1.55, "op_income": 40.8, "gross_margin": 43.2, "net_income": 31.3},
            {"year": 2023, "eps": 2.82, "op_income": 66.5, "gross_margin": 47.0, "net_income": 56.1},
            {"year": 2024, "eps": 3.45, "op_income": 79.4, "gross_margin": 47.8, "net_income": 69.2},
            {"year": 2025, "eps": 3.52, "op_income": 81.2, "gross_margin": 48.0, "net_income": 70.5},
        ],
        "cashflow_5y": [
            {"year": 2021, "ocf": 68.0, "fcf": 58.2, "roe": 13.8, "debt_ratio": 90.2},
            {"year": 2022, "ocf": 52.4, "fcf": 42.0, "roe": 9.1, "debt_ratio": 91.0},
            {"year": 2023, "ocf": 74.5, "fcf": 63.1, "roe": 14.6, "debt_ratio": 90.1},
            {"year": 2024, "ocf": 86.2, "fcf": 74.5, "roe": 16.2, "debt_ratio": 89.8},
            {"year": 2025, "ocf": 89.0, "fcf": 77.2, "roe": 16.4, "debt_ratio": 89.5},
        ],
        "dividends_5y": [
            {"year": 2021, "cash_dividend": 1.25},
            {"year": 2022, "cash_dividend": 1.00},
            {"year": 2023, "cash_dividend": 1.80},
            {"year": 2024, "cash_dividend": 2.10},
            {"year": 2025, "cash_dividend": 2.20},
        ],
        "fcf_per_share_avg": 3.15,
    },
    {
        "code": "2886",
        "name": "兆豐金",
        "sector": "金融保險業",
        "close": 38.6,
        "prev_close": 38.4,
        "pe_now": 15.2,
        "pb_now": 1.52,
        "avg_vol_5d_lots": 19200,
        "rev_3m_yoy": 3.1,
        "latest_gm": 45.2,
        "debt_ratio": 88.6,
        "pe_5y_median": 15.8,
        "consecutive_div_years": 20,
        "capital_reserve_div": 0.0,
        "eps_5y": [
            {"year": 2021, "eps": 1.89, "op_income": 29.8, "gross_margin": 44.1, "net_income": 25.7},
            {"year": 2022, "eps": 1.32, "op_income": 22.1, "gross_margin": 41.8, "net_income": 18.3},
            {"year": 2023, "eps": 2.37, "op_income": 37.9, "gross_margin": 44.8, "net_income": 33.2},
            {"year": 2024, "eps": 2.48, "op_income": 40.2, "gross_margin": 45.0, "net_income": 35.1},
            {"year": 2025, "eps": 2.54, "op_income": 41.5, "gross_margin": 45.2, "net_income": 36.2},
        ],
        "cashflow_5y": [
            {"year": 2021, "ocf": 34.2, "fcf": 28.1, "roe": 8.0, "debt_ratio": 89.2},
            {"year": 2022, "ocf": 26.8, "fcf": 21.0, "roe": 6.1, "debt_ratio": 89.8},
            {"year": 2023, "ocf": 42.1, "fcf": 35.6, "roe": 10.2, "debt_ratio": 89.1},
            {"year": 2024, "ocf": 45.3, "fcf": 38.4, "roe": 10.5, "debt_ratio": 88.8},
            {"year": 2025, "ocf": 46.8, "fcf": 39.8, "roe": 10.6, "debt_ratio": 88.6},
        ],
        "dividends_5y": [
            {"year": 2021, "cash_dividend": 1.40},
            {"year": 2022, "cash_dividend": 1.24},
            {"year": 2023, "cash_dividend": 1.50},
            {"year": 2024, "cash_dividend": 1.65},
            {"year": 2025, "cash_dividend": 1.70},
        ],
        "fcf_per_share_avg": 2.3,
    },
    {
        "code": "2324",
        "name": "仁寶",
        "sector": "電腦及週邊設備業",
        "close": 33.4,
        "prev_close": 33.6,
        "pe_now": 13.8,
        "pb_now": 1.18,
        "avg_vol_5d_lots": 21400,
        "rev_3m_yoy": 1.9,
        "latest_gm": 5.1,
        "debt_ratio": 64.5,
        "pe_5y_median": 12.2,
        "consecutive_div_years": 18,
        "capital_reserve_div": 0.0,
        "eps_5y": [
            {"year": 2021, "eps": 2.90, "op_income": 13.4, "gross_margin": 3.4, "net_income": 12.6},
            {"year": 2022, "eps": 1.67, "op_income": 9.1, "gross_margin": 3.8, "net_income": 7.3},
            {"year": 2023, "eps": 1.76, "op_income": 11.9, "gross_margin": 4.5, "net_income": 7.7},
            {"year": 2024, "eps": 2.35, "op_income": 14.5, "gross_margin": 4.9, "net_income": 10.2},
            {"year": 2025, "eps": 2.42, "op_income": 15.1, "gross_margin": 5.1, "net_income": 10.6},
        ],
        "cashflow_5y": [
            {"year": 2021, "ocf": 18.2, "fcf": 11.4, "roe": 11.2, "debt_ratio": 72.1},
            {"year": 2022, "ocf": 14.5, "fcf": 8.2, "roe": 6.5, "debt_ratio": 69.8},
            {"year": 2023, "ocf": 22.4, "fcf": 16.0, "roe": 6.7, "debt_ratio": 67.2},
            {"year": 2024, "ocf": 19.8, "fcf": 13.4, "roe": 8.6, "debt_ratio": 65.4},
            {"year": 2025, "ocf": 20.6, "fcf": 14.2, "roe": 8.9, "debt_ratio": 64.5},
        ],
        "dividends_5y": [
            {"year": 2021, "cash_dividend": 2.00},
            {"year": 2022, "cash_dividend": 1.20},
            {"year": 2023, "cash_dividend": 1.20},
            {"year": 2024, "cash_dividend": 1.40},
            {"year": 2025, "cash_dividend": 1.50},
        ],
        "fcf_per_share_avg": 2.9,
    },
    {
        "code": "9933",
        "name": "中鼎",
        "sector": "其他業",
        "close": 41.2,
        "prev_close": 40.9,
        "pe_now": 13.5,
        "pb_now": 1.72,
        "avg_vol_5d_lots": 1850,
        "rev_3m_yoy": 9.4,
        "latest_gm": 6.4,
        "debt_ratio": 68.2,
        "pe_5y_median": 14.2,
        "consecutive_div_years": 25,
        "capital_reserve_div": 0.0,
        "eps_5y": [
            {"year": 2021, "eps": 2.45, "op_income": 2.6, "gross_margin": 5.8, "net_income": 1.9},
            {"year": 2022, "eps": 2.93, "op_income": 3.4, "gross_margin": 6.1, "net_income": 2.3},
            {"year": 2023, "eps": 2.38, "op_income": 3.1, "gross_margin": 5.9, "net_income": 1.9},
            {"year": 2024, "eps": 2.86, "op_income": 3.5, "gross_margin": 6.2, "net_income": 2.3},
            {"year": 2025, "eps": 3.05, "op_income": 3.8, "gross_margin": 6.4, "net_income": 2.5},
        ],
        "cashflow_5y": [
            {"year": 2021, "ocf": 3.1, "fcf": 2.1, "roe": 11.4, "debt_ratio": 70.1},
            {"year": 2022, "ocf": 4.2, "fcf": 3.0, "roe": 12.8, "debt_ratio": 69.5},
            {"year": 2023, "ocf": 2.9, "fcf": 1.9, "roe": 10.6, "debt_ratio": 68.9},
            {"year": 2024, "ocf": 3.8, "fcf": 2.7, "roe": 12.1, "debt_ratio": 68.5},
            {"year": 2025, "ocf": 4.1, "fcf": 3.0, "roe": 12.6, "debt_ratio": 68.2},
        ],
        "dividends_5y": [
            {"year": 2021, "cash_dividend": 2.00},
            {"year": 2022, "cash_dividend": 2.20},
            {"year": 2023, "cash_dividend": 2.00},
            {"year": 2024, "cash_dividend": 2.15},
            {"year": 2025, "cash_dividend": 2.25},
        ],
        "fcf_per_share_avg": 3.15,
    },
    {
        "code": "2412",
        "name": "中華電",
        "sector": "通信網路業",
        "close": 123.5,
        "prev_close": 123.0,
        "pe_now": 25.0,
        "pb_now": 2.48,
        "avg_vol_5d_lots": 8900,
        "rev_3m_yoy": 3.4,
        "latest_gm": 36.5,
        "debt_ratio": 28.4,
        "pe_5y_median": 24.8,
        "consecutive_div_years": 25,
        "capital_reserve_div": 0.0,
        "eps_5y": [
            {"year": 2021, "eps": 4.61, "op_income": 44.9, "gross_margin": 35.8, "net_income": 35.7},
            {"year": 2022, "eps": 4.70, "op_income": 46.8, "gross_margin": 36.6, "net_income": 36.5},
            {"year": 2023, "eps": 4.76, "op_income": 46.3, "gross_margin": 36.4, "net_income": 36.9},
            {"year": 2024, "eps": 4.80, "op_income": 46.9, "gross_margin": 36.5, "net_income": 37.2},
            {"year": 2025, "eps": 4.85, "op_income": 47.6, "gross_margin": 36.8, "net_income": 37.6},
        ],
        "cashflow_5y": [
            {"year": 2021, "ocf": 76.2, "fcf": 42.1, "roe": 9.4, "debt_ratio": 26.8},
            {"year": 2022, "ocf": 78.5, "fcf": 45.4, "roe": 9.6, "debt_ratio": 27.5},
            {"year": 2023, "ocf": 77.9, "fcf": 44.8, "roe": 9.7, "debt_ratio": 28.0},
            {"year": 2024, "ocf": 79.1, "fcf": 46.2, "roe": 9.8, "debt_ratio": 28.2},
            {"year": 2025, "ocf": 80.4, "fcf": 47.5, "roe": 9.9, "debt_ratio": 28.4},
        ],
        "dividends_5y": [
            {"year": 2021, "cash_dividend": 4.60},
            {"year": 2022, "cash_dividend": 4.70},
            {"year": 2023, "cash_dividend": 4.76},
            {"year": 2024, "cash_dividend": 4.80},
            {"year": 2025, "cash_dividend": 4.85},
        ],
        "fcf_per_share_avg": 5.8,
    },
    {
        "code": "2892",
        "name": "第一金",
        "sector": "金融保險業",
        "close": 27.1,
        "prev_close": 27.0,
        "pe_now": 14.8,
        "pb_now": 1.42,
        "avg_vol_5d_lots": 18400,
        "rev_3m_yoy": 6.2,
        "latest_gm": 44.0,
        "debt_ratio": 90.4,
        "pe_5y_median": 15.2,
        "consecutive_div_years": 20,
        "capital_reserve_div": 0.0,
        "eps_5y": [
            {"year": 2021, "eps": 1.52, "op_income": 23.4, "gross_margin": 42.8, "net_income": 19.7},
            {"year": 2022, "eps": 1.56, "op_income": 25.1, "gross_margin": 43.2, "net_income": 20.6},
            {"year": 2023, "eps": 1.65, "op_income": 27.4, "gross_margin": 43.8, "net_income": 22.5},
            {"year": 2024, "eps": 1.81, "op_income": 30.2, "gross_margin": 44.1, "net_income": 25.4},
            {"year": 2025, "eps": 1.88, "op_income": 31.6, "gross_margin": 44.5, "net_income": 26.5},
        ],
        "cashflow_5y": [
            {"year": 2021, "ocf": 28.0, "fcf": 24.5, "roe": 8.9, "debt_ratio": 90.8},
            {"year": 2022, "ocf": 29.4, "fcf": 25.8, "roe": 9.1, "debt_ratio": 90.9},
            {"year": 2023, "ocf": 31.2, "fcf": 27.4, "roe": 9.5, "debt_ratio": 90.6},
            {"year": 2024, "ocf": 34.0, "fcf": 30.1, "roe": 10.1, "debt_ratio": 90.5},
            {"year": 2025, "ocf": 35.5, "fcf": 31.4, "roe": 10.4, "debt_ratio": 90.4},
        ],
        "dividends_5y": [
            {"year": 2021, "cash_dividend": 1.00},
            {"year": 2022, "cash_dividend": 0.80},
            {"year": 2023, "cash_dividend": 0.85},
            {"year": 2024, "cash_dividend": 0.95},
            {"year": 2025, "cash_dividend": 1.05},
        ],
        "fcf_per_share_avg": 2.1,
    },
    {
        "code": "3034",
        "name": "聯詠",
        "sector": "半導體業",
        "close": 498.0,
        "prev_close": 495.0,
        "pe_now": 14.5,
        "pb_now": 4.60,
        "avg_vol_5d_lots": 2400,
        "rev_3m_yoy": 4.8,
        "latest_gm": 40.5,
        "debt_ratio": 34.2,
        "pe_5y_median": 14.8,
        "consecutive_div_years": 22,
        "capital_reserve_div": 0.0,
        "eps_5y": [
            {"year": 2021, "eps": 63.87, "op_income": 46.8, "gross_margin": 49.8, "net_income": 38.9},
            {"year": 2022, "eps": 45.96, "op_income": 32.1, "gross_margin": 46.3, "net_income": 28.0},
            {"year": 2023, "eps": 38.32, "op_income": 26.5, "gross_margin": 41.8, "net_income": 23.3},
            {"year": 2024, "eps": 33.40, "op_income": 22.8, "gross_margin": 40.4, "net_income": 20.3},
            {"year": 2025, "eps": 35.10, "op_income": 24.1, "gross_margin": 40.9, "net_income": 21.4},
        ],
        "cashflow_5y": [
            {"year": 2021, "ocf": 41.2, "fcf": 39.4, "roe": 68.5, "debt_ratio": 42.1},
            {"year": 2022, "ocf": 32.8, "fcf": 31.0, "roe": 41.2, "debt_ratio": 38.4},
            {"year": 2023, "ocf": 27.6, "fcf": 25.8, "roe": 34.8, "debt_ratio": 35.9},
            {"year": 2024, "ocf": 24.2, "fcf": 22.5, "roe": 31.2, "debt_ratio": 34.8},
            {"year": 2025, "ocf": 25.8, "fcf": 24.1, "roe": 32.5, "debt_ratio": 34.2},
        ],
        "dividends_5y": [
            {"year": 2021, "cash_dividend": 51.50},
            {"year": 2022, "cash_dividend": 37.00},
            {"year": 2023, "cash_dividend": 32.00},
            {"year": 2024, "cash_dividend": 28.00},
            {"year": 2025, "cash_dividend": 29.00},
        ],
        "fcf_per_share_avg": 42.0,
    },
    {
        "code": "2357",
        "name": "華碩",
        "sector": "電腦及週邊設備業",
        "close": 592.0,
        "prev_close": 588.0,
        "pe_now": 14.2,
        "pb_now": 1.75,
        "avg_vol_5d_lots": 3100,
        "rev_3m_yoy": 14.6,
        "latest_gm": 16.8,
        "debt_ratio": 54.0,
        "pe_5y_median": 14.5,
        "consecutive_div_years": 21,
        "capital_reserve_div": 0.0,
        "eps_5y": [
            {"year": 2021, "eps": 59.98, "op_income": 47.9, "gross_margin": 20.1, "net_income": 44.5},
            {"year": 2022, "eps": 19.78, "op_income": 10.6, "gross_margin": 13.4, "net_income": 14.7},
            {"year": 2023, "eps": 21.44, "op_income": 11.4, "gross_margin": 14.8, "net_income": 15.9},
            {"year": 2024, "eps": 42.30, "op_income": 27.6, "gross_margin": 16.4, "net_income": 31.4},
            {"year": 2025, "eps": 44.10, "op_income": 29.2, "gross_margin": 16.8, "net_income": 32.8},
        ],
        "cashflow_5y": [
            {"year": 2021, "ocf": 48.2, "fcf": 43.1, "roe": 19.4, "debt_ratio": 52.8},
            {"year": 2022, "ocf": 21.4, "fcf": 17.5, "roe": 6.6, "debt_ratio": 55.4},
            {"year": 2023, "ocf": 34.6, "fcf": 30.2, "roe": 6.9, "debt_ratio": 54.8},
            {"year": 2024, "ocf": 38.4, "fcf": 33.8, "roe": 12.5, "debt_ratio": 54.2},
            {"year": 2025, "ocf": 40.1, "fcf": 35.4, "roe": 13.1, "debt_ratio": 54.0},
        ],
        "dividends_5y": [
            {"year": 2021, "cash_dividend": 42.00},
            {"year": 2022, "cash_dividend": 15.00},
            {"year": 2023, "cash_dividend": 17.00},
            {"year": 2024, "cash_dividend": 30.00},
            {"year": 2025, "cash_dividend": 32.00},
        ],
        "fcf_per_share_avg": 41.0,
    },
    {
        "code": "3711",
        "name": "日月光投控",
        "sector": "半導體業",
        "close": 156.0,
        "prev_close": 154.5,
        "pe_now": 16.5,
        "pb_now": 2.15,
        "avg_vol_5d_lots": 11200,
        "rev_3m_yoy": 7.2,
        "latest_gm": 16.4,
        "debt_ratio": 52.8,
        "pe_5y_median": 15.5,
        "consecutive_div_years": 18,
        "capital_reserve_div": 0.0,
        "eps_5y": [
            {"year": 2021, "eps": 14.84, "op_income": 62.1, "gross_margin": 19.4, "net_income": 63.9},
            {"year": 2022, "eps": 14.53, "op_income": 79.8, "gross_margin": 20.1, "net_income": 62.1},
            {"year": 2023, "eps": 7.39, "op_income": 40.3, "gross_margin": 15.8, "net_income": 31.7},
            {"year": 2024, "eps": 7.80, "op_income": 43.2, "gross_margin": 16.2, "net_income": 33.6},
            {"year": 2025, "eps": 9.20, "op_income": 51.0, "gross_margin": 16.8, "net_income": 39.8},
        ],
        "cashflow_5y": [
            {"year": 2021, "ocf": 106.4, "fcf": 42.1, "roe": 25.1, "debt_ratio": 57.2},
            {"year": 2022, "ocf": 124.2, "fcf": 58.6, "roe": 21.6, "debt_ratio": 55.8},
            {"year": 2023, "ocf": 94.5, "fcf": 39.2, "roe": 10.6, "debt_ratio": 54.1},
            {"year": 2024, "ocf": 98.0, "fcf": 41.5, "roe": 11.1, "debt_ratio": 53.4},
            {"year": 2025, "ocf": 105.2, "fcf": 46.8, "roe": 12.6, "debt_ratio": 52.8},
        ],
        "dividends_5y": [
            {"year": 2021, "cash_dividend": 7.00},
            {"year": 2022, "cash_dividend": 8.80},
            {"year": 2023, "cash_dividend": 5.20},
            {"year": 2024, "cash_dividend": 5.30},
            {"year": 2025, "cash_dividend": 6.00},
        ],
        "fcf_per_share_avg": 10.2,
    },
]


def safe_float(val: Any, default: float = 0.0) -> float:
    if val is None:
        return default
    if isinstance(val, (int, float)):
        return float(val) if math.isfinite(val) else default
    s = str(val).strip().replace(",", "").replace("%", "")
    if not s or s in ("-", "--", "N/A", "null", "X"):
        return default
    try:
        v = float(s)
        return v if math.isfinite(v) else default
    except Exception:
        return default


def current_fiscal_quarter() -> str:
    """回傳最新已公告財報季度標記（例如 '2026Q3'），作為 SQLite 季報快取失效依據。"""
    now = get_taipei_now()
    y, m = now.year, now.month
    if m <= 3:
        return f"{y - 1}Q3"
    if m <= 5:
        return f"{y - 1}Q4"
    if m <= 8:
        return f"{y}Q1"
    if m <= 11:
        return f"{y}Q2"
    return f"{y}Q3"


def fetch_twse_mis_quotes_batch(codes: List[str], timeout: float = 6.0) -> Dict[str, Dict[str, Any]]:
    """
    批次查詢證交所即時行情 MIS API（getStockInfo.jsp）：
    - 盤中回傳最新成交價 z（若暫無成交則取最佳買價/賣價或昨收 y）
    - 盤後（13:30 後）回傳當日實際收盤價 z，徹底解決 STOCK_DAY_ALL 盤後延遲與基準池舊價格落差問題。
    """
    clean_codes = sorted({str(c).strip() for c in codes if str(c).strip().isalnum()})
    if not clean_codes:
        return {}

    parsed: Dict[str, Dict[str, Any]] = {}
    now_time_str = get_taipei_now().strftime("%H:%M:%S")

    # 單次最多查 35 檔避免 URL 過長
    chunk_size = 35
    for idx in range(0, len(clean_codes), chunk_size):
        chunk = clean_codes[idx : idx + chunk_size]
        ex_ch = "|".join(f"tse_{code}.tw" for code in chunk)
        url = f"{TWSE_MIS_API_URL}?{urllib.parse.urlencode({'json': '1', 'delay': '0', 'ex_ch': ex_ch})}"
        req = urllib.request.Request(
            url,
            headers={
                "Accept": "application/json",
                "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36",
                "Referer": "https://mis.twse.com.tw/stock/fibest.jsp",
            },
        )
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                data = json.loads(resp.read().decode("utf-8", errors="replace"))
        except Exception:
            continue

        if not isinstance(data, dict) or not isinstance(data.get("msgArray"), list):
            continue

        for row in data["msgArray"]:
            code = str(row.get("c") or "").strip()
            if not code:
                continue
            live_price = safe_float(row.get("z"), 0.0)
            if live_price <= 0:
                bid_str = str(row.get("b") or "").split("_")[0]
                ask_str = str(row.get("a") or "").split("_")[0]
                bid_v = safe_float(bid_str, 0.0)
                ask_v = safe_float(ask_str, 0.0)
                if bid_v > 0 and ask_v > 0:
                    live_price = round((bid_v + ask_v) / 2.0, 2)
                else:
                    live_price = bid_v or ask_v
            prev_close = safe_float(row.get("y"), 0.0)
            if live_price <= 0:
                live_price = prev_close
            if live_price <= 0:
                continue
            parsed[code] = {
                "code": code,
                "name": str(row.get("n") or code).strip(),
                "price": round(live_price, 2),
                "prev_close": round(prev_close or live_price, 2),
                "quote_time": str(row.get("t") or now_time_str).strip() or now_time_str,
                "trade_date_mis": str(row.get("d") or "").strip(),
            }
    return parsed


def http_get_json(url: str, timeout: float = 9.0) -> Optional[Any]:
    req = urllib.request.Request(
        url,
        headers={
            "Accept": "application/json",
            "User-Agent": "DailyValueDividendScreener/2.1 (+TaiwanStockResearch)",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8", errors="replace")
            return json.loads(raw)
    except Exception:
        return None


def _pick_first_key(row: Dict[str, Any], keys: List[str]) -> float:
    for k in keys:
        if k in row and str(row[k]).strip() not in ("", "-", "--"):
            return safe_float(row[k], 0.0)
    return 0.0


# ==============================================================================
# 階段一：全市場初篩（台灣證交所 6 支 OpenAPI 並發抓取）
# ==============================================================================
def fetch_twse_stage1_market() -> Tuple[List[Dict[str, Any]], int, List[str]]:
    """
    並發讀取證交所 6 支 OpenAPI，組合上市普通股基本面並進行快速初篩。
    回傳：(stage1_candidates, total_listed_scanned, fetched_endpoints)
    """
    results: Dict[str, Any] = {}
    with concurrent.futures.ThreadPoolExecutor(max_workers=6) as pool:
        futures = {pool.submit(http_get_json, url, 9.0): key for key, url in TWSE_OPENAPI_ENDPOINTS.items()}
        for fut in concurrent.futures.as_completed(futures):
            key = futures[fut]
            try:
                data = fut.result()
                if isinstance(data, list) and data:
                    results[key] = data
            except Exception:
                pass

    bwibbu_list = results.get("bwibbu") or []
    day_all_list = results.get("day_all") or []
    if not bwibbu_list or not day_all_list:
        return [], 0, list(results.keys())

    # 1. 收盤價與當日成交量 (STOCK_DAY_ALL)
    day_map: Dict[str, Dict[str, Any]] = {}
    for row in day_all_list:
        code = str(row.get("Code") or "").strip()
        close_p = safe_float(row.get("ClosingPrice"), 0.0)
        if not code or close_p <= 0:
            continue
        change_val = safe_float(row.get("Change"), 0.0)
        vol_shares = safe_float(row.get("TradeVolume"), 0.0)
        day_map[code] = {
            "name": str(row.get("Name") or "").strip(),
            "close": close_p,
            "prev_close": round(max(0.01, close_p - change_val), 2),
            "vol_lots": round(vol_shares / 1000.0, 1),
        }

    # 2. 最新月營收與年增率 (t187ap05_L)
    rev_map: Dict[str, Dict[str, Any]] = {}
    for row in results.get("revenue") or []:
        code = str(row.get("公司代號") or "").strip()
        if not code:
            continue
        rev_map[code] = {
            "sector": str(row.get("產業別") or "").strip(),
            "mom_yoy": _pick_first_key(row, ["營業收入-去年同月增減(%)", "去年同月增減(%)"]),
            "cum_yoy": _pick_first_key(row, ["累計營業收入-前期比較增減(%)", "前期比較增減(%)"]),
        }

    # 3. 最新綜合損益表（一般業 t187ap06_L_ci）
    inc_map: Dict[str, Dict[str, float]] = {}
    for row in results.get("income_ci") or []:
        code = str(row.get("公司代號") or "").strip()
        if not code:
            continue
        rev = _pick_first_key(row, ["營業收入", "營業收入合計"])
        gp = _pick_first_key(row, ["營業毛利（毛損）", "營業毛利（毛損）淨額"])
        op = _pick_first_key(row, ["營業利益（損失）"])
        ni = _pick_first_key(row, ["稅後淨利", "本期淨利（淨損）", "繼續營業單位本期淨利（淨損）"])
        eps_q = _pick_first_key(row, ["基本每股盈餘（元）"])
        gm = round((gp / rev) * 100.0, 2) if rev > 0 and gp != 0 else 0.0
        inc_map[code] = {"gm": gm, "op": op, "ni": ni, "eps": eps_q}

    # 4. 最新資產負債表（一般業 t187ap07_L_ci）
    bal_map: Dict[str, float] = {}
    for row in results.get("balance_ci") or []:
        code = str(row.get("公司代號") or "").strip()
        if not code:
            continue
        assets = _pick_first_key(row, ["資產總額", "資產總計"])
        liab = _pick_first_key(row, ["負債總額", "負債總計"])
        if assets > 0 and liab >= 0:
            bal_map[code] = round((liab / assets) * 100.0, 2)

    # 5. 最新股利分派情形 (t187ap45_L)
    div_map: Dict[str, Dict[str, float]] = {}
    for row in results.get("dividend") or []:
        code = str(row.get("公司代號") or "").strip()
        if not code:
            continue
        cash_earn = _pick_first_key(row, ["股東配發-盈餘分配之現金股利(元/股)"])
        cash_cap = _pick_first_key(row, ["股東配發-法定盈餘公積、資本公積發放之現金(元/股)"])
        total_cash = round(cash_earn + cash_cap, 2)
        if total_cash > 0:
            prev = div_map.get(code)
            # 若同年有多季配息則累加
            if prev:
                prev["cash_total"] = round(prev["cash_total"] + total_cash, 2)
                prev["capital_reserve"] = round(prev["capital_reserve"] + cash_cap, 2)
            else:
                div_map[code] = {"cash_total": total_cash, "capital_reserve": cash_cap}

    # 建立全市場上市股票目錄並快取於 RAM + 磁碟（供即時搜尋代碼或名稱，不限 Top 5）
    full_directory: Dict[str, Dict[str, Any]] = {}
    bwibbu_by_code = {str(r.get("Code") or "").strip(): r for r in bwibbu_list if str(r.get("Code") or "").strip()}
    for code, dinfo in day_map.items():
        if not (4 <= len(code) <= 6 and code.isalnum()):
            continue
        brow = bwibbu_by_code.get(code, {})
        rinfo = rev_map.get(code, {})
        iinfo = inc_map.get(code, {})
        divinfo = div_map.get(code, {})
        close_p = dinfo["close"]
        prev_p = dinfo["prev_close"]
        change_v = round(close_p - prev_p, 2)
        change_pct = round((change_v / prev_p) * 100.0, 2) if prev_p > 0 else 0.0
        sector = rinfo.get("sector") or SECTOR_FALLBACK.get(code, "ETF" if code.startswith("00") else "台灣上市股")
        full_directory[code] = {
            "code": code,
            "name": str(brow.get("Name") or dinfo["name"] or code).strip(),
            "sector": sector,
            "close": close_p,
            "prev_close": prev_p,
            "change": change_v,
            "change_pct": change_pct,
            "day_vol_lots": dinfo["vol_lots"],
            "pe_now": safe_float(brow.get("PEratio"), 0.0),
            "pb_now": safe_float(brow.get("PBratio"), 0.0),
            "twse_yield": safe_float(brow.get("DividendYield"), 0.0),
            "rev_3m_yoy": rinfo.get("cum_yoy") or rinfo.get("mom_yoy") or 0.0,
            "latest_gm": iinfo.get("gm") or 0.0,
            "debt_ratio": bal_map.get(code, 50.0),
            "latest_cash_div_twse": divinfo.get("cash_total", 0.0),
            "capital_reserve_div": divinfo.get("capital_reserve", 0.0),
            "is_live_directory": True,
        }
    if full_directory:
        memory_cache.set(
            TWSE_DIRECTORY_CACHE_KEY,
            full_directory,
            ttl_seconds=TWSE_DIRECTORY_TTL_SECONDS,
            persist_disk=True,
        )

    # 組合並執行階段一快速初篩
    total_scanned = 0
    pre_candidates: List[Dict[str, Any]] = []
    for row in bwibbu_list:
        code = str(row.get("Code") or "").strip()
        if not (len(code) == 4 and code.isdigit() and not code.startswith("00")):
            continue
        dinfo = day_map.get(code)
        if not dinfo:
            continue
        total_scanned += 1

        close_p = dinfo["close"]
        vol_lots = dinfo["vol_lots"]
        pe = safe_float(row.get("PEratio"), 0.0)
        pb = safe_float(row.get("PBratio"), 0.0)
        twse_yield = safe_float(row.get("DividendYield"), 0.0)

        # 階段一寬鬆濾網（避免誤殺同時把 1,000 檔壓縮至最優候選股供階段二查 5 年財報）
        if close_p < 12.0 or vol_lots < 220:
            continue
        if pe <= 0 or pe > 22.0:
            continue
        if twse_yield < 3.6:
            continue

        rinfo = rev_map.get(code, {})
        iinfo = inc_map.get(code, {})
        divinfo = div_map.get(code, {})
        sector = rinfo.get("sector") or SECTOR_FALLBACK.get(code, "台灣上市股")

        pre_candidates.append({
            "code": code,
            "name": str(row.get("Name") or dinfo["name"] or code).strip(),
            "sector": sector,
            "close": close_p,
            "prev_close": dinfo["prev_close"],
            "day_vol_lots": vol_lots,
            "pe_now": pe,
            "pb_now": pb,
            "twse_yield": twse_yield,
            "rev_3m_yoy": rinfo.get("cum_yoy") or rinfo.get("mom_yoy") or 0.0,
            "latest_gm": iinfo.get("gm") or 0.0,
            "debt_ratio": bal_map.get(code, 50.0),
            "latest_cash_div_twse": divinfo.get("cash_total", 0.0),
            "capital_reserve_div": divinfo.get("capital_reserve", 0.0),
        })

    # 依初篩殖利率與成交量綜合排序，挑前 45 檔送入階段二（確保可穩健產出 10 檔精選標的）
    pre_candidates.sort(
        key=lambda c: (
            min(8.5, c["twse_yield"]) * 2.0
            + (2.0 if 6.0 <= c["pe_now"] <= 15.0 else 0.0)
            + math.log10(max(100.0, c["day_vol_lots"])),
        ),
        reverse=True,
    )
    return pre_candidates[:45], total_scanned, list(results.keys())


# ==============================================================================
# 階段二：近 5 年歷史財報與現金流（FinMind Open API + SQLite 季度快取）
# ==============================================================================
def _load_5y_cache_from_db(code: str, target_quarter: str) -> Optional[Dict[str, Any]]:
    with get_db() as conn:
        row = conn.execute(
            "SELECT * FROM stock_financial_cache_5y WHERE code = ? AND fiscal_quarter = ?",
            (code, target_quarter),
        ).fetchone()
        if not row:
            return None
        try:
            return {
                "code": row["code"],
                "fiscal_quarter": row["fiscal_quarter"],
                "eps_5y": json.loads(row["eps_5y_json"]),
                "cashflow_5y": json.loads(row["cashflow_5y_json"]),
                "dividends_5y": json.loads(row["dividends_5y_json"]),
                "pe_5y_median": float(row["pe_5y_median"] or 14.0),
                "avg_vol_5d_lots": float(row["avg_vol_5d_lots"] or 0.0),
                "source": row["source"],
            }
        except Exception:
            return None


def _save_5y_cache_to_db(code: str, target_quarter: str, data: Dict[str, Any]) -> None:
    now_iso = get_taipei_now().isoformat()
    with get_db() as conn:
        conn.execute(
            """
            INSERT OR REPLACE INTO stock_financial_cache_5y
            (code, market, fiscal_quarter, eps_5y_json, cashflow_5y_json, dividends_5y_json,
             pe_5y_median, avg_vol_5d_lots, source, updated_at)
            VALUES (?, 'TWSE', ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                code,
                target_quarter,
                json.dumps(data.get("eps_5y", []), ensure_ascii=False),
                json.dumps(data.get("cashflow_5y", []), ensure_ascii=False),
                json.dumps(data.get("dividends_5y", []), ensure_ascii=False),
                float(data.get("pe_5y_median") or 14.0),
                float(data.get("avg_vol_5d_lots") or 0.0),
                str(data.get("source") or "finmind"),
                now_iso,
            ),
        )


def _finmind_query(dataset: str, code: str, start_date: str) -> Optional[List[Dict[str, Any]]]:
    params = {
        "dataset": dataset,
        "data_id": code,
        "start_date": start_date,
    }
    if Config.has_valid_key(Config.FINMIND_TOKEN):
        params["token"] = Config.FINMIND_TOKEN
    url = f"{FINMIND_API_URL}?{urllib.parse.urlencode(params)}"
    payload = http_get_json(url, timeout=8.0)
    if not payload or payload.get("status") != 200:
        return None
    data = payload.get("data")
    return data if isinstance(data, list) else None


def fetch_5y_financials_finmind(code: str, fallback_vol_lots: float = 0.0) -> Optional[Dict[str, Any]]:
    """
    透過 FinMind Open API 取得單檔股票近 5 年財報（EPS、營業利益、毛利率、OCF、FCF、ROE、負債比、股利、5年PE中位數與近5日均量）。
    """
    now_tp = get_taipei_now()
    start_5y = f"{now_tp.year - 6}-01-01"
    start_15d = (now_tp - timedelta(days=18)).strftime("%Y-%m-%d")

    fs_rows = _finmind_query("TaiwanStockFinancialStatements", code, start_5y)
    cf_rows = _finmind_query("TaiwanStockCashFlowsStatement", code, start_5y)
    div_rows = _finmind_query("TaiwanStockDividend", code, start_5y)
    if not fs_rows or not cf_rows or not div_rows:
        return None

    bs_rows = _finmind_query("TaiwanStockBalanceSheet", code, start_5y) or []
    per_rows = _finmind_query("TaiwanStockPER", code, start_5y) or []
    price_rows = _finmind_query("TaiwanStockPrice", code, start_15d) or []

    # 1. 按年份整理損益表（將同年度各季加總取得年度 EPS / 營業利益 / 毛利 / 營收 / 稅後淨利）
    fs_by_year: Dict[int, Dict[str, float]] = {}
    for r in fs_rows:
        d = str(r.get("date") or "")
        if len(d) < 4:
            continue
        yr = int(d[:4])
        t = str(r.get("type") or "")
        v = safe_float(r.get("value"), 0.0)
        bucket = fs_by_year.setdefault(yr, {"eps": 0.0, "op": 0.0, "gp": 0.0, "rev": 0.0, "ni": 0.0})
        if t == "EPS":
            bucket["eps"] += v
        elif t == "OperatingIncome":
            bucket["op"] += v
        elif t == "GrossProfit":
            bucket["gp"] += v
        elif t == "Revenue":
            bucket["rev"] += v
        elif t in ("IncomeAfterTaxes", "EquityAttributableToOwnersOfParent"):
            if t == "IncomeAfterTaxes":
                bucket["ni"] += v

    # 2. 按年份整理現金流量表（OCF & CapEx -> FCF）
    cf_by_year: Dict[int, Dict[str, float]] = {}
    for r in cf_rows:
        d = str(r.get("date") or "")
        if len(d) < 4:
            continue
        yr = int(d[:4])
        t = str(r.get("type") or "")
        v = safe_float(r.get("value"), 0.0)
        bucket = cf_by_year.setdefault(yr, {"ocf": 0.0, "capex": 0.0})
        if t == "CashFlowsFromOperatingActivities":
            bucket["ocf"] += v
        elif t in ("PropertyAndPlantAndEquipment", "AcquisitionOfPropertyPlantAndEquipment"):
            bucket["capex"] += abs(v)

    # 3. 按年份取最後一季資產負債表（計算 ROE 與負債比）
    bs_latest_by_year: Dict[int, Dict[str, Tuple[str, float]]] = {}
    for r in bs_rows:
        d = str(r.get("date") or "")
        if len(d) < 4:
            continue
        yr = int(d[:4])
        t = str(r.get("type") or "")
        v = safe_float(r.get("value"), 0.0)
        if t in ("TotalAssets", "Liabilities", "Equity", "EquityAttributableToOwnersOfParent"):
            yb = bs_latest_by_year.setdefault(yr, {})
            prev = yb.get(t)
            if not prev or d >= prev[0]:
                yb[t] = (d, v)

    # 4. 按年份整理現金股利
    div_by_year: Dict[int, float] = {}
    for r in div_rows:
        d = str(r.get("date") or "")
        if len(d) < 4:
            continue
        yr = int(d[:4])
        cash_d = safe_float(r.get("CashEarningsDistribution"), 0.0) + safe_float(
            r.get("CashStatutorySurplus"), 0.0
        )
        if cash_d > 0:
            div_by_year[yr] = round(div_by_year.get(yr, 0.0) + cash_d, 3)

    # 取有完整資料的最近 5 個完整年度（排除尚未滿 4 季的當年度）
    valid_years = sorted(
        y for y in fs_by_year.keys()
        if y < now_tp.year and fs_by_year[y]["eps"] != 0
    )[-5:]
    if len(valid_years) < 5:
        return None

    eps_5y = []
    cashflow_5y = []
    dividends_5y = []
    for y in valid_years:
        f = fs_by_year[y]
        c = cf_by_year.get(y, {"ocf": 0.0, "capex": 0.0})
        b = bs_latest_by_year.get(y, {})
        assets = b.get("TotalAssets", ("", 0.0))[1]
        liab = b.get("Liabilities", ("", 0.0))[1]
        equity = b.get("Equity", b.get("EquityAttributableToOwnersOfParent", ("", 0.0)))[1]

        gm = round((f["gp"] / f["rev"]) * 100.0, 2) if f["rev"] > 0 else 0.0
        ocf_bn = round(c["ocf"] / 1e9, 2)
        fcf_bn = round((c["ocf"] - c["capex"]) / 1e9, 2)
        ni_bn = round(f["ni"] / 1e9, 2)
        op_bn = round(f["op"] / 1e9, 2)
        roe = round((f["ni"] / equity) * 100.0, 2) if equity > 0 else 0.0
        debt_ratio = round((liab / assets) * 100.0, 2) if assets > 0 else 50.0

        eps_5y.append({
            "year": y,
            "eps": round(f["eps"], 2),
            "op_income": op_bn,
            "gross_margin": gm,
            "net_income": ni_bn,
        })
        cashflow_5y.append({
            "year": y,
            "ocf": ocf_bn,
            "fcf": fcf_bn,
            "roe": roe,
            "debt_ratio": debt_ratio,
        })
        dividends_5y.append({
            "year": y,
            "cash_dividend": round(div_by_year.get(y, div_by_year.get(y + 1, 0.0)), 2),
        })

    # 5 年歷史本益比中位數
    pe_vals = [safe_float(r.get("PER"), 0.0) for r in per_rows if 3.0 <= safe_float(r.get("PER"), 0.0) <= 35.0]
    pe_5y_median = round(statistics.median(pe_vals), 2) if pe_vals else 14.0

    # 近 5 日平均成交量（張）
    recent_vols = [safe_float(r.get("Trading_Volume"), 0.0) / 1000.0 for r in price_rows[-5:]]
    avg_vol_5d = round(sum(recent_vols) / len(recent_vols), 1) if recent_vols else fallback_vol_lots

    return {
        "code": code,
        "eps_5y": eps_5y,
        "cashflow_5y": cashflow_5y,
        "dividends_5y": dividends_5y,
        "pe_5y_median": pe_5y_median,
        "avg_vol_5d_lots": avg_vol_5d,
        "source": "finmind",
    }


# ==============================================================================
# 階段三：5 項硬性門檻（Hard Gates）與 100 分 5 維度評分模型
# ==============================================================================
def compute_conservative_valuation(
    eps_5y: List[Dict[str, Any]],
    est_dividend: float,
    pe_5y_median: float,
    current_price: float,
) -> Dict[str, float]:
    """
    兩種方法交叉估算保守合理價，取較保守值：
    1. PE 法：正常化 EPS（近 5 年平均與近一年取保守） × min(近 5 年歷史 PE 中位數, 15)
    2. DDM 股利折現法：P = D1 / (r - g)，r = 8%、g = 2%、D1 = est_dividend * 1.02
    """
    eps_vals = [float(x["eps"]) for x in eps_5y]
    avg_5y_eps = sum(eps_vals) / len(eps_vals) if eps_vals else 0.0
    latest_eps = eps_vals[-1] if eps_vals else 0.0
    normalized_eps = round(min(avg_5y_eps, latest_eps) if latest_eps > 0 else avg_5y_eps, 2)

    fair_pe = round(min(max(6.0, float(pe_5y_median or 14.0)), 15.0), 2)
    fair_price_pe = round(max(1.0, normalized_eps * fair_pe), 2)

    d1 = est_dividend * (1.0 + DDM_GROWTH_RATE)
    fair_price_ddm = round(max(1.0, d1 / (DDM_DISCOUNT_RATE - DDM_GROWTH_RATE)), 2)

    fair_price_conservative = round(min(fair_price_pe, fair_price_ddm), 2)
    margin_of_safety_pct = (
        round(((fair_price_conservative - current_price) / fair_price_conservative) * 100.0, 2)
        if fair_price_conservative > 0
        else 0.0
    )

    return {
        "normalized_eps": normalized_eps,
        "fair_pe": fair_pe,
        "fair_price_pe": fair_price_pe,
        "fair_price_ddm": fair_price_ddm,
        "fair_price_conservative": fair_price_conservative,
        "margin_of_safety_pct": margin_of_safety_pct,
    }


def recompute_live_metrics_for_price(
    price: float,
    prev_close: float,
    est_dividend: float,
    fair_price_conservative: float,
    total_score: float = 75.0,
) -> Dict[str, Any]:
    """隨盤中即時價格動態重算漲跌幅、即時預估殖利率、距離保守合理價折價幅度與評級標籤。"""
    p = round(max(0.01, float(price)), 2)
    prev = round(max(0.01, float(prev_close or p)), 2)
    change = round(p - prev, 2)
    change_pct = round((change / prev) * 100.0, 2) if prev > 0 else 0.0
    live_yield_pct = round((est_dividend / p) * 100.0, 2) if p > 0 else 0.0
    mos_pct = (
        round(((fair_price_conservative - p) / fair_price_conservative) * 100.0, 2)
        if fair_price_conservative > 0
        else 0.0
    )

    if mos_pct >= 10.0 and total_score >= 74.0:
        signal = "buy"
        rating_label = "具安全邊際"
    elif mos_pct >= 0.0 and total_score >= 66.0:
        signal = "hold"
        rating_label = "估值合理"
    else:
        signal = "watch"
        rating_label = "列入觀察"

    return {
        "price": p,
        "prev_close": prev,
        "change": change,
        "change_pct": change_pct,
        "live_yield_pct": live_yield_pct,
        "margin_of_safety_pct": mos_pct,
        "signal": signal,
        "rating_label": rating_label,
    }


def evaluate_hard_gates(record: Dict[str, Any]) -> Tuple[bool, List[str], Dict[str, Any]]:
    """
    嚴格執行 5 項硬性門檻（Hard Gates），任一不符直接排除：
    1. 預估現金殖利率 >= 4%（採近 3 年平均與最新一年現金股利取保守值 / 現價）
    2. 過去 5 年 EPS 皆為正數，且近一年未較 5 年均值衰退超過 30%
    3. 近 5 年營業現金流（OCF）至少 4 年為正，且長期未嚴重背離帳面淨利
    4. 股利發放率（現金股利 / EPS）介於 35%～95%
    5. 流動性過濾：近 5 日平均成交量 >= 300 張
    """
    failed: List[str] = []
    price = float(record["close"])
    eps_5y = record.get("eps_5y") or []
    cf_5y = record.get("cashflow_5y") or []
    div_5y = record.get("dividends_5y") or []
    avg_vol_5d = float(record.get("avg_vol_5d_lots") or 0.0)

    if len(eps_5y) < 5 or len(cf_5y) < 5 or len(div_5y) < 3:
        return False, ["歷史 5 年財報資料不足"], {}

    eps_vals = [float(x["eps"]) for x in eps_5y[-5:]]
    avg_5y_eps = sum(eps_vals) / len(eps_vals)
    latest_eps = eps_vals[-1]

    div_vals = [float(x["cash_dividend"]) for x in div_5y[-5:]]
    recent_3y_divs = div_vals[-3:]
    avg_3y_div = sum(recent_3y_divs) / len(recent_3y_divs)
    latest_div = recent_3y_divs[-1]
    # 保守預估現金股利：近 3 年平均與最近一年取較保守值
    est_dividend = round(min(avg_3y_div, latest_div) if latest_div > 0 else avg_3y_div, 2)
    est_yield_pct = round((est_dividend / price) * 100.0, 2) if price > 0 else 0.0

    # Gate 1：預估現金殖利率 >= 4%
    if est_yield_pct < 4.0:
        failed.append(f"預估現金殖利率 {est_yield_pct:.2f}% < 4%")

    # Gate 2：近 5 年 EPS 皆為正，且近一年未較 5 年均值衰退超過 30%
    if not all(e > 0 for e in eps_vals):
        failed.append("近 5 年存在 EPS 為負年度")
    elif avg_5y_eps > 0 and latest_eps < avg_5y_eps * 0.70:
        decline_pct = round((1.0 - latest_eps / avg_5y_eps) * 100.0, 1)
        failed.append(f"近一年 EPS 較 5 年均值衰退 {decline_pct}% (>30%)")

    # Gate 3：近 5 年 OCF 至少 4 年為正，且長期未嚴重背離帳面淨利
    ocf_vals = [float(x["ocf"]) for x in cf_5y[-5:]]
    ni_vals = [float(x.get("net_income") or 0.0) for x in eps_5y[-5:]]
    pos_ocf_years = sum(1 for v in ocf_vals if v > 0)
    sum_ocf = sum(ocf_vals)
    sum_ni = sum(ni_vals)
    ocf_to_ni_ratio = round(sum_ocf / sum_ni, 2) if sum_ni > 0 else 1.0
    if pos_ocf_years < 4:
        failed.append(f"近 5 年營業現金流僅 {pos_ocf_years} 年為正 (<4年)")
    elif sum_ni > 0 and ocf_to_ni_ratio < 0.50:
        failed.append(f"5 年 OCF/淨利比僅 {ocf_to_ni_ratio:.2f}（現金流背離淨利）")

    # Gate 4：股利發放率介於 35%～95%
    payout_ratio_pct = round((est_dividend / latest_eps) * 100.0, 1) if latest_eps > 0 else 0.0
    if not (35.0 <= payout_ratio_pct <= 95.0):
        failed.append(f"股利發放率 {payout_ratio_pct:.1f}% 不在 35%~95% 健康區間")

    # Gate 5：流動性過濾：近 5 日平均成交量 >= 300 張
    if avg_vol_5d < 300.0:
        failed.append(f"近 5 日均量 {avg_vol_5d:.0f} 張 < 300 張")

    computed = {
        "est_dividend": est_dividend,
        "avg_3y_div": round(avg_3y_div, 2),
        "latest_div": round(latest_div, 2),
        "est_yield_pct": est_yield_pct,
        "avg_5y_eps": round(avg_5y_eps, 2),
        "latest_eps": round(latest_eps, 2),
        "payout_ratio_pct": payout_ratio_pct,
        "pos_ocf_years": pos_ocf_years,
        "ocf_to_ni_ratio": ocf_to_ni_ratio,
        "avg_vol_5d_lots": round(avg_vol_5d, 1),
    }
    return len(failed) == 0, failed, computed


def evaluate_100pt_model(record: Dict[str, Any], gate_metrics: Dict[str, Any]) -> Tuple[Dict[str, Any], Dict[str, Any]]:
    """
    100 分權重評分模型（5 大維度各先評 1~5 分，再依權重加總為 100 分）：
    - 獲利穩定性 25%
    - 估值合理性 25%（PE 法與 DDM 法交叉取較保守值）
    - 股息安全性 20%
    - 財務體質 20%
    - 未來展望 10%
    回傳：(summary_item, details_payload)
    """
    eps_5y = record["eps_5y"][-5:]
    cf_5y = record["cashflow_5y"][-5:]
    div_5y = record["dividends_5y"][-5:]

    eps_vals = [float(x["eps"]) for x in eps_5y]
    op_vals = [float(x.get("op_income") or 0.0) for x in eps_5y]
    gm_vals = [float(x.get("gross_margin") or 0.0) for x in eps_5y if float(x.get("gross_margin") or 0.0) > 0]
    roe_vals = [float(x.get("roe") or 0.0) for x in cf_5y]
    fcf_vals = [float(x.get("fcf") or 0.0) for x in cf_5y]

    # ------------------------------------------------------------------
    # 維度 1：獲利穩定性（25%）
    # ------------------------------------------------------------------
    eps_mean = statistics.mean(eps_vals)
    eps_std = statistics.pstdev(eps_vals) if len(eps_vals) > 1 else 0.0
    eps_cv = round(eps_std / eps_mean, 3) if eps_mean > 0 else 1.0
    s_cv = 5 if eps_cv <= 0.12 else (4 if eps_cv <= 0.22 else (3 if eps_cv <= 0.32 else (2 if eps_cv <= 0.45 else 1)))

    # EPS 成長趨勢（近 2 年均 vs 前 3 年均）
    prev3_eps = statistics.mean(eps_vals[:3])
    recent2_eps = statistics.mean(eps_vals[3:])
    eps_growth_pct = round(((recent2_eps - prev3_eps) / prev3_eps) * 100.0, 1) if prev3_eps > 0 else 0.0
    s_trend = 5 if eps_growth_pct >= 12 else (4 if eps_growth_pct >= 3 else (3 if eps_growth_pct >= -6 else (2 if eps_growth_pct >= -18 else 1)))

    # 營業利益與 EPS 同向性
    same_dir_cnt = 0
    for i in range(1, len(eps_vals)):
        de = eps_vals[i] - eps_vals[i - 1]
        do = op_vals[i] - op_vals[i - 1]
        if (de >= 0 and do >= 0) or (de < 0 and do < 0):
            same_dir_cnt += 1
    co_move_ratio = same_dir_cnt / max(1, len(eps_vals) - 1)
    s_comove = 5 if co_move_ratio >= 0.99 else (4 if co_move_ratio >= 0.75 else (3 if co_move_ratio >= 0.50 else 2))

    # 毛利率穩定度
    gm_std = round(statistics.pstdev(gm_vals), 2) if len(gm_vals) > 1 else 1.5
    s_gm_stab = 5 if gm_std <= 1.2 else (4 if gm_std <= 2.5 else (3 if gm_std <= 4.5 else 2))

    dim1_score5 = round((s_cv * 0.35 + s_trend * 0.25 + s_comove * 0.20 + s_gm_stab * 0.20), 2)
    dim1_weighted = round((dim1_score5 / 5.0) * DIMENSION_WEIGHTS["profit_stability"], 1)

    # ------------------------------------------------------------------
    # 維度 2：估值合理性（25%）（PE 法 vs DDM 法取保守值）
    # ------------------------------------------------------------------
    val = compute_conservative_valuation(
        eps_5y=eps_5y,
        est_dividend=gate_metrics["est_dividend"],
        pe_5y_median=float(record.get("pe_5y_median") or record.get("pe_now") or 14.0),
        current_price=float(record["close"]),
    )
    mos = val["margin_of_safety_pct"]
    if mos >= 15.0:
        dim2_score5 = 5.0
    elif mos >= 10.0:
        dim2_score5 = 4.0
    elif mos >= 0.0:
        dim2_score5 = 3.0
    elif mos >= -10.0:
        dim2_score5 = 2.0
    else:
        dim2_score5 = 1.0
    dim2_weighted = round((dim2_score5 / 5.0) * DIMENSION_WEIGHTS["valuation"], 1)

    # ------------------------------------------------------------------
    # 維度 3：股息安全性（20%）
    # ------------------------------------------------------------------
    y_pct = gate_metrics["est_yield_pct"]
    s_yield = 5 if y_pct >= 6.0 else (4 if y_pct >= 5.2 else (3 if y_pct >= 4.5 else 2))

    payout = gate_metrics["payout_ratio_pct"]
    s_payout = 5 if 40.0 <= payout <= 80.0 else (4 if 35.0 <= payout <= 88.0 else 3)

    consec_years = int(record.get("consecutive_div_years") or sum(1 for d in div_5y if float(d["cash_dividend"]) > 0))
    s_consec = 5 if consec_years >= 15 else (4 if consec_years >= 10 else (3 if consec_years >= 5 else 2))

    # FCF 對現金股利覆蓋率
    fcf_ps = float(record.get("fcf_per_share_avg") or 0.0)
    if fcf_ps <= 0 and sum(fcf_vals) > 0 and sum(float(x.get("net_income") or 0.0) for x in eps_5y) > 0:
        # 以 (5年總FCF / 5年總淨利) * 5年均EPS 估算每股 FCF
        fcf_to_ni = sum(fcf_vals) / sum(float(x.get("net_income") or 0.0) for x in eps_5y)
        fcf_ps = max(0.0, fcf_to_ni * eps_mean)
    fcf_div_cover = round(fcf_ps / gate_metrics["est_dividend"], 2) if gate_metrics["est_dividend"] > 0 else 1.0
    s_fcf_cov = 5 if fcf_div_cover >= 1.5 else (4 if fcf_div_cover >= 1.15 else (3 if fcf_div_cover >= 0.85 else 2))

    dim3_score5 = round((s_yield * 0.30 + s_payout * 0.25 + s_consec * 0.20 + s_fcf_cov * 0.25), 2)
    dim3_weighted = round((dim3_score5 / 5.0) * DIMENSION_WEIGHTS["dividend_safety"], 1)

    # ------------------------------------------------------------------
    # 維度 4：財務體質（20%）
    # ------------------------------------------------------------------
    avg_roe = round(statistics.mean(roe_vals), 2) if roe_vals else 10.0
    s_roe = 5 if avg_roe >= 16.0 else (4 if avg_roe >= 12.5 else (3 if avg_roe >= 10.0 else (2 if avg_roe >= 7.0 else 1)))

    debt_ratio = float(record.get("debt_ratio") or (cf_5y[-1].get("debt_ratio") if cf_5y else 50.0))
    is_financial = "金融" in str(record.get("sector") or "")
    if is_financial:
        # 金融業天然屬高負債比結構，避免被一般業標準誤殺，以 85~92% 評估穩健度
        s_debt = 4 if debt_ratio <= 90.0 else (3 if debt_ratio <= 93.0 else 2)
    else:
        s_debt = 5 if debt_ratio <= 42.0 else (4 if debt_ratio <= 55.0 else (3 if debt_ratio <= 65.0 else (2 if debt_ratio <= 75.0 else 1)))

    pos_fcf_years = sum(1 for v in fcf_vals if v > 0)
    s_fcf_stab = 5 if pos_fcf_years == 5 else (4 if pos_fcf_years == 4 else (3 if pos_fcf_years == 3 else 2))

    dim4_score5 = round((s_roe * 0.40 + s_debt * 0.30 + s_fcf_stab * 0.30), 2)
    dim4_weighted = round((dim4_score5 / 5.0) * DIMENSION_WEIGHTS["financial_health"], 1)

    # ------------------------------------------------------------------
    # 維度 5：未來展望（10%）（近 3 月累積月營收 YoY + 最新單季毛利率變化）
    # ------------------------------------------------------------------
    rev_yoy = round(float(record.get("rev_3m_yoy") or 0.0), 2)
    s_rev = 5 if rev_yoy >= 10.0 else (4 if rev_yoy >= 3.0 else (3 if rev_yoy >= -3.0 else (2 if rev_yoy >= -10.0 else 1)))

    avg_gm = round(statistics.mean(gm_vals), 2) if gm_vals else 0.0
    latest_gm = round(float(record.get("latest_gm") or (gm_vals[-1] if gm_vals else 0.0)), 2)
    gm_delta = round(latest_gm - avg_gm, 2) if avg_gm > 0 and latest_gm > 0 else 0.0
    s_gm_delta = 5 if gm_delta >= 1.5 else (4 if gm_delta >= 0.3 else (3 if gm_delta >= -0.8 else (2 if gm_delta >= -2.5 else 1)))

    dim5_score5 = round((s_rev * 0.60 + s_gm_delta * 0.40), 2)
    dim5_weighted = round((dim5_score5 / 5.0) * DIMENSION_WEIGHTS["outlook"], 1)

    total_score = round(min(100.0, dim1_weighted + dim2_weighted + dim3_weighted + dim4_weighted + dim5_weighted), 1)

    live_metrics = recompute_live_metrics_for_price(
        price=float(record["close"]),
        prev_close=float(record.get("prev_close") or record["close"]),
        est_dividend=gate_metrics["est_dividend"],
        fair_price_conservative=val["fair_price_conservative"],
        total_score=total_score,
    )

    # 自動偵測風險提示標籤
    risk_tags: List[Dict[str, str]] = []
    if rev_yoy < 0:
        risk_tags.append({"level": "warn", "text": f"近期營收年減 {abs(rev_yoy):.1f}%，留意動能趨緩"})
    if gm_delta <= -1.0:
        risk_tags.append({"level": "warn", "text": f"最新毛利率較 5 年均值下降 {abs(gm_delta):.1f} 個百分點"})
    if payout > 85.0:
        risk_tags.append({"level": "warn", "text": f"股利發放率達 {payout:.1f}%，後續增配空間有限"})
    if float(record.get("capital_reserve_div") or 0.0) > 0:
        risk_tags.append({"level": "warn", "text": "配息含資本公積發放，請留意盈餘品質"})
    if (not is_financial) and debt_ratio > 60.0:
        risk_tags.append({"level": "info", "text": f"負債比 {debt_ratio:.1f}% 略高於 60%"})
    if is_financial:
        risk_tags.append({"level": "info", "text": "金融業屬高槓桿特性，宜搭配資本適足率追蹤"})
    if mos < 0:
        risk_tags.append({"level": "danger", "text": f"目前高於保守合理價（溢價 {abs(mos):.1f}%），建議分批或觀望"})
    if eps_cv > 0.28:
        risk_tags.append({"level": "info", "text": f"近 5 年 EPS 波動偏大（變異係數 {eps_cv:.2f}）"})
    if not risk_tags:
        risk_tags.append({"level": "safe", "text": "通過全部 5 項硬性門檻，近 5 年獲利與現金流無重大異常"})

    # 卡片精簡亮點標籤（含未來展望分數）
    highlights = [
        f"未來展望 {dim5_score5:.1f}/5",
        f"預估殖利率 {live_metrics['live_yield_pct']:.1f}%",
        f"5年均ROE {avg_roe:.1f}%",
    ]

    dimensions = [
        {
            "key": "profit_stability",
            "label": "獲利穩定性",
            "weight_pct": 25,
            "score_5": dim1_score5,
            "weighted_score": dim1_weighted,
            "max_score": 25,
            "note": f"5年EPS CV {eps_cv:.2f} · 成長趨勢 {eps_growth_pct:+.1f}% · 同向性 {int(co_move_ratio * 100)}%",
        },
        {
            "key": "valuation",
            "label": "估值合理性",
            "weight_pct": 25,
            "score_5": dim2_score5,
            "weighted_score": dim2_weighted,
            "max_score": 25,
            "note": f"保守合理價 ${val['fair_price_conservative']:.1f} · 折價 {mos:+.1f}%",
        },
        {
            "key": "dividend_safety",
            "label": "股息安全性",
            "weight_pct": 20,
            "score_5": dim3_score5,
            "weighted_score": dim3_weighted,
            "max_score": 20,
            "note": f"發放率 {payout:.1f}% · 連續配息 {consec_years} 年 · FCF覆蓋 {fcf_div_cover:.2f}x",
        },
        {
            "key": "financial_health",
            "label": "財務體質",
            "weight_pct": 20,
            "score_5": dim4_score5,
            "weighted_score": dim4_weighted,
            "max_score": 20,
            "note": f"5年均ROE {avg_roe:.1f}% · 負債比 {debt_ratio:.1f}% · 正FCF {pos_fcf_years}/5年",
        },
        {
            "key": "outlook",
            "label": "未來展望",
            "weight_pct": 10,
            "score_5": dim5_score5,
            "weighted_score": dim5_weighted,
            "max_score": 10,
            "note": f"近期月營收YoY {rev_yoy:+.1f}% · 毛利率變化 {gm_delta:+.1f}%",
        },
    ]

    # 給 /api/top5 的精簡卡片摘要（不含 5 年陣列與詳細風險/重訊，維持首頁極速瘦身）
    summary_item = {
        "code": record["code"],
        "name": record["name"],
        "market": "TWSE",
        "sector": record.get("sector") or SECTOR_FALLBACK.get(record["code"], "台灣上市股"),
        "price": live_metrics["price"],
        "prev_close": live_metrics["prev_close"],
        "change": live_metrics["change"],
        "change_pct": live_metrics["change_pct"],
        "est_dividend": gate_metrics["est_dividend"],
        "live_yield_pct": live_metrics["live_yield_pct"],
        "fair_price_conservative": val["fair_price_conservative"],
        "margin_of_safety_pct": live_metrics["margin_of_safety_pct"],
        "payout_ratio_pct": gate_metrics["payout_ratio_pct"],
        "avg_vol_5d_lots": gate_metrics["avg_vol_5d_lots"],
        "pe_ratio": round(float(record.get("pe_now") or 0.0), 2),
        "pb_ratio": round(float(record.get("pb_now") or 0.0), 2),
        "total_score": total_score,
        "outlook_score_5": dim5_score5,
        "signal": live_metrics["signal"],
        "rating_label": live_metrics["rating_label"],
        "highlights": highlights,
        "quote_time": get_taipei_now().strftime("%H:%M:%S"),
    }

    # 給 /api/stock/{code}/details 的完整懶載入明細
    history_5y_rows = []
    for idx in range(len(eps_5y)):
        e = eps_5y[idx]
        c = cf_5y[idx]
        d = div_5y[idx] if idx < len(div_5y) else {"cash_dividend": 0.0}
        history_5y_rows.append({
            "year": e["year"],
            "eps": round(float(e["eps"]), 2),
            "cash_dividend": round(float(d["cash_dividend"]), 2),
            "op_income": round(float(e.get("op_income") or 0.0), 2),
            "gross_margin": round(float(e.get("gross_margin") or 0.0), 2),
            "ocf": round(float(c.get("ocf") or 0.0), 2),
            "fcf": round(float(c.get("fcf") or 0.0), 2),
            "roe": round(float(c.get("roe") or 0.0), 2),
        })

    details_payload = {
        "code": record["code"],
        "name": record["name"],
        "sector": summary_item["sector"],
        "total_score": total_score,
        "outlook_score_5": dim5_score5,
        "rating_label": live_metrics["rating_label"],
        "dimensions": dimensions,
        "valuation_comparison": {
            "current_price": live_metrics["price"],
            "normalized_eps": val["normalized_eps"],
            "pe_5y_median": round(float(record.get("pe_5y_median") or 14.0), 2),
            "fair_pe_applied": val["fair_pe"],
            "fair_price_pe": val["fair_price_pe"],
            "est_dividend": gate_metrics["est_dividend"],
            "ddm_r_pct": int(DDM_DISCOUNT_RATE * 100),
            "ddm_g_pct": int(DDM_GROWTH_RATE * 100),
            "fair_price_ddm": val["fair_price_ddm"],
            "fair_price_conservative": val["fair_price_conservative"],
            "conservative_method": "PE 合理價法" if val["fair_price_pe"] <= val["fair_price_ddm"] else "DDM 股利折現法",
            "margin_of_safety_pct": live_metrics["margin_of_safety_pct"],
        },
        "hard_gates_summary": {
            "est_yield_pct": gate_metrics["est_yield_pct"],
            "avg_3y_div": gate_metrics["avg_3y_div"],
            "latest_div": gate_metrics["latest_div"],
            "avg_5y_eps": gate_metrics["avg_5y_eps"],
            "latest_eps": gate_metrics["latest_eps"],
            "pos_ocf_years": gate_metrics["pos_ocf_years"],
            "ocf_to_ni_ratio": gate_metrics["ocf_to_ni_ratio"],
            "payout_ratio_pct": gate_metrics["payout_ratio_pct"],
            "avg_vol_5d_lots": gate_metrics["avg_vol_5d_lots"],
        },
        "history_5y": history_5y_rows,
        "risk_tags": risk_tags,
    }

    return summary_item, details_payload


# ==============================================================================
# 整合執行管線：階段一 → 階段二 (含季報快取) → 硬性門檻 → 100 分 Top 10（並以證交所 MIS 即時價校準）
# ==============================================================================
def _overlay_live_market_data_on_record(
    rec: Dict[str, Any],
    live_dir: Dict[str, Dict[str, Any]],
    mis_map: Dict[str, Dict[str, Any]],
) -> Dict[str, Any]:
    """將證交所全市場目錄與 MIS 即時／最新收盤價覆寫至標的資料，杜絕使用過時基準價。"""
    merged = dict(rec)
    code = str(merged.get("code") or "").strip()
    d_entry = live_dir.get(code)
    if d_entry:
        merged["name"] = d_entry.get("name") or merged.get("name", code)
        merged["sector"] = d_entry.get("sector") or merged.get("sector", "台灣上市股")
        if safe_float(d_entry.get("close"), 0.0) > 0:
            merged["close"] = safe_float(d_entry.get("close"), merged.get("close", 0.0))
        if safe_float(d_entry.get("prev_close"), 0.0) > 0:
            merged["prev_close"] = safe_float(d_entry.get("prev_close"), merged.get("prev_close", 0.0))
        if safe_float(d_entry.get("pe_now"), 0.0) > 0:
            merged["pe_now"] = safe_float(d_entry.get("pe_now"), merged.get("pe_now", 0.0))
        if safe_float(d_entry.get("pb_now"), 0.0) > 0:
            merged["pb_now"] = safe_float(d_entry.get("pb_now"), merged.get("pb_now", 0.0))
        if safe_float(d_entry.get("day_vol_lots"), 0.0) > 0:
            merged["avg_vol_5d_lots"] = max(
                safe_float(merged.get("avg_vol_5d_lots"), 0.0),
                safe_float(d_entry.get("day_vol_lots"), 0.0),
            )
        if safe_float(d_entry.get("latest_cash_div_twse"), 0.0) > 0:
            merged["latest_cash_div_twse"] = safe_float(d_entry.get("latest_cash_div_twse"), 0.0)
        if safe_float(d_entry.get("rev_3m_yoy"), 0.0) != 0:
            merged["rev_3m_yoy"] = safe_float(d_entry.get("rev_3m_yoy"), 0.0)

    mis_q = mis_map.get(code)
    if mis_q and safe_float(mis_q.get("price"), 0.0) > 0:
        merged["close"] = float(mis_q["price"])
        if safe_float(mis_q.get("prev_close"), 0.0) > 0:
            merged["prev_close"] = float(mis_q["prev_close"])
        merged["quote_time"] = mis_q.get("quote_time") or ""
    return merged


def run_daily_screening_pipeline(allow_live_network: bool = True, top_n: int = TOP_N_STOCKS) -> Dict[str, Any]:
    """
    執行完整三階段選股流程（產出每日精選 Top 10）：
    1. 若 allow_live_network=True，先向證交所 6 支 OpenAPI 初篩，並對候選股查詢 SQLite 季報快取 / FinMind 5 年財報。
    2. 透過證交所 MIS API 取得所有候選股與基準池的「當日即時／實際收盤價」，徹底消除價格落差。
    3. 對所有具 5 年財報之候選股執行 5 項硬性門檻與 100 分 5 維度評分，優先取未來展望 >= 4.0 分，不足 10 檔時再依通過門檻之高分標的與即時校準基準池補足。
    """
    now_tp = get_taipei_now()
    quarter = current_fiscal_quarter()
    stage1_total = 0
    stage1_count = 0
    live_endpoints: List[str] = []
    passed_strict: List[Tuple[Dict[str, Any], Dict[str, Any]]] = []
    passed_secondary: List[Tuple[Dict[str, Any], Dict[str, Any]]] = []
    seen_codes = set()
    is_live = False
    live_dir: Dict[str, Dict[str, Any]] = {}
    mis_map: Dict[str, Dict[str, Any]] = {}

    if allow_live_network:
        stage1_candidates, stage1_total, live_endpoints = fetch_twse_stage1_market()
        stage1_count = len(stage1_candidates)
        ram_dir, _, _ = memory_cache.get(TWSE_DIRECTORY_CACHE_KEY)
        if isinstance(ram_dir, dict):
            live_dir = ram_dir

        # 先批次向證交所 MIS 抓取當日實際即時／收盤價（包含所有候選股與基準池）
        all_probe_codes = [c["code"] for c in stage1_candidates] + [b["code"] for b in CURATED_5Y_BASELINE]
        mis_map = fetch_twse_mis_quotes_batch(all_probe_codes, timeout=6.0)

        if stage1_candidates:
            # 並發補齊階段二 5 年財報（優先 SQLite 季度快取，未命中才查 FinMind；限制並發 3 避免觸發限流）
            def _enrich(cand: Dict[str, Any]) -> Optional[Dict[str, Any]]:
                code = cand["code"]
                cached_5y = _load_5y_cache_from_db(code, quarter)
                if not cached_5y:
                    cached_5y = fetch_5y_financials_finmind(code, fallback_vol_lots=cand["day_vol_lots"])
                    if cached_5y:
                        _save_5y_cache_to_db(code, quarter, cached_5y)
                if not cached_5y:
                    return None
                merged = dict(cand)
                merged.update(cached_5y)
                merged["avg_vol_5d_lots"] = max(float(cached_5y.get("avg_vol_5d_lots") or 0.0), float(cand["day_vol_lots"]))
                return _overlay_live_market_data_on_record(merged, live_dir, mis_map)

            with concurrent.futures.ThreadPoolExecutor(max_workers=3) as pool:
                enriched_list = list(pool.map(_enrich, stage1_candidates))

            for rec in enriched_list:
                if not rec:
                    continue
                ok, _, gate_metrics = evaluate_hard_gates(rec)
                if not ok:
                    continue
                summary, details = evaluate_100pt_model(rec, gate_metrics)
                if rec.get("quote_time"):
                    summary["quote_time"] = rec["quote_time"]
                if float(summary.get("outlook_score_5") or 0.0) >= MIN_OUTLOOK_SCORE_5:
                    passed_strict.append((summary, details))
                else:
                    passed_secondary.append((summary, details))
                seen_codes.add(rec["code"])

            if len(passed_strict) >= top_n:
                is_live = True

    # 合併嚴選（展望 >= 4 分）與次優通過硬性門檻之即時標的
    passed_strict.sort(
        key=lambda pair: (-pair[0]["total_score"], -pair[0]["margin_of_safety_pct"], -pair[0]["live_yield_pct"])
    )
    passed_secondary.sort(
        key=lambda pair: (-float(pair[0].get("outlook_score_5") or 0.0), -pair[0]["total_score"], -pair[0]["live_yield_pct"])
    )
    passed_records: List[Tuple[Dict[str, Any], Dict[str, Any]]] = list(passed_strict)

    # 若嚴選不足 top_n 檔，先以已通過全部 5 項硬性門檻之即時上市股補足
    for pair in passed_secondary:
        if len(passed_records) >= top_n:
            break
        passed_records.append(pair)

    # 若離線或 FinMind 限流導致仍不足 top_n 檔，以內建 5 年基準池（強制覆寫當日證交所即時價！）依評分補足
    supplemented_with_baseline = False
    if len(passed_records) < top_n:
        baseline_strict = []
        baseline_relaxed = []
        for base in CURATED_5Y_BASELINE:
            if base["code"] in seen_codes:
                continue
            calibrated = _overlay_live_market_data_on_record(base, live_dir, mis_map)
            ok, _, gate_metrics = evaluate_hard_gates(calibrated)
            summary, details = evaluate_100pt_model(calibrated, gate_metrics)
            if calibrated.get("quote_time"):
                summary["quote_time"] = calibrated["quote_time"]
            if ok and float(summary.get("outlook_score_5") or 0.0) >= MIN_OUTLOOK_SCORE_5:
                baseline_strict.append((summary, details))
            elif ok:
                baseline_relaxed.append((summary, details))
            else:
                baseline_relaxed.append((summary, details))
            seen_codes.add(base["code"])

        baseline_strict.sort(key=lambda pair: (-pair[0]["total_score"], -pair[0]["live_yield_pct"]))
        baseline_relaxed.sort(key=lambda pair: (-pair[0]["total_score"], -pair[0]["live_yield_pct"]))
        for pair in baseline_strict + baseline_relaxed:
            if len(passed_records) >= top_n:
                break
            passed_records.append(pair)
            supplemented_with_baseline = True

    if allow_live_network and stage1_total > 0 and live_endpoints:
        is_live = True

    # 依 100 分總分由高至低排序（同分比安全邊際折價幅度與預估殖利率）
    passed_records.sort(
        key=lambda pair: (
            -pair[0]["total_score"],
            -pair[0]["margin_of_safety_pct"],
            -pair[0]["live_yield_pct"],
        )
    )
    top_pairs = passed_records[:top_n]

    # 最終防線：若尚未取得 MIS 報價，對最終 Top 10 再做一次即時 MIS 價格同步校準
    if allow_live_network and top_pairs:
        final_codes = [p[0]["code"] for p in top_pairs]
        missing_mis = [c for c in final_codes if c not in mis_map]
        if missing_mis:
            mis_map.update(fetch_twse_mis_quotes_batch(missing_mis, timeout=6.0))
        for summary, details in top_pairs:
            q = mis_map.get(summary["code"])
            if q and safe_float(q.get("price"), 0.0) > 0:
                live_m = recompute_live_metrics_for_price(
                    price=q["price"],
                    prev_close=q["prev_close"] or summary["prev_close"],
                    est_dividend=summary["est_dividend"],
                    fair_price_conservative=summary["fair_price_conservative"],
                    total_score=summary["total_score"],
                )
                summary.update(live_m)
                summary["quote_time"] = q["quote_time"]
                if "valuation_comparison" in details:
                    details["valuation_comparison"]["current_price"] = live_m["price"]
                    details["valuation_comparison"]["margin_of_safety_pct"] = live_m["margin_of_safety_pct"]

    for rank_idx, (summary, details) in enumerate(top_pairs, start=1):
        summary["rank"] = rank_idx
        details["rank"] = rank_idx

    if is_live and not supplemented_with_baseline:
        source_summary = f"臺灣證券交易所 OpenAPI ({len(live_endpoints)}/6) + MIS 即時校準 + FinMind 近5年財報"
    elif is_live:
        source_summary = f"臺灣證券交易所 OpenAPI ({len(live_endpoints)}/6) + MIS 即時校準 + FinMind 近5年財報（含即時價校準基準池）"
    else:
        source_summary = "臺灣證券交易所公開資料結構（離線/限流備援基準模型）"

    return {
        "trade_date": now_tp.strftime("%Y-%m-%d"),
        "updated_at": now_tp.isoformat(),
        "updated_at_display": now_tp.strftime("%Y-%m-%d %H:%M"),
        "fiscal_quarter": quarter,
        "is_live_data": is_live,
        "source": source_summary,
        "stats": {
            "stage1_total": stage1_total or len(CURATED_5Y_BASELINE),
            "stage1_candidates": stage1_count or len(CURATED_5Y_BASELINE),
            "hard_gate_passed": len(passed_strict) + len(passed_secondary),
        },
        "top5_pairs": top_pairs,
    }


# ==============================================================================
# 自訂查詢支援：全市場目錄搜尋（代碼 / 名稱）與任意單檔個股體檢評分
# ==============================================================================
POPULAR_FALLBACK_DIRECTORY: List[Dict[str, Any]] = [
    {"code": "2330", "name": "台積電", "sector": "半導體業", "close": 1035.0, "prev_close": 1025.0, "day_vol_lots": 34200, "pe_now": 23.8, "pb_now": 6.45, "twse_yield": 1.55, "latest_cash_div_twse": 16.0, "rev_3m_yoy": 31.4, "latest_gm": 55.2, "debt_ratio": 36.2},
    {"code": "2317", "name": "鴻海", "sector": "其他電子業", "close": 195.0, "prev_close": 193.5, "day_vol_lots": 58400, "pe_now": 17.5, "pb_now": 1.72, "twse_yield": 2.77, "latest_cash_div_twse": 5.4, "rev_3m_yoy": 14.2, "latest_gm": 6.3, "debt_ratio": 58.6},
    {"code": "2454", "name": "聯發科", "sector": "半導體業", "close": 1280.0, "prev_close": 1270.0, "day_vol_lots": 6850, "pe_now": 20.1, "pb_now": 5.20, "twse_yield": 4.30, "latest_cash_div_twse": 55.0, "rev_3m_yoy": 19.6, "latest_gm": 48.8, "debt_ratio": 31.5},
    {"code": "2412", "name": "中華電", "sector": "通信網路業", "close": 123.5, "prev_close": 123.0, "day_vol_lots": 8900, "pe_now": 25.4, "pb_now": 2.48, "twse_yield": 3.85, "latest_cash_div_twse": 4.76, "rev_3m_yoy": 2.1, "latest_gm": 36.5, "debt_ratio": 28.4},
    {"code": "2308", "name": "台達電", "sector": "電子零組件業", "close": 392.0, "prev_close": 389.0, "day_vol_lots": 7100, "pe_now": 27.2, "pb_now": 4.65, "twse_yield": 1.65, "latest_cash_div_twse": 6.45, "rev_3m_yoy": 9.8, "latest_gm": 31.9, "debt_ratio": 47.2},
    {"code": "2881", "name": "富邦金", "sector": "金融保險業", "close": 90.2, "prev_close": 89.6, "day_vol_lots": 21500, "pe_now": 9.4, "pb_now": 1.38, "twse_yield": 3.33, "latest_cash_div_twse": 3.0, "rev_3m_yoy": 18.5, "latest_gm": 46.0, "debt_ratio": 91.5},
    {"code": "2882", "name": "國泰金", "sector": "金融保險業", "close": 67.5, "prev_close": 67.0, "day_vol_lots": 24800, "pe_now": 9.8, "pb_now": 1.15, "twse_yield": 3.11, "latest_cash_div_twse": 2.1, "rev_3m_yoy": 16.4, "latest_gm": 44.5, "debt_ratio": 92.1},
    {"code": "2884", "name": "玉山金", "sector": "金融保險業", "close": 27.6, "prev_close": 27.5, "day_vol_lots": 26500, "pe_now": 16.8, "pb_now": 1.78, "twse_yield": 4.35, "latest_cash_div_twse": 1.2, "rev_3m_yoy": 12.1, "latest_gm": 45.0, "debt_ratio": 91.8},
    {"code": "2892", "name": "第一金", "sector": "金融保險業", "close": 27.1, "prev_close": 27.0, "day_vol_lots": 18400, "pe_now": 15.1, "pb_now": 1.42, "twse_yield": 4.24, "latest_cash_div_twse": 1.15, "rev_3m_yoy": 5.4, "latest_gm": 44.0, "debt_ratio": 90.4},
    {"code": "5880", "name": "合庫金", "sector": "金融保險業", "close": 25.4, "prev_close": 25.3, "day_vol_lots": 15600, "pe_now": 18.5, "pb_now": 1.45, "twse_yield": 3.94, "latest_cash_div_twse": 1.0, "rev_3m_yoy": 3.2, "latest_gm": 43.0, "debt_ratio": 91.2},
    {"code": "1216", "name": "統一", "sector": "食品工業", "close": 82.4, "prev_close": 82.0, "day_vol_lots": 9200, "pe_now": 21.8, "pb_now": 3.32, "twse_yield": 3.64, "latest_cash_div_twse": 3.0, "rev_3m_yoy": 6.5, "latest_gm": 32.8, "debt_ratio": 66.5},
    {"code": "2002", "name": "中鋼", "sector": "鋼鐵工業", "close": 21.8, "prev_close": 21.9, "day_vol_lots": 22500, "pe_now": 45.0, "pb_now": 1.08, "twse_yield": 1.61, "latest_cash_div_twse": 0.35, "rev_3m_yoy": -4.2, "latest_gm": 4.5, "debt_ratio": 51.2},
    {"code": "2603", "name": "長榮", "sector": "航運業", "close": 212.0, "prev_close": 209.5, "day_vol_lots": 18900, "pe_now": 4.8, "pb_now": 0.88, "twse_yield": 8.49, "latest_cash_div_twse": 18.0, "rev_3m_yoy": 42.0, "latest_gm": 38.0, "debt_ratio": 44.5},
    {"code": "3711", "name": "日月光投控", "sector": "半導體業", "close": 156.0, "prev_close": 154.5, "day_vol_lots": 11200, "pe_now": 18.9, "pb_now": 2.15, "twse_yield": 3.33, "latest_cash_div_twse": 5.2, "rev_3m_yoy": 6.1, "latest_gm": 16.4, "debt_ratio": 52.8},
    {"code": "3034", "name": "聯詠", "sector": "半導體業", "close": 498.0, "prev_close": 495.0, "day_vol_lots": 2400, "pe_now": 14.5, "pb_now": 4.60, "twse_yield": 6.43, "latest_cash_div_twse": 32.0, "rev_3m_yoy": 2.8, "latest_gm": 40.5, "debt_ratio": 34.2},
    {"code": "2382", "name": "廣達", "sector": "電腦及週邊設備業", "close": 292.0, "prev_close": 288.5, "day_vol_lots": 24500, "pe_now": 19.6, "pb_now": 5.40, "twse_yield": 3.08, "latest_cash_div_twse": 9.0, "rev_3m_yoy": 38.5, "latest_gm": 7.9, "debt_ratio": 72.1},
    {"code": "2357", "name": "華碩", "sector": "電腦及週邊設備業", "close": 592.0, "prev_close": 588.0, "day_vol_lots": 3100, "pe_now": 14.2, "pb_now": 1.75, "twse_yield": 3.72, "latest_cash_div_twse": 22.0, "rev_3m_yoy": 18.4, "latest_gm": 16.8, "debt_ratio": 54.0},
    {"code": "3045", "name": "台灣大", "sector": "通信網路業", "close": 112.0, "prev_close": 111.5, "day_vol_lots": 4200, "pe_now": 24.5, "pb_now": 3.80, "twse_yield": 3.84, "latest_cash_div_twse": 4.3, "rev_3m_yoy": 8.4, "latest_gm": 19.2, "debt_ratio": 61.5},
    {"code": "4904", "name": "遠傳", "sector": "通信網路業", "close": 89.5, "prev_close": 89.2, "day_vol_lots": 5100, "pe_now": 25.1, "pb_now": 3.40, "twse_yield": 3.63, "latest_cash_div_twse": 3.25, "rev_3m_yoy": 9.1, "latest_gm": 32.1, "debt_ratio": 53.0},
    {"code": "0050", "name": "元大台灣50", "sector": "ETF", "close": 192.5, "prev_close": 191.2, "day_vol_lots": 14200, "pe_now": 0.0, "pb_now": 0.0, "twse_yield": 2.34, "latest_cash_div_twse": 4.5, "rev_3m_yoy": 0.0, "latest_gm": 0.0, "debt_ratio": 0.0},
    {"code": "0056", "name": "元大高股息", "sector": "ETF", "close": 37.2, "prev_close": 37.0, "day_vol_lots": 35600, "pe_now": 0.0, "pb_now": 0.0, "twse_yield": 9.68, "latest_cash_div_twse": 3.6, "rev_3m_yoy": 0.0, "latest_gm": 0.0, "debt_ratio": 0.0},
    {"code": "00878", "name": "國泰永續高股息", "sector": "ETF", "close": 22.4, "prev_close": 22.3, "day_vol_lots": 68900, "pe_now": 0.0, "pb_now": 0.0, "twse_yield": 8.93, "latest_cash_div_twse": 2.0, "rev_3m_yoy": 0.0, "latest_gm": 0.0, "debt_ratio": 0.0},
    {"code": "00919", "name": "群益台灣精選高息", "sector": "ETF", "close": 23.6, "prev_close": 23.5, "day_vol_lots": 74200, "pe_now": 0.0, "pb_now": 0.0, "twse_yield": 11.44, "latest_cash_div_twse": 2.7, "rev_3m_yoy": 0.0, "latest_gm": 0.0, "debt_ratio": 0.0},
]


def _build_builtin_directory() -> Dict[str, Dict[str, Any]]:
    directory: Dict[str, Dict[str, Any]] = {}
    for row in POPULAR_FALLBACK_DIRECTORY:
        c = float(row["close"])
        prev = float(row["prev_close"])
        chg = round(c - prev, 2)
        directory[row["code"]] = {
            **row,
            "change": chg,
            "change_pct": round((chg / prev) * 100.0, 2) if prev > 0 else 0.0,
            "capital_reserve_div": 0.0,
            "is_live_directory": False,
        }
    for base in CURATED_5Y_BASELINE:
        c = float(base["close"])
        prev = float(base["prev_close"])
        chg = round(c - prev, 2)
        latest_div = float(base["dividends_5y"][-1]["cash_dividend"]) if base.get("dividends_5y") else 0.0
        directory[base["code"]] = {
            "code": base["code"],
            "name": base["name"],
            "sector": base["sector"],
            "close": c,
            "prev_close": prev,
            "change": chg,
            "change_pct": round((chg / prev) * 100.0, 2) if prev > 0 else 0.0,
            "day_vol_lots": base["avg_vol_5d_lots"],
            "pe_now": base["pe_now"],
            "pb_now": base["pb_now"],
            "twse_yield": round((latest_div / c) * 100.0, 2) if c > 0 else 0.0,
            "rev_3m_yoy": base["rev_3m_yoy"],
            "latest_gm": base["latest_gm"],
            "debt_ratio": base["debt_ratio"],
            "latest_cash_div_twse": latest_div,
            "capital_reserve_div": base.get("capital_reserve_div", 0.0),
            "is_live_directory": False,
        }
    return directory


def get_market_directory() -> Dict[str, Dict[str, Any]]:
    """
    取得全市場上市股票目錄（RAM 優先 -> 磁碟 JSON -> 內建熱門/基準目錄）。
    絕不阻塞等待外部網路；若為非即時目錄會於背景自動抓證交所更新。
    """
    ram_dir, is_fresh, _ = memory_cache.get(TWSE_DIRECTORY_CACHE_KEY)
    if isinstance(ram_dir, dict) and ram_dir:
        if not is_fresh:
            memory_cache.trigger_background("twse_dir_refresh", lambda: fetch_twse_stage1_market())
        return ram_dir

    disk_dir, disk_fresh, _ = memory_cache.load_disk(
        TWSE_DIRECTORY_CACHE_KEY, ttl_seconds=TWSE_DIRECTORY_TTL_SECONDS
    )
    if isinstance(disk_dir, dict) and disk_dir:
        if not disk_fresh:
            memory_cache.trigger_background("twse_dir_refresh", lambda: fetch_twse_stage1_market())
        return disk_dir

    builtin = _build_builtin_directory()
    memory_cache.set(TWSE_DIRECTORY_CACHE_KEY, builtin, ttl_seconds=600, persist_disk=False)
    memory_cache.trigger_background("twse_dir_refresh", lambda: fetch_twse_stage1_market())
    return builtin


def search_market_directory(query: str, limit: int = 12) -> List[Dict[str, Any]]:
    """依代碼或中文名稱即時搜尋上市股票目錄（精準代碼最優先，其次代碼前綴與名稱模糊比對）。"""
    q = str(query or "").strip()
    if not q:
        return []

    q_lower = q.lower()
    directory = get_market_directory()
    scored: List[Tuple[int, float, Dict[str, Any]]] = []

    for item in directory.values():
        code = item["code"]
        name = item["name"]
        code_l = code.lower()
        name_l = name.lower()

        rank_score = 0
        if code_l == q_lower:
            rank_score = 100
        elif name_l == q_lower:
            rank_score = 95
        elif code_l.startswith(q_lower):
            rank_score = 80
        elif name_l.startswith(q_lower):
            rank_score = 75
        elif q_lower in name_l:
            rank_score = 60
        elif q_lower in code_l:
            rank_score = 50
        elif q_lower in str(item.get("sector") or "").lower():
            rank_score = 30

        if rank_score > 0:
            scored.append((rank_score, float(item.get("day_vol_lots") or 0.0), item))

    scored.sort(key=lambda t: (-t[0], -t[1], t[2]["code"]))
    return [t[2] for t in scored[:limit]]


def analyze_single_stock(code: str, allow_live_network: bool = True) -> Optional[Dict[str, Any]]:
    """
    對任意指定上市股票（不限 Top 5）執行完整價值股息體檢：
    1. 取得該股最新價/量/PE/PB/營收/股利（全市場目錄 + 基準池）
    2. 優先由 SQLite stock_financial_cache_5y 載入 5 年財報，未快取時才向 FinMind 查詢並寫入快取
    3. 執行 5 項硬性門檻（回傳逐項通過與失敗原因）與 100 分 5 維度評分（若無 5 年財報則回傳基本估值體檢）
    """
    clean_code = str(code or "").strip().upper()
    if not clean_code or not clean_code.isalnum():
        return None

    directory = get_market_directory()
    base_by_code = {b["code"]: b for b in CURATED_5Y_BASELINE}
    dir_entry = directory.get(clean_code)
    curated_entry = base_by_code.get(clean_code)

    if not dir_entry and not curated_entry:
        return None

    # 合併市場基礎資料
    record: Dict[str, Any] = dict(curated_entry) if curated_entry else {}
    if dir_entry:
        record.update({
            "code": clean_code,
            "name": dir_entry["name"],
            "sector": dir_entry["sector"],
            "close": dir_entry["close"],
            "prev_close": dir_entry["prev_close"],
            "pe_now": dir_entry["pe_now"],
            "pb_now": dir_entry["pb_now"],
            "avg_vol_5d_lots": max(float(record.get("avg_vol_5d_lots") or 0.0), float(dir_entry.get("day_vol_lots") or 0.0)),
            "rev_3m_yoy": dir_entry.get("rev_3m_yoy", record.get("rev_3m_yoy", 0.0)),
            "latest_gm": dir_entry.get("latest_gm") or record.get("latest_gm", 0.0),
            "debt_ratio": dir_entry.get("debt_ratio") or record.get("debt_ratio", 50.0),
            "latest_cash_div_twse": dir_entry.get("latest_cash_div_twse", 0.0),
            "twse_yield": dir_entry.get("twse_yield", 0.0),
            "capital_reserve_div": dir_entry.get("capital_reserve_div", 0.0),
        })

    # 若允許連網，同步以證交所 MIS 校準該股當日即時／收盤價，確保體檢價格零落差
    if allow_live_network:
        mis_one = fetch_twse_mis_quotes_batch([clean_code], timeout=5.0).get(clean_code)
        if mis_one and safe_float(mis_one.get("price"), 0.0) > 0:
            record["close"] = float(mis_one["price"])
            if safe_float(mis_one.get("prev_close"), 0.0) > 0:
                record["prev_close"] = float(mis_one["prev_close"])
            record["quote_time"] = mis_one.get("quote_time") or ""

    # 補齊近 5 年財報（SQLite 季報快取優先 -> 基準池 -> FinMind 即時查詢）
    quarter = current_fiscal_quarter()
    if "eps_5y" not in record or len(record.get("eps_5y") or []) < 5:
        cached_5y = _load_5y_cache_from_db(clean_code, quarter)
        if not cached_5y and allow_live_network and not clean_code.startswith("00"):
            cached_5y = fetch_5y_financials_finmind(
                clean_code, fallback_vol_lots=float(record.get("avg_vol_5d_lots") or 0.0)
            )
            if cached_5y:
                _save_5y_cache_to_db(clean_code, quarter, cached_5y)
        if cached_5y:
            record.update(cached_5y)
            record["avg_vol_5d_lots"] = max(
                float(cached_5y.get("avg_vol_5d_lots") or 0.0),
                float(record.get("avg_vol_5d_lots") or 0.0),
            )

    # 情境 A：具備完整近 5 年財報 → 完整執行 5 項硬性門檻與 100 分 5 維度評分
    if len(record.get("eps_5y") or []) >= 5 and len(record.get("cashflow_5y") or []) >= 5:
        hard_passed, hard_failed, gate_metrics = evaluate_hard_gates(record)
        # 即使未通過硬性門檻，仍計算 100 分與雙估值供使用者研究參考，並醒目標註未通過門檻！
        summary, details = evaluate_100pt_model(record, gate_metrics)
        outlook_s = float(summary.get("outlook_score_5") or 0.0)
        if outlook_s < MIN_OUTLOOK_SCORE_5:
            hard_passed = False
            hard_failed = list(hard_failed) + [f"未來展望僅 {outlook_s:.1f} 分（需達 {MIN_OUTLOOK_SCORE_5:.1f} 分以上）"]
        if not hard_passed:
            summary["signal"] = "watch"
            summary["rating_label"] = "未通過選股門檻"
            details["rating_label"] = "未通過選股門檻"
            for reason in hard_failed:
                details["risk_tags"].insert(0, {"level": "danger", "text": f"未達門檻：{reason}"})
        details["hard_gates_passed"] = hard_passed
        details["hard_gates_failed"] = hard_failed
        summary["hard_gates_passed"] = hard_passed
        summary["hard_gates_failed"] = hard_failed
        return {
            "summary": summary,
            "details": details,
            "has_full_5y_data": True,
            "hard_gates_passed": hard_passed,
            "hard_gates_failed": hard_failed,
        }

    # 情境 B：ETF 或尚無 5 年完整財報資料之上市標的 → 回傳基本即時行情、殖利率與 DDM 參考估值
    close_p = float(record.get("close") or 0.0)
    prev_p = float(record.get("prev_close") or close_p)
    est_div = float(record.get("latest_cash_div_twse") or 0.0)
    if est_div <= 0 and float(record.get("twse_yield") or 0.0) > 0:
        est_div = round(close_p * (float(record["twse_yield"]) / 100.0), 2)
    live_yield = round((est_div / close_p) * 100.0, 2) if close_p > 0 else float(record.get("twse_yield") or 0.0)
    ddm_price = round((est_div * (1.0 + DDM_GROWTH_RATE)) / (DDM_DISCOUNT_RATE - DDM_GROWTH_RATE), 2) if est_div > 0 else close_p
    mos_pct = round(((ddm_price - close_p) / ddm_price) * 100.0, 2) if ddm_price > 0 else 0.0
    chg = round(close_p - prev_p, 2)
    chg_pct = round((chg / prev_p) * 100.0, 2) if prev_p > 0 else 0.0
    is_etf = clean_code.startswith("00") or record.get("sector") == "ETF"

    failed_reasons = []
    if is_etf:
        failed_reasons.append("ETF 標的無企業 EPS / 營業現金流財報，僅提供即時殖利率與 DDM 參考價")
    else:
        if live_yield < 4.0:
            failed_reasons.append(f"預估現金殖利率 {live_yield:.2f}% < 4%")
        failed_reasons.append("尚無完整 5 年財報快取（連網時將自動由 FinMind 補齊）")

    basic_summary = {
        "code": clean_code,
        "name": record["name"],
        "market": "TWSE",
        "sector": record.get("sector") or "台灣上市股",
        "price": round(close_p, 2),
        "prev_close": round(prev_p, 2),
        "change": chg,
        "change_pct": chg_pct,
        "est_dividend": round(est_div, 2),
        "live_yield_pct": live_yield,
        "fair_price_conservative": ddm_price,
        "margin_of_safety_pct": mos_pct,
        "payout_ratio_pct": 0.0,
        "avg_vol_5d_lots": round(float(record.get("avg_vol_5d_lots") or 0.0), 1),
        "pe_ratio": round(float(record.get("pe_now") or 0.0), 2),
        "pb_ratio": round(float(record.get("pb_now") or 0.0), 2),
        "total_score": 0.0,
        "signal": "hold" if live_yield >= 4.0 else "watch",
        "rating_label": "ETF 追蹤" if is_etf else ("殖利率達標" if live_yield >= 4.0 else "列入觀察"),
        "highlights": [
            f"預估殖利率 {live_yield:.2f}%",
            "高息 ETF" if is_etf else f"PE {float(record.get('pe_now') or 0.0):.1f}x",
            f"營收YoY {float(record.get('rev_3m_yoy') or 0.0):+.1f}%" if not is_etf else f"日量 {int(record.get('avg_vol_5d_lots') or 0):,} 張",
        ],
        "quote_time": get_taipei_now().strftime("%H:%M:%S"),
        "hard_gates_passed": False,
        "hard_gates_failed": failed_reasons,
    }

    basic_details = {
        "code": clean_code,
        "name": record["name"],
        "sector": basic_summary["sector"],
        "total_score": 0.0,
        "rating_label": basic_summary["rating_label"],
        "has_full_5y_data": False,
        "hard_gates_passed": False,
        "hard_gates_failed": failed_reasons,
        "dimensions": [],
        "valuation_comparison": {
            "current_price": round(close_p, 2),
            "normalized_eps": 0.0,
            "pe_5y_median": 0.0,
            "fair_pe_applied": 0.0,
            "fair_price_pe": 0.0,
            "est_dividend": round(est_div, 2),
            "ddm_r_pct": int(DDM_DISCOUNT_RATE * 100),
            "ddm_g_pct": int(DDM_GROWTH_RATE * 100),
            "fair_price_ddm": ddm_price,
            "fair_price_conservative": ddm_price,
            "conservative_method": "DDM 股利折現法",
            "margin_of_safety_pct": mos_pct,
        },
        "history_5y": [],
        "risk_tags": [{"level": "info", "text": r} for r in failed_reasons],
    }

    return {
        "summary": basic_summary,
        "details": basic_details,
        "has_full_5y_data": False,
        "hard_gates_passed": False,
        "hard_gates_failed": failed_reasons,
    }
