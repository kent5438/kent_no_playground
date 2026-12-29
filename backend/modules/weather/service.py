"""
Module 1: 中央氣象署 (CWA) 與即時氣象預報服務模組
- 支援台灣各縣市鄉鎮區切換 (預設：新竹縣竹東鎮)
- 即時資料來源優先順序：
  1. 天氣預報：已設定 CWA_API_KEY 時串接中央氣象署 Open Data API + Open-Meteo 逐時/每週資料；否則以 Open-Meteo 即時預報
  2. 空氣品質 (與中央氣象署官網同步，皆採用台灣環境部地面測站)：
     (a) 已設定 MOENV_API_KEY：環境部開放資料平臺 AQX_P_432 官方即時監測 API
     (b) 免金鑰預設：環境部空氣品質監測網官方公開測站即時資料 (airtw.moenv.gov.tw)
     (c) 網路無法連線環境部時：Open-Meteo 24h 逐時污染物依台灣環境部 2025+ 官方公式與移動平均折算
  3. 僅在完全斷網無法連線時，才降級為離線備援模型
"""
import hashlib
import json
import math
import re
import ssl
import sys
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timedelta
from typing import Dict, Any, List, Optional, Tuple

from backend.core.cache import get_taipei_now, memory_cache
from backend.core.config import Config
from backend.core.database import get_db, get_settings
from backend.core.module_registry import BaseModule

# 空氣品質更新策略（每次開啟自動即時重抓，並搭配每日 06:00 與 16:00 排程）
AQI_UPDATE_HOURS = (6, 16)
AQI_SCHEDULE_LABEL = "開啟即重抓 · 每日 06:00 / 16:00 排程"
AQI_SCHEMA_VERSION = 2

# 台灣完整縣市與熱門鄉鎮區清單 (含座標，連動外食推薦也可一鍵同步)
TAIWAN_LOCATIONS: Dict[str, List[Dict[str, Any]]] = {
    "新竹縣": [
        {"town": "竹東鎮", "lat": 24.7376, "lng": 121.0887},
        {"town": "竹北市", "lat": 24.8383, "lng": 121.0086},
        {"town": "湖口鄉", "lat": 24.9039, "lng": 121.0436},
        {"town": "新豐鄉", "lat": 24.8996, "lng": 120.9840},
        {"town": "新埔鎮", "lat": 24.8280, "lng": 121.0728},
        {"town": "關西鎮", "lat": 24.7924, "lng": 121.1764},
        {"town": "芎林鄉", "lat": 24.7755, "lng": 121.0805},
        {"town": "寶山鄉", "lat": 24.7610, "lng": 120.9885},
        {"town": "北埔鄉", "lat": 24.6997, "lng": 121.0583},
        {"town": "橫山鄉", "lat": 24.7208, "lng": 121.1162},
        {"town": "峨眉鄉", "lat": 24.6875, "lng": 121.0169},
        {"town": "尖石鄉", "lat": 24.7069, "lng": 121.2028},
        {"town": "五峰鄉", "lat": 24.6290, "lng": 121.1011},
    ],
    "新竹市": [
        {"town": "東區", "lat": 24.7887, "lng": 121.0003},
        {"town": "北區", "lat": 24.8165, "lng": 120.9571},
        {"town": "香山區", "lat": 24.7634, "lng": 120.9248},
    ],
    "臺北市": [
        {"town": "信義區", "lat": 25.0330, "lng": 121.5654},
        {"town": "大安區", "lat": 25.0268, "lng": 121.5435},
        {"town": "中山區", "lat": 25.0645, "lng": 121.5256},
        {"town": "內湖區", "lat": 25.0830, "lng": 121.5944},
        {"town": "中正區", "lat": 25.0324, "lng": 121.5183},
        {"town": "士林區", "lat": 25.0928, "lng": 121.5198},
    ],
    "新北市": [
        {"town": "板橋區", "lat": 25.0114, "lng": 121.4581},
        {"town": "新店區", "lat": 24.9675, "lng": 121.5419},
        {"town": "中和區", "lat": 24.9994, "lng": 121.4939},
        {"town": "淡水區", "lat": 25.1695, "lng": 121.4411},
        {"town": "林口區", "lat": 25.0775, "lng": 121.3894},
    ],
    "桃園市": [
        {"town": "中壢區", "lat": 24.9652, "lng": 121.2249},
        {"town": "桃園區", "lat": 24.9937, "lng": 121.3010},
        {"town": "龍潭區", "lat": 24.8633, "lng": 121.2133},
        {"town": "楊梅區", "lat": 24.9094, "lng": 121.1458},
    ],
    "苗栗縣": [
        {"town": "頭份市", "lat": 24.6868, "lng": 120.9056},
        {"town": "竹南鎮", "lat": 24.6852, "lng": 120.8736},
        {"town": "苗栗市", "lat": 24.5602, "lng": 120.8214},
    ],
    "臺中市": [
        {"town": "西屯區", "lat": 24.1652, "lng": 120.6358},
        {"town": "北屯區", "lat": 24.1823, "lng": 120.6865},
        {"town": "南屯區", "lat": 24.1387, "lng": 120.6409},
        {"town": "西區", "lat": 24.1414, "lng": 120.6632},
    ],
    "臺南市": [
        {"town": "東區", "lat": 22.9804, "lng": 120.2240},
        {"town": "中西區", "lat": 22.9922, "lng": 120.1974},
        {"town": "永康區", "lat": 23.0258, "lng": 120.2546},
        {"town": "善化區", "lat": 23.1333, "lng": 120.2968},
    ],
    "高雄市": [
        {"town": "左營區", "lat": 22.6901, "lng": 120.2930},
        {"town": "鼓山區", "lat": 22.6487, "lng": 120.2747},
        {"town": "三民區", "lat": 22.6484, "lng": 120.3282},
        {"town": "前鎮區", "lat": 22.5880, "lng": 120.3081},
    ],
    "宜蘭縣": [
        {"town": "宜蘭市", "lat": 24.7570, "lng": 121.7530},
        {"town": "羅東鎮", "lat": 24.6768, "lng": 121.7669},
        {"town": "礁溪鄉", "lat": 24.8240, "lng": 121.7712},
    ],
    "花蓮縣": [
        {"town": "花蓮市", "lat": 23.9872, "lng": 121.6016},
        {"town": "吉安鄉", "lat": 23.9631, "lng": 121.5646},
    ],
}

WIND_DIRECTIONS = ["東北風", "偏東風", "北北東風", "東北東風", "偏北風", "東南東風"]
WEATHER_CONDITIONS = [
    {"pop_max": 15, "desc": "晴時多雲", "icon": "☀️"},
    {"pop_max": 30, "desc": "多雲時晴", "icon": "🌤️"},
    {"pop_max": 50, "desc": "多雲短暫陣雨", "icon": "⛅"},
    {"pop_max": 75, "desc": "陰短暫陣雨", "icon": "🌧️"},
    {"pop_max": 100, "desc": "陰有陣雨", "icon": "⛈️"},
]


def wind_deg_to_zh(deg: Optional[float]) -> str:
    """將風向角度 (0-360°) 轉換為標準中文八方位風向。"""
    if deg is None:
        return "偏東風"
    dirs = ["北風", "東北風", "東風", "東南風", "南風", "西南風", "西風", "西北風"]
    idx = int(((float(deg) + 22.5) % 360) // 45)
    return dirs[idx]


def wind_ms_to_beaufort(ms: float) -> int:
    """依據中央氣象署蒲福風級標準，由風速 (m/s) 換算風力級數。"""
    thresholds = [0.3, 1.6, 3.4, 5.5, 8.0, 10.8, 13.9, 17.2, 20.8, 24.5, 28.5, 32.7]
    for scale, limit in enumerate(thresholds):
        if ms < limit:
            return scale
    return 12


def wmo_code_to_zh(code: Optional[int], is_night: bool = False) -> Tuple[str, str]:
    """將 WMO 國際氣象代碼轉換為繁體中文天氣描述與圖示。"""
    c = int(code) if code is not None else 2
    if c == 0:
        return ("晴朗無雲", "🌙" if is_night else "☀️")
    if c == 1:
        return ("晴時多雲", "🌙" if is_night else "🌤️")
    if c == 2:
        return ("多雲時晴", "☁️" if is_night else "⛅")
    if c == 3:
        return ("陰天多雲", "☁️")
    if c in (45, 48):
        return ("有霧或靄", "🌫️")
    if c in (51, 53, 55, 56, 57):
        return ("陰有毛毛雨", "🌦️")
    if c in (61, 80):
        return ("短暫小雨", "🌧️")
    if c in (63, 81):
        return ("陰有陣雨", "🌧️")
    if c in (65, 66, 67, 82):
        return ("陰有大雨", "🌧️")
    if c in (95, 96, 99):
        return ("雷陣雨", "⛈️")
    return ("多雲", "⛅")


# 台灣環境部 (MOENV) 官方空氣品質監測網公開測站對照表 (airtw.moenv.gov.tw WebWidget SiteID)
# 註：中央氣象署官網「空氣品質監測」即直接採用台灣環境部地面測站即時資料
MOENV_WIDGET_STATIONS: List[Dict[str, Any]] = [
    # 基隆市 / 臺北市 / 新北市
    {"site_id": 46, "sitename": "基隆", "county": "基隆市", "lat": 25.1292, "lng": 121.7601},
    {"site_id": 11, "sitename": "中山", "county": "臺北市", "lat": 25.0624, "lng": 121.5265},
    {"site_id": 29, "sitename": "松山", "county": "臺北市", "lat": 25.0500, "lng": 121.5786},
    {"site_id": 16, "sitename": "古亭", "county": "臺北市", "lat": 25.0206, "lng": 121.5296},
    {"site_id": 5, "sitename": "士林", "county": "臺北市", "lat": 25.1054, "lng": 121.5153},
    {"site_id": 62, "sitename": "萬華", "county": "臺北市", "lat": 25.0465, "lng": 121.5080},
    {"site_id": 54, "sitename": "陽明", "county": "臺北市", "lat": 25.1827, "lng": 121.5296},
    {"site_id": 30, "sitename": "板橋", "county": "新北市", "lat": 25.0130, "lng": 121.4587},
    {"site_id": 56, "sitename": "新店", "county": "新北市", "lat": 24.9772, "lng": 121.5378},
    {"site_id": 4, "sitename": "土城", "county": "新北市", "lat": 24.9825, "lng": 121.4519},
    {"site_id": 57, "sitename": "新莊", "county": "新北市", "lat": 25.0380, "lng": 121.4325},
    {"site_id": 2, "sitename": "三重", "county": "新北市", "lat": 25.0726, "lng": 121.4938},
    {"site_id": 22, "sitename": "汐止", "county": "新北市", "lat": 25.0662, "lng": 121.6408},
    {"site_id": 48, "sitename": "淡水", "county": "新北市", "lat": 25.1645, "lng": 121.4492},
    {"site_id": 31, "sitename": "林口", "county": "新北市", "lat": 25.0772, "lng": 121.3769},
    {"site_id": 61, "sitename": "萬里", "county": "新北市", "lat": 25.1797, "lng": 121.6899},
    {"site_id": 96, "sitename": "富貴角", "county": "新北市", "lat": 25.2986, "lng": 121.5367},
    # 桃園市 / 新竹縣市 / 苗栗縣
    {"site_id": 43, "sitename": "桃園", "county": "桃園市", "lat": 24.9947, "lng": 121.3050},
    {"site_id": 12, "sitename": "中壢", "county": "桃園市", "lat": 24.9533, "lng": 121.2217},
    {"site_id": 18, "sitename": "平鎮", "county": "桃園市", "lat": 24.9528, "lng": 121.2040},
    {"site_id": 73, "sitename": "龍潭", "county": "桃園市", "lat": 24.8639, "lng": 121.2164},
    {"site_id": 8, "sitename": "大園", "county": "桃園市", "lat": 25.0603, "lng": 121.2018},
    {"site_id": 76, "sitename": "觀音", "county": "桃園市", "lat": 25.0355, "lng": 121.0828},
    {"site_id": 24, "sitename": "竹東", "county": "新竹縣", "lat": 24.7409, "lng": 121.0889},
    {"site_id": 52, "sitename": "湖口", "county": "新竹縣", "lat": 24.9001, "lng": 121.0387},
    {"site_id": 55, "sitename": "新竹", "county": "新竹市", "lat": 24.8056, "lng": 120.9720},
    {"site_id": 72, "sitename": "頭份", "county": "苗栗縣", "lat": 24.6970, "lng": 120.8986},
    {"site_id": 41, "sitename": "苗栗", "county": "苗栗縣", "lat": 24.5653, "lng": 120.8202},
    {"site_id": 3, "sitename": "三義", "county": "苗栗縣", "lat": 24.3830, "lng": 120.7588},
    # 臺中市 / 彰化縣 / 南投縣 / 雲林縣 / 嘉義縣市
    {"site_id": 25, "sitename": "西屯", "county": "臺中市", "lat": 24.1622, "lng": 120.6169},
    {"site_id": 28, "sitename": "忠明", "county": "臺中市", "lat": 24.1520, "lng": 120.6411},
    {"site_id": 7, "sitename": "大里", "county": "臺中市", "lat": 24.0996, "lng": 120.6777},
    {"site_id": 74, "sitename": "豐原", "county": "臺中市", "lat": 24.2566, "lng": 120.7417},
    {"site_id": 26, "sitename": "沙鹿", "county": "臺中市", "lat": 24.2256, "lng": 120.5688},
    {"site_id": 64, "sitename": "彰化", "county": "彰化縣", "lat": 24.0660, "lng": 120.5415},
    {"site_id": 37, "sitename": "南投", "county": "南投縣", "lat": 23.9130, "lng": 120.6853},
    {"site_id": 42, "sitename": "埔里", "county": "南投縣", "lat": 23.9688, "lng": 120.9679},
    {"site_id": 23, "sitename": "竹山", "county": "南投縣", "lat": 23.7564, "lng": 120.6773},
    {"site_id": 14, "sitename": "斗六", "county": "雲林縣", "lat": 23.7119, "lng": 120.5450},
    {"site_id": 47, "sitename": "崙背", "county": "雲林縣", "lat": 23.7575, "lng": 120.3487},
    {"site_id": 49, "sitename": "麥寮", "county": "雲林縣", "lat": 23.7535, "lng": 120.2518},
    {"site_id": 63, "sitename": "嘉義", "county": "嘉義市", "lat": 23.4628, "lng": 120.4408},
    {"site_id": 58, "sitename": "新港", "county": "嘉義縣", "lat": 23.5548, "lng": 120.3455},
    # 臺南市 / 高雄市 / 屏東縣
    {"site_id": 67, "sitename": "臺南", "county": "臺南市", "lat": 22.9846, "lng": 120.2026},
    {"site_id": 20, "sitename": "安南", "county": "臺南市", "lat": 23.0483, "lng": 120.2183},
    {"site_id": 50, "sitename": "善化", "county": "臺南市", "lat": 23.1151, "lng": 120.2971},
    {"site_id": 59, "sitename": "新營", "county": "臺南市", "lat": 23.3056, "lng": 120.3173},
    {"site_id": 17, "sitename": "左營", "county": "高雄市", "lat": 22.6749, "lng": 120.2929},
    {"site_id": 35, "sitename": "前金", "county": "高雄市", "lat": 22.6326, "lng": 120.2881},
    {"site_id": 36, "sitename": "前鎮", "county": "高雄市", "lat": 22.6054, "lng": 120.3076},
    {"site_id": 51, "sitename": "復興", "county": "高雄市", "lat": 22.6087, "lng": 120.3120},
    {"site_id": 68, "sitename": "鳳山", "county": "高雄市", "lat": 22.6274, "lng": 120.3581},
    {"site_id": 13, "sitename": "仁武", "county": "高雄市", "lat": 22.6891, "lng": 120.3326},
    {"site_id": 60, "sitename": "楠梓", "county": "高雄市", "lat": 22.7337, "lng": 120.3283},
    {"site_id": 9, "sitename": "大寮", "county": "高雄市", "lat": 22.5657, "lng": 120.4251},
    {"site_id": 10, "sitename": "小港", "county": "高雄市", "lat": 22.5658, "lng": 120.3377},
    {"site_id": 32, "sitename": "林園", "county": "高雄市", "lat": 22.4795, "lng": 120.4118},
    {"site_id": 40, "sitename": "美濃", "county": "高雄市", "lat": 22.8836, "lng": 120.5305},
    {"site_id": 38, "sitename": "屏東", "county": "屏東縣", "lat": 22.6731, "lng": 120.4880},
    {"site_id": 39, "sitename": "恆春", "county": "屏東縣", "lat": 21.9581, "lng": 120.7890},
    # 宜蘭縣 / 花蓮縣 / 臺東縣 / 離島
    {"site_id": 27, "sitename": "宜蘭", "county": "宜蘭縣", "lat": 24.7479, "lng": 121.7464},
    {"site_id": 15, "sitename": "冬山", "county": "宜蘭縣", "lat": 24.6322, "lng": 121.7929},
    {"site_id": 33, "sitename": "花蓮", "county": "花蓮縣", "lat": 23.9713, "lng": 121.5998},
    {"site_id": 66, "sitename": "臺東", "county": "臺東縣", "lat": 22.7554, "lng": 121.1505},
    {"site_id": 34, "sitename": "金門", "county": "金門縣", "lat": 24.4321, "lng": 118.3123},
    {"site_id": 45, "sitename": "馬祖", "county": "連江縣", "lat": 26.1605, "lng": 119.9499},
]

# 台灣環境部 2025 年（民國 114 年 1 月 1 日起）正式實施之 AQI 污染物副指標對照表
# 參考：https://air.moenv.gov.tw/envtopics/AirQuality_1.aspx
_MOENV_PM25_BP: List[Tuple[float, float, int, int]] = [
    (0.0, 12.4, 0, 50),
    (12.5, 30.4, 51, 100),
    (30.5, 50.4, 101, 150),
    (50.5, 125.4, 151, 200),
    (125.5, 225.4, 201, 300),
    (225.5, 325.4, 301, 400),
    (325.5, 500.4, 401, 500),
]
_MOENV_PM10_BP: List[Tuple[float, float, int, int]] = [
    (0.0, 30.0, 0, 50),
    (31.0, 75.0, 51, 100),
    (76.0, 190.0, 101, 150),
    (191.0, 354.0, 151, 200),
    (355.0, 424.0, 201, 300),
    (425.0, 504.0, 301, 400),
    (505.0, 604.0, 401, 500),
]
_MOENV_O3_8HR_BP: List[Tuple[float, float, int, int]] = [
    (0.0, 54.0, 0, 50),
    (55.0, 70.0, 51, 100),
    (71.0, 85.0, 101, 150),
    (86.0, 105.0, 151, 200),
    (106.0, 200.0, 201, 300),
]
_MOENV_O3_1HR_BP: List[Tuple[float, float, int, int]] = [
    (101.0, 134.0, 101, 150),
    (135.0, 204.0, 151, 200),
    (205.0, 404.0, 201, 300),
    (405.0, 504.0, 301, 400),
    (505.0, 604.0, 401, 500),
]
_MOENV_NO2_1HR_BP: List[Tuple[float, float, int, int]] = [
    (0.0, 21.0, 0, 50),
    (22.0, 100.0, 51, 100),
    (101.0, 360.0, 101, 150),
    (361.0, 649.0, 151, 200),
    (650.0, 1249.0, 201, 300),
    (1250.0, 1649.0, 301, 400),
    (1650.0, 2049.0, 401, 500),
]
_MOENV_SO2_1HR_BP: List[Tuple[float, float, int, int]] = [
    (0.0, 8.0, 0, 50),
    (9.0, 65.0, 51, 100),
    (66.0, 160.0, 101, 150),
    (161.0, 304.0, 151, 200),
]
_MOENV_CO_8HR_BP: List[Tuple[float, float, int, int]] = [
    (0.0, 4.4, 0, 50),
    (4.5, 9.4, 51, 100),
    (9.5, 12.4, 101, 150),
    (12.5, 15.4, 151, 200),
    (15.5, 30.4, 201, 300),
    (30.5, 40.4, 301, 400),
    (40.5, 50.4, 401, 500),
]


def _urlopen_read(req: urllib.request.Request, timeout: int = 8, allow_ssl_fallback: bool = False) -> bytes:
    """讀取 HTTP 回應內容；台灣政府站台若於精簡執行環境發生憑證鏈驗證錯誤，選擇性以相容 SSL 重試。"""
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return resp.read()
    except urllib.error.URLError as exc:
        if allow_ssl_fallback and isinstance(exc.reason, ssl.SSLCertVerificationError):
            sys.stderr.write(f"[Weather/AQI] SSL 憑證驗證失敗 ({req.full_url})，改以相容憑證連線重試\n")
            ctx = ssl._create_unverified_context()
            with urllib.request.urlopen(req, timeout=timeout, context=ctx) as resp:
                return resp.read()
        raise


def _truncate_for_aqi(val: float, decimals: int = 0) -> float:
    """依環境部官方規範對污染物濃度無條件捨去至指定小數位，避免級距交界出現斷層。"""
    v = max(0.0, float(val))
    factor = 10 ** decimals
    return math.floor(v * factor + 1e-9) / factor


def _interp_aqi(
    val: float,
    breakpoints: List[Tuple[float, float, int, int]],
    decimals: int = 0,
    max_cap: Optional[int] = None,
) -> int:
    """依台灣環境部官方分段線性內插公式計算單項污染物副指標 AQI。"""
    if not breakpoints:
        return 0
    v = _truncate_for_aqi(val, decimals=decimals)
    if v < breakpoints[0][0]:
        return 0
    for c_lo, c_hi, i_lo, i_hi in breakpoints:
        if v <= c_hi:
            if c_hi <= c_lo:
                return i_hi
            return int(round(((i_hi - i_lo) / (c_hi - c_lo)) * (v - c_lo) + i_lo))
    return max_cap if max_cap is not None else breakpoints[-1][3]


def calc_taiwan_aqi_detail(
    pm25: Optional[float] = None,
    pm10: Optional[float] = None,
    ozone_8hr_ppb: Optional[float] = None,
    *,
    ozone_1hr_ppb: Optional[float] = None,
    no2_ppb: Optional[float] = None,
    so2_ppb: Optional[float] = None,
    co_ppm: Optional[float] = None,
) -> Tuple[int, str]:
    """
    依據台灣環境部 (MOENV) 2025 年新版 AQI 標準，回傳 (AQI, 指標污染物名稱)。
    註：依環境部規範，AQI <= 50（良好）時不列指標污染物（回傳空字串）。
    """
    sub_indices: List[Tuple[int, str]] = []
    if pm25 is not None:
        sub_indices.append((_interp_aqi(pm25, _MOENV_PM25_BP, decimals=1), "細懸浮微粒"))
    if pm10 is not None:
        sub_indices.append((_interp_aqi(pm10, _MOENV_PM10_BP, decimals=0), "懸浮微粒"))
    if ozone_8hr_ppb is not None:
        sub_indices.append((_interp_aqi(ozone_8hr_ppb, _MOENV_O3_8HR_BP, decimals=0, max_cap=300), "臭氧八小時"))
    if ozone_1hr_ppb is not None:
        o3_1h_idx = _interp_aqi(ozone_1hr_ppb, _MOENV_O3_1HR_BP, decimals=0)
        if o3_1h_idx > 0:
            sub_indices.append((o3_1h_idx, "臭氧"))
    if no2_ppb is not None:
        sub_indices.append((_interp_aqi(no2_ppb, _MOENV_NO2_1HR_BP, decimals=0), "二氧化氮"))
    if so2_ppb is not None:
        sub_indices.append((_interp_aqi(so2_ppb, _MOENV_SO2_1HR_BP, decimals=0, max_cap=200), "二氧化硫"))
    if co_ppm is not None:
        sub_indices.append((_interp_aqi(co_ppm, _MOENV_CO_8HR_BP, decimals=1), "一氧化碳"))

    if not sub_indices:
        return (0, "")
    best_aqi, best_pollutant = max(sub_indices, key=lambda item: item[0])
    return (best_aqi, best_pollutant if best_aqi > 50 else "")


def calc_taiwan_aqi_from_pollutants(
    pm25: float,
    pm10: float,
    ozone_ppb: float,
    *,
    ozone_1hr_ppb: Optional[float] = None,
    no2_ppb: Optional[float] = None,
    so2_ppb: Optional[float] = None,
    co_ppm: Optional[float] = None,
) -> int:
    """依據台灣環境部 (MOENV) 2025 年新版 AQI 標準，由 PM2.5 / PM10 / O3（及選填氣態污染物）計算 AQI。"""
    aqi_val, _ = calc_taiwan_aqi_detail(
        pm25=pm25,
        pm10=pm10,
        ozone_8hr_ppb=ozone_ppb,
        ozone_1hr_ppb=ozone_1hr_ppb,
        no2_ppb=no2_ppb,
        so2_ppb=so2_ppb,
        co_ppm=co_ppm,
    )
    return aqi_val


def aqi_level_info(aqi: int) -> Dict[str, str]:
    """依台灣/美國 AQI 標準回傳空氣品質等級、色系與活動建議。"""
    val = max(0, int(aqi))
    if val <= 50:
        return {
            "level": "good",
            "label": "良好",
            "advice": "空氣品質清新，適合戶外活動與開窗通風",
        }
    if val <= 100:
        return {
            "level": "moderate",
            "label": "普通",
            "advice": "一般民眾可正常戶外活動，極敏感族群稍加留意",
        }
    if val <= 150:
        return {
            "level": "sensitive",
            "label": "對敏感族群不健康",
            "advice": "過敏、氣喘族群建議減少劇烈戶外活動並備妥口罩",
        }
    if val <= 200:
        return {
            "level": "unhealthy",
            "label": "對所有族群不健康",
            "advice": "外出建議配戴口罩，減少長時間戶外運動",
        }
    if val <= 300:
        return {
            "level": "very_unhealthy",
            "label": "非常不健康",
            "advice": "應避免戶外活動，室內建議開啟空氣清淨機",
        }
    return {
        "level": "hazardous",
        "label": "危害",
        "advice": "空氣品質極差，請緊閉門窗並避免外出",
    }


def comfort_label(temp_c: float) -> str:
    if temp_c < 15:
        return "偏冷注意保暖"
    if temp_c < 20:
        return "涼爽微冷"
    if temp_c < 25:
        return "舒適宜人"
    if temp_c < 29:
        return "舒適偏暖"
    if temp_c < 33:
        return "悶熱注意防曬"
    return "高溫炎熱多補水"


class WeatherModule(BaseModule):
    module_id = "weather"
    name = "中央氣象署 (CWA) 天氣預報"
    description = "提供未來 24-48 小時逐時預報與未來 7 天每週預報（氣溫、降雨機率/降雨量、風速/風向）"

    def get_locations(self) -> Dict[str, List[Dict[str, Any]]]:
        return TAIWAN_LOCATIONS

    @staticmethod
    def _haversine_km(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
        r = 6371.0
        p1, p2 = math.radians(lat1), math.radians(lat2)
        dp = math.radians(lat2 - lat1)
        dl = math.radians(lng2 - lng1)
        a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
        return r * 2 * math.atan2(math.sqrt(a), math.sqrt(1 - a))

    @staticmethod
    def _normalize_county_name(raw_county: str) -> str:
        text = str(raw_county or "").strip()
        if not text:
            return ""
        replacements = {
            "台北市": "臺北市",
            "台中市": "臺中市",
            "台南市": "臺南市",
            "台東縣": "臺東縣",
        }
        return replacements.get(text, text)

    def resolve_coordinates_to_location(self, lat: float, lng: float) -> Dict[str, Any]:
        """
        依據 GPS 經緯度反查台灣縣市、鄉鎮市區與精簡地址標籤：
        1. 優先計算距離 TAIWAN_LOCATIONS 最近之鄉鎮作為快速基準（確保必可對應氣象與下拉清單）
        2. 嘗試透過 OpenStreetMap Nominatim 反查真實行政區與路名（timeout=4s，失敗不影響回傳）
        """
        best_county = Config.DEFAULT_COUNTY
        best_town = Config.DEFAULT_TOWN
        best_dist_km = 1e9
        for county_name, towns in TAIWAN_LOCATIONS.items():
            for item in towns:
                dist = self._haversine_km(lat, lng, float(item["lat"]), float(item["lng"]))
                if dist < best_dist_km:
                    best_dist_km = dist
                    best_county = county_name
                    best_town = item["town"]

        resolved_county = best_county
        resolved_town = best_town
        road_hint = ""
        source = "nearest_town"

        try:
            params = urllib.parse.urlencode({
                "format": "jsonv2",
                "lat": f"{lat:.6f}",
                "lon": f"{lng:.6f}",
                "zoom": "16",
                "addressdetails": "1",
                "accept-language": "zh-TW",
            })
            url = f"https://nominatim.openstreetmap.org/reverse?{params}"
            req = urllib.request.Request(
                url,
                headers={
                    "Accept": "application/json",
                    "Accept-Language": "zh-TW,zh;q=0.9",
                    "User-Agent": "PersonalDailyLifeDashboard/2.3",
                },
            )
            with urllib.request.urlopen(req, timeout=4) as resp:
                raw = json.loads(resp.read().decode("utf-8"))
            addr = raw.get("address") or {}
            cand_county = self._normalize_county_name(
                addr.get("county") or addr.get("city") or addr.get("state") or ""
            )
            cand_town = str(
                addr.get("town")
                or addr.get("suburb")
                or addr.get("city_district")
                or addr.get("district")
                or addr.get("village")
                or ""
            ).strip()
            road_hint = str(
                addr.get("road")
                or addr.get("neighbourhood")
                or addr.get("suburb")
                or ""
            ).strip()

            if cand_county in TAIWAN_LOCATIONS:
                resolved_county = cand_county
                known_towns = {t["town"] for t in TAIWAN_LOCATIONS[cand_county]}
                if cand_town in known_towns:
                    resolved_town = cand_town
                elif cand_town:
                    # 嘗試前綴比對（例如「竹東」對應「竹東鎮」）
                    matched = next(
                        (t["town"] for t in TAIWAN_LOCATIONS[cand_county] if t["town"].startswith(cand_town[:2])),
                        None,
                    )
                    if matched:
                        resolved_town = matched
                    else:
                        # 保留該縣市內距離最近的已知鄉鎮
                        sub_best = min(
                            TAIWAN_LOCATIONS[cand_county],
                            key=lambda t: self._haversine_km(lat, lng, float(t["lat"]), float(t["lng"])),
                        )
                        resolved_town = sub_best["town"]
                source = "nominatim"
            elif cand_county:
                resolved_county = cand_county
                if cand_town:
                    resolved_town = cand_town
                source = "nominatim"
        except Exception:
            pass

        short_label = f"{resolved_county}{resolved_town}"
        detail_label = f"{short_label} {road_hint}".strip() if (road_hint and road_hint not in short_label) else short_label

        return {
            "ok": True,
            "lat": round(float(lat), 6),
            "lng": round(float(lng), 6),
            "county": resolved_county,
            "town": resolved_town,
            "full_name": short_label,
            "detail_label": detail_label,
            "road": road_hint,
            "nearest_distance_km": round(best_dist_km, 2),
            "source": source,
        }

    def _resolve_coordinates(
        self,
        county: str,
        town: str,
        settings: Dict[str, Any],
        lat: Optional[float] = None,
        lng: Optional[float] = None,
    ) -> Tuple[float, float]:
        """優先使用明確傳入的 GPS 經緯度；其次使用使用者微調設定；否則查表取得該鄉鎮中心座標。"""
        if lat is not None and lng is not None:
            return float(lat), float(lng)
        if settings and settings.get("county") == county and settings.get("town") == town:
            return float(settings["lat"]), float(settings["lng"])
        for t in TAIWAN_LOCATIONS.get(county, []):
            if t["town"] == town:
                return float(t["lat"]), float(t["lng"])
        return Config.DEFAULT_LAT, Config.DEFAULT_LNG

    def _get_current_aqi_slot(self, now_dt: Optional[datetime] = None) -> str:
        """計算目前所屬之空氣品質更新時段鍵值（每日 06:00 與 16:00，Asia/Taipei）。"""
        dt = now_dt or get_taipei_now()
        if dt.hour >= 16:
            return f"{dt.strftime('%Y-%m-%d')} 16:00"
        if dt.hour >= 6:
            return f"{dt.strftime('%Y-%m-%d')} 06:00"
        prev_day = (dt - timedelta(days=1)).strftime("%Y-%m-%d")
        return f"{prev_day} 16:00"

    def _get_cached_air_quality(self, loc_key: str) -> Optional[Dict[str, Any]]:
        """優先從 RAM 或 SQLite weather_cache 讀取目前地點既有之空氣品質快取。"""
        ram_aqi, _, _ = memory_cache.get(f"aqi_{loc_key}")
        if isinstance(ram_aqi, dict) and ram_aqi.get("aqi") is not None:
            return dict(ram_aqi)

        ram_weather, _, _ = memory_cache.get(f"weather_{loc_key}")
        if isinstance(ram_weather, dict) and isinstance(ram_weather.get("air_quality"), dict):
            return dict(ram_weather["air_quality"])

        try:
            with get_db() as conn:
                row = conn.execute(
                    "SELECT payload_json FROM weather_cache WHERE location_key = ?",
                    (loc_key,),
                ).fetchone()
                if row:
                    cached_payload = json.loads(row["payload_json"])
                    if isinstance(cached_payload.get("air_quality"), dict):
                        return dict(cached_payload["air_quality"])
        except Exception:
            pass
        return None

    @staticmethod
    def _is_aqi_cache_stale_or_upgradable(aqi_obj: Any, current_slot: str) -> bool:
        """判斷既有空品快取是否過期、為離線/衛星備援或為舊版格式，應重抓環境部地面測站資料。"""
        if not isinstance(aqi_obj, dict) or aqi_obj.get("aqi") is None:
            return True
        if aqi_obj.get("schedule_slot") != current_slot:
            return True
        if aqi_obj.get("aqi_schema_version") != AQI_SCHEMA_VERSION:
            return True
        src = str(aqi_obj.get("source") or "")
        if "估算備援" in src or "衛星模式" in src:
            return True
        return False

    def _resolve_air_quality(
        self,
        county: str,
        town: str,
        lat: float,
        lng: float,
        loc_key: str,
        force_aqi_refresh: bool = False,
        is_gps: bool = False,
    ) -> Dict[str, Any]:
        """
        依每日 06:00 與 16:00 排程取得或沿用空氣品質資料：
        - 同一排程時段內（06:00–15:59 或 16:00–次日 05:59）優先沿用既有環境部地面測站實測快取
        - 跨入 06:00 / 16:00 新時段、無快取、舊版快取、僅有估算／衛星備援或強制更新時重新抓取
        """
        current_slot = self._get_current_aqi_slot()
        existing = self._get_cached_air_quality(loc_key)
        is_stale_or_upgradable = self._is_aqi_cache_stale_or_upgradable(existing, current_slot)

        if not force_aqi_refresh and existing and not is_stale_or_upgradable:
            existing.setdefault("update_schedule", AQI_SCHEDULE_LABEL)
            memory_cache.set(f"aqi_{loc_key}", existing, ttl_seconds=43200, persist_disk=False)
            return existing

        # 若既有快取為同一時段的新版 Open-Meteo 衛星備援，為避免環境部短暫異常時每次請求都連打，設定 5 分鐘升級冷卻
        if (
            not force_aqi_refresh
            and isinstance(existing, dict)
            and existing.get("schedule_slot") == current_slot
            and existing.get("aqi_schema_version") == AQI_SCHEMA_VERSION
            and "衛星模式" in str(existing.get("source") or "")
        ):
            upgrade_key = f"aqi_upgrade_attempt_{loc_key}"
            attempted, attempt_fresh, _ = memory_cache.get(upgrade_key)
            if attempted and attempt_fresh:
                existing.setdefault("update_schedule", AQI_SCHEDULE_LABEL)
                return existing
            memory_cache.set(upgrade_key, True, ttl_seconds=300, persist_disk=False)

        # 1. 第一優先：台灣環境部開放資料平臺官方地面測站 (AQX_P_432，需於 .env 設定 MOENV_API_KEY)
        live_aqi = None
        if Config.has_valid_key(Config.MOENV_API_KEY):
            live_aqi = self._fetch_air_quality_moenv(county, town, lat, lng, is_gps=is_gps)

        # 2. 第二優先（免金鑰預設）：台灣環境部空氣品質監測網官方公開測站資料（與中央氣象署官網完全同源）
        if not live_aqi:
            live_aqi = self._fetch_air_quality_moenv_widget(county, town, lat, lng, is_gps=is_gps)

        # 3. 第三備援：Open-Meteo 24 小時逐時空氣品質 API（依台灣環境部 2025+ 官方移動平均與副指標公式折算）
        if not live_aqi:
            live_aqi = self._fetch_air_quality_open_meteo(lat, lng)

        if live_aqi:
            live_aqi["schedule_slot"] = current_slot
            live_aqi["updated_at"] = get_taipei_now().isoformat()
            live_aqi["update_schedule"] = AQI_SCHEDULE_LABEL
            live_aqi["aqi_schema_version"] = AQI_SCHEMA_VERSION
            memory_cache.set(f"aqi_{loc_key}", live_aqi, ttl_seconds=43200, persist_disk=False)
            return live_aqi

        if existing:
            existing.setdefault("update_schedule", AQI_SCHEDULE_LABEL)
            return existing

        fallback_aqi = self._generate_realistic_air_quality(county, town)
        fallback_aqi["schedule_slot"] = current_slot
        fallback_aqi["updated_at"] = get_taipei_now().isoformat()
        fallback_aqi["update_schedule"] = AQI_SCHEDULE_LABEL
        fallback_aqi["aqi_schema_version"] = AQI_SCHEMA_VERSION
        return fallback_aqi

    def _refresh_weather_sync(
        self,
        county: str,
        town: str,
        lat: float,
        lng: float,
        loc_key: str,
        force_aqi_refresh: bool = False,
        is_gps: bool = False,
    ) -> Dict[str, Any]:
        """執行外部氣象 API 抓取並同步刷新 RAM 與 SQLite 磁碟快取（空氣品質依每日 06:00 / 16:00 排程更新）。"""
        # 1. 先透過 Open-Meteo 即時氣象 API 抓取該地點精確座標的真實即時天氣、36 小時逐時與 7 天預報
        live_data = self._fetch_from_open_meteo(county, town, lat, lng)
        source = "Open-Meteo 即時氣象 API (真實觀測與預報)" if live_data else ""

        # 2. 若使用者有設定 CWA_API_KEY，進一步串接中央氣象署官方預報同步覆蓋縣市摘要
        if Config.has_valid_key(Config.CWA_API_KEY):
            cwa_merged = self._fetch_from_cwa_api(county, town, base_override=live_data)
            if cwa_merged:
                live_data = cwa_merged
                source = "中央氣象署 CWA Open Data API + Open-Meteo 即時預報 (Live)"

        if live_data:
            payload = live_data
        else:
            payload = self._generate_realistic_forecast(county, town)
            source = "離線氣象備援模型 (目前無法連線至外部氣象 API)"

        # 3. 依每日 06:00 / 16:00 排程更新或沿用該鄉鎮精確座標之空氣品質（AQI / PM2.5 / PM10 / O3）
        payload["air_quality"] = self._resolve_air_quality(
            county, town, lat, lng, loc_key, force_aqi_refresh=force_aqi_refresh, is_gps=is_gps
        )

        now_iso = get_taipei_now().isoformat()
        payload["source"] = source
        payload["updated_at"] = now_iso
        payload["cached"] = False

        with get_db() as conn:
            conn.execute(
                """
                INSERT OR REPLACE INTO weather_cache
                (location_key, county, town, payload_json, source, updated_at)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                (loc_key, county, town, json.dumps(payload, ensure_ascii=False), source, now_iso),
            )

        memory_cache.set(f"weather_{loc_key}", payload, ttl_seconds=1200, persist_disk=False)
        return payload

    def _build_loc_key(self, county: str, town: str, lat: Optional[float] = None, lng: Optional[float] = None) -> str:
        if lat is not None and lng is not None:
            return f"gps_{float(lat):.3f}_{float(lng):.3f}"
        return f"{county}_{town}"

    def _persist_aqi_to_caches(self, loc_key: str, aqi_obj: Dict[str, Any]) -> None:
        """將最新抓回的空氣品質同步回寫至 RAM 與 SQLite weather_cache，確保重整或總覽皆保持一致。"""
        memory_cache.set(f"aqi_{loc_key}", aqi_obj, ttl_seconds=43200, persist_disk=False)

        ram_weather, _, _ = memory_cache.get(f"weather_{loc_key}")
        if isinstance(ram_weather, dict):
            updated_ram = dict(ram_weather)
            updated_ram["air_quality"] = dict(aqi_obj)
            memory_cache.set(f"weather_{loc_key}", updated_ram, ttl_seconds=1200, persist_disk=False)

        try:
            with get_db() as conn:
                row = conn.execute(
                    "SELECT payload_json FROM weather_cache WHERE location_key = ?",
                    (loc_key,),
                ).fetchone()
                if row:
                    cached_payload = json.loads(row["payload_json"])
                    cached_payload["air_quality"] = dict(aqi_obj)
                    conn.execute(
                        "UPDATE weather_cache SET payload_json = ? WHERE location_key = ?",
                        (json.dumps(cached_payload, ensure_ascii=False), loc_key),
                    )
        except Exception:
            pass

    def get_air_quality_live(
        self,
        county: str = None,
        town: str = None,
        lat: Optional[float] = None,
        lng: Optional[float] = None,
        force_refresh: bool = True,
    ) -> Dict[str, Any]:
        """專屬空氣品質即時重抓介面（每次開啟頁面時呼叫，繞過排程時段快取強制取得最新實測值）。"""
        settings = get_settings()
        is_gps = lat is not None and lng is not None
        county = county or settings["county"]
        town = town or settings["town"]
        resolved_lat, resolved_lng = self._resolve_coordinates(county, town, settings, lat=lat, lng=lng)
        loc_key = self._build_loc_key(county, town, lat=lat if is_gps else None, lng=lng if is_gps else None)

        aqi_obj = self._resolve_air_quality(
            county,
            town,
            resolved_lat,
            resolved_lng,
            loc_key,
            force_aqi_refresh=force_refresh,
            is_gps=is_gps,
        )
        self._persist_aqi_to_caches(loc_key, aqi_obj)
        return {
            "ok": True,
            "location": {
                "county": county,
                "town": town,
                "full_name": f"{county}{town}",
                "lat": resolved_lat,
                "lng": resolved_lng,
                "is_gps": is_gps,
            },
            "air_quality": aqi_obj,
        }

    def get_forecast(
        self,
        county: str = None,
        town: str = None,
        force_refresh: bool = False,
        force_aqi_refresh: bool = False,
        lat: Optional[float] = None,
        lng: Optional[float] = None,
        location_label: Optional[str] = None,
    ) -> Dict[str, Any]:
        """
        雙層快取讀取（RAM 優先 + SQLite 磁碟備援 + Stale-While-Revalidate）：
        - 支援明確傳入當前 GPS 經緯度 (lat, lng) 與 location_label
        - 支援 force_aqi_refresh=True 於每次開啟時單獨即時重抓最新空氣品質
        """
        settings = get_settings()
        is_gps = lat is not None and lng is not None
        county = county or settings["county"]
        town = town or settings["town"]
        resolved_lat, resolved_lng = self._resolve_coordinates(county, town, settings, lat=lat, lng=lng)
        loc_key = self._build_loc_key(county, town, lat=lat if is_gps else None, lng=lng if is_gps else None)
        ram_key = f"weather_{loc_key}"

        def _attach_location_meta(payload_obj: Dict[str, Any]) -> Dict[str, Any]:
            loc = dict(payload_obj.get("location") or {})
            loc["county"] = county
            loc["town"] = town
            loc["full_name"] = location_label or loc.get("full_name") or f"{county}{town}"
            loc["lat"] = resolved_lat
            loc["lng"] = resolved_lng
            loc["is_gps"] = is_gps
            payload_obj["location"] = loc
            return payload_obj

        if force_refresh:
            res = self._refresh_weather_sync(
                county, town, resolved_lat, resolved_lng, loc_key, force_aqi_refresh=True, is_gps=is_gps
            )
            return _attach_location_meta(res)

        current_aqi_slot = self._get_current_aqi_slot()

        # 1. RAM 記憶體快取優先
        ram_val, ram_fresh, _ = memory_cache.get(ram_key)
        if ram_val is not None:
            is_mock = "模擬資料" in (ram_val.get("source") or "") or "離線" in (ram_val.get("source") or "")
            aqi_obj = ram_val.get("air_quality")
            aqi_stale = self._is_aqi_cache_stale_or_upgradable(aqi_obj, current_aqi_slot)
            data = dict(ram_val)
            if force_aqi_refresh:
                fresh_aqi = self._resolve_air_quality(
                    county, town, resolved_lat, resolved_lng, loc_key, force_aqi_refresh=True, is_gps=is_gps
                )
                self._persist_aqi_to_caches(loc_key, fresh_aqi)
                data["air_quality"] = dict(fresh_aqi)
            else:
                if not data.get("air_quality"):
                    data["air_quality"] = self._generate_realistic_air_quality(county, town)
                data["air_quality"] = dict(data["air_quality"])
                data["air_quality"].setdefault("update_schedule", AQI_SCHEDULE_LABEL)

            if (not ram_fresh) or is_mock or (aqi_stale and not force_aqi_refresh):
                memory_cache.trigger_background(
                    f"weather_refresh_{loc_key}",
                    lambda: self._refresh_weather_sync(
                        county, town, resolved_lat, resolved_lng, loc_key, force_aqi_refresh=aqi_stale, is_gps=is_gps
                    ),
                )
            data["cached"] = not force_aqi_refresh
            data["cache_layer"] = "ram_with_live_aqi" if force_aqi_refresh else "ram"
            return _attach_location_meta(data)

        # 2. 冷啟動磁碟備援（SQLite weather_cache）
        with get_db() as conn:
            row = conn.execute(
                "SELECT payload_json, source, updated_at FROM weather_cache WHERE location_key = ?",
                (loc_key,),
            ).fetchone()
            if row:
                data = json.loads(row["payload_json"])
                updated_dt = datetime.fromisoformat(row["updated_at"])
                is_mock_cache = "模擬資料" in (row["source"] or "") or "離線" in (row["source"] or "")
                aqi_obj = data.get("air_quality")
                aqi_stale = self._is_aqi_cache_stale_or_upgradable(aqi_obj, current_aqi_slot)
                if force_aqi_refresh:
                    fresh_aqi = self._resolve_air_quality(
                        county, town, resolved_lat, resolved_lng, loc_key, force_aqi_refresh=True, is_gps=is_gps
                    )
                    data["air_quality"] = dict(fresh_aqi)
                    self._persist_aqi_to_caches(loc_key, fresh_aqi)
                else:
                    if not isinstance(aqi_obj, dict):
                        data["air_quality"] = self._generate_realistic_air_quality(county, town)
                    data["air_quality"]["update_schedule"] = AQI_SCHEDULE_LABEL

                now_ref = get_taipei_now() if updated_dt.tzinfo else datetime.now()
                is_stale = is_mock_cache or (aqi_stale and not force_aqi_refresh) or (now_ref - updated_dt >= timedelta(minutes=20))
                memory_cache.set(ram_key, data, ttl_seconds=1200, persist_disk=False)
                if is_stale:
                    memory_cache.trigger_background(
                        f"weather_refresh_{loc_key}",
                        lambda: self._refresh_weather_sync(
                            county, town, resolved_lat, resolved_lng, loc_key, force_aqi_refresh=aqi_stale, is_gps=is_gps
                        ),
                    )
                data["cached"] = not force_aqi_refresh
                data["cache_layer"] = "disk_with_live_aqi" if force_aqi_refresh else "disk_sqlite"
                return _attach_location_meta(data)

        # 3. GPS 新位置或尚未有任何快取：若為 GPS 或要求即時空品，優先同步取得真實氣象；否則快速回傳並背景更新
        if is_gps:
            res = self._refresh_weather_sync(
                county, town, resolved_lat, resolved_lng, loc_key, force_aqi_refresh=True, is_gps=True
            )
            return _attach_location_meta(res)

        bootstrap = self._generate_realistic_forecast(county, town)
        if force_aqi_refresh:
            bootstrap["air_quality"] = self._resolve_air_quality(
                county, town, resolved_lat, resolved_lng, loc_key, force_aqi_refresh=True, is_gps=is_gps
            )
        bootstrap["source"] = "離線氣象備援模型（背景同步即時氣象中）"
        bootstrap["updated_at"] = datetime.now().isoformat()
        bootstrap["cached"] = False
        bootstrap["cache_layer"] = "bootstrap"
        memory_cache.set(ram_key, bootstrap, ttl_seconds=60, persist_disk=False)
        memory_cache.trigger_background(
            f"weather_refresh_{loc_key}",
            lambda: self._refresh_weather_sync(county, town, resolved_lat, resolved_lng, loc_key, is_gps=is_gps),
        )
        return _attach_location_meta(bootstrap)

    def on_startup(self) -> None:
        """啟動預熱：將預設地點快取載入 RAM，過期則於背景更新。"""
        settings = get_settings()
        county, town = settings["county"], settings["town"]
        lat, lng = self._resolve_coordinates(county, town, settings)
        loc_key = f"{county}_{town}"
        self.get_forecast(county=county, town=town, force_refresh=False)
        memory_cache.trigger_background(
            f"weather_refresh_{loc_key}",
            lambda: self._refresh_weather_sync(county, town, lat, lng, loc_key),
        )

    @staticmethod
    def _parse_optional_float(val: Any) -> Optional[float]:
        """將環境部測站欄位安全轉為 float；維護中／空值／'-'／'ND' 一律回傳 None，不誤填 0。"""
        if val is None or isinstance(val, bool):
            return None
        s = str(val).strip().replace(",", "")
        if not s or s in ("-", "--", "ND", "N/A", "null", "None", "有效數據不足", "設備維護"):
            return None
        try:
            num = float(s)
            if math.isnan(num) or math.isinf(num):
                return None
            return num
        except Exception:
            return None

    @staticmethod
    def _normalize_pollutant_label(raw_pollutant: Any) -> str:
        """統一指標污染物顯示文字（例如將 PM2.5 / PM10 / O3 與中文全稱對齊）。"""
        text = str(raw_pollutant or "").strip()
        if not text or text in ("-", "--", "無", "None", "null"):
            return ""
        mapping = {
            "PM2.5": "細懸浮微粒 (PM2.5)",
            "細懸浮微粒": "細懸浮微粒 (PM2.5)",
            "PM10": "懸浮微粒 (PM10)",
            "懸浮微粒": "懸浮微粒 (PM10)",
            "O3": "臭氧 (O₃)",
            "臭氧": "臭氧 (O₃)",
            "O3_8hr": "臭氧八小時 (O₃)",
            "臭氧八小時": "臭氧八小時 (O₃)",
            "NO2": "二氧化氮 (NO₂)",
            "二氧化氮": "二氧化氮 (NO₂)",
            "SO2": "二氧化硫 (SO₂)",
            "二氧化硫": "二氧化硫 (SO₂)",
            "CO": "一氧化碳 (CO)",
            "一氧化碳": "一氧化碳 (CO)",
        }
        return mapping.get(text, text)

    def _rank_moenv_stations(
        self,
        stations: List[Dict[str, Any]],
        county: str,
        town: str,
        lat: float,
        lng: float,
        is_gps: bool = False,
    ) -> List[Dict[str, Any]]:
        """
        依縣市與 Haversine 真實球面距離排序環境部地面測站：
        - 非 GPS 模式下，若「同縣市」且鄉鎮市區簡稱（至少 2 字）與測站名完全相符，優先排第一
        - 否則嚴格依座標球面距離由近到遠排序，避免跨縣市同名誤配（如桃園復興區誤配高雄復興測站）
        """
        norm_county = self._normalize_county_name(county)
        town_short = str(town or "").strip().rstrip("市鎮鄉區")
        scored: List[Tuple[int, float, Dict[str, Any]]] = []

        for st in stations:
            st_lat = self._parse_optional_float(st.get("lat") if "lat" in st else st.get("latitude"))
            st_lng = self._parse_optional_float(st.get("lng") if "lng" in st else st.get("longitude"))
            dist_km = (
                self._haversine_km(lat, lng, st_lat, st_lng)
                if (st_lat is not None and st_lng is not None and st_lat > 0 and st_lng > 0)
                else 9999.0
            )
            st_name = str(st.get("sitename") or "").strip()
            st_county = self._normalize_county_name(st.get("county") or "")

            exact_priority = 1
            if (
                not is_gps
                and len(town_short) >= 2
                and st_name == town_short
                and ((norm_county and st_county == norm_county) or (not st_county and dist_km <= 25.0))
            ):
                exact_priority = 0

            scored.append((exact_priority, dist_km, st))

        scored.sort(key=lambda item: (item[0], item[1]))
        return [item[2] for item in scored]

    def _fetch_air_quality_moenv(
        self,
        county: str,
        town: str,
        lat: float,
        lng: float,
        is_gps: bool = False,
    ) -> Optional[Dict[str, Any]]:
        """串接台灣環境部開放資料平臺 (AQX_P_432) 取得距離最近之官方地面測站實測 AQI / PM2.5 / PM10 / O3。"""
        try:
            params = urllib.parse.urlencode({
                "api_key": Config.MOENV_API_KEY,
                "limit": "1000",
                "sort": "ImportDate desc",
                "format": "json",
            })
            url = f"https://data.moenv.gov.tw/api/v2/aqx_p_432?{params}"
            req = urllib.request.Request(
                url,
                headers={"Accept": "application/json", "User-Agent": "PersonalLifeDashboard/2.3"},
            )
            raw_bytes = _urlopen_read(req, timeout=8, allow_ssl_fallback=True)
            raw = json.loads(raw_bytes.decode("utf-8"))
            records = raw.get("records") or []
            if not records:
                return None

            # 轉小寫鍵名並依測站保留最新 publishtime 的有效紀錄
            latest_by_site: Dict[str, Dict[str, Any]] = {}
            for rec in records:
                if not isinstance(rec, dict):
                    continue
                norm = {str(k).strip().lower(): v for k, v in rec.items()}
                aqi_v = self._parse_optional_float(norm.get("aqi"))
                if aqi_v is None or aqi_v < 0:
                    continue
                site_name = str(norm.get("sitename") or "").strip()
                if not site_name:
                    continue
                pub_time = str(norm.get("publishtime") or "").strip()
                prev = latest_by_site.get(site_name)
                if prev is None or pub_time >= str(prev.get("publishtime") or ""):
                    latest_by_site[site_name] = norm

            if not latest_by_site:
                return None

            ranked = self._rank_moenv_stations(
                list(latest_by_site.values()), county, town, lat, lng, is_gps=is_gps
            )
            best_rec = ranked[0] if ranked else None
            if not best_rec:
                return None

            aqi_val = max(0, int(round(self._parse_optional_float(best_rec.get("aqi")) or 0)))
            pm25_hr = self._parse_optional_float(best_rec.get("pm2.5"))
            pm25_avg = self._parse_optional_float(best_rec.get("pm2.5_avg"))
            pm10_hr = self._parse_optional_float(best_rec.get("pm10"))
            pm10_avg = self._parse_optional_float(best_rec.get("pm10_avg"))
            o3_hr = self._parse_optional_float(best_rec.get("o3"))
            o3_8hr = self._parse_optional_float(best_rec.get("o3_8hr"))

            pm25 = round(pm25_hr, 1) if pm25_hr is not None else (round(pm25_avg, 1) if pm25_avg is not None else None)
            pm10 = round(pm10_hr, 1) if pm10_hr is not None else (round(pm10_avg, 1) if pm10_avg is not None else None)
            ozone_ppb = round(o3_hr, 1) if o3_hr is not None else (round(o3_8hr, 1) if o3_8hr is not None else None)

            site_name = str(best_rec.get("sitename") or town).strip()
            pub_time = str(best_rec.get("publishtime") or "").strip()
            pollutant = self._normalize_pollutant_label(best_rec.get("pollutant"))
            meta = aqi_level_info(aqi_val)
            status_label = str(best_rec.get("status") or "").strip() or meta["label"]

            return {
                "aqi": aqi_val,
                "pm2_5": pm25,
                "pm2_5_avg": round(pm25_avg, 1) if pm25_avg is not None else None,
                "pm10": pm10,
                "pm10_avg": round(pm10_avg, 1) if pm10_avg is not None else None,
                "ozone": ozone_ppb,
                "o3_8hr": round(o3_8hr, 1) if o3_8hr is not None else None,
                "ozone_unit": "ppb",
                "pollutant": pollutant,
                "station_name": f"環境部 {site_name}測站",
                "observed_at": pub_time,
                "level": meta["level"],
                "label": status_label,
                "advice": meta["advice"],
                "source": f"台灣環境部地面測站（{site_name}測站實測）",
                "source_tier": "moenv_opendata",
                "aqi_schema_version": AQI_SCHEMA_VERSION,
            }
        except Exception as exc:
            sys.stderr.write(f"[Weather/AQI] 環境部 AQX_P_432 讀取失敗: {exc}\n")
            return None

    def _get_moenv_widget_post_time(self) -> Optional[str]:
        """取得環境部空氣品質監測網最新整點發布時間（短暫快取 3 分鐘避免重複查詢）。"""
        cached_time, is_fresh, _ = memory_cache.get("moenv_widget_post_time")
        if isinstance(cached_time, str) and cached_time and is_fresh:
            return cached_time

        ajax_url = "https://airtw.moenv.gov.tw/AirQuality_APIs/ajax_Widget.aspx"
        body = urllib.parse.urlencode({"Target": "system_time"}).encode("utf-8")
        req = urllib.request.Request(
            ajax_url,
            data=body,
            headers={
                "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
                "X-Requested-With": "XMLHttpRequest",
                "Referer": "https://airtw.moenv.gov.tw/AirQuality_APIs/WebWidget.aspx",
                "Accept": "application/json, text/javascript, */*; q=0.01",
                "User-Agent": "PersonalLifeDashboard/2.3",
            },
            method="POST",
        )
        raw_bytes = _urlopen_read(req, timeout=8, allow_ssl_fallback=True)
        parsed = json.loads(raw_bytes.decode("utf-8-sig"))
        post_time = ""
        if isinstance(parsed, dict):
            post_time = str(parsed.get("tw_post_time") or parsed.get("post_time") or "").strip()
        elif isinstance(parsed, list):
            for item in parsed:
                if isinstance(item, dict) and (item.get("tw_post_time") or item.get("post_time")):
                    post_time = str(item.get("tw_post_time") or item.get("post_time")).strip()
                    break
        if post_time:
            memory_cache.set("moenv_widget_post_time", post_time, ttl_seconds=180, persist_disk=False)
            return post_time
        return None

    def _parse_moenv_widget_payload(self, raw_json: Any, site_name: str) -> Optional[Dict[str, Any]]:
        """解析環境部 ajax_Widget.aspx (Target=air_list) 回傳的測站即時 JSON。"""
        merged: Dict[str, Any] = {}
        if isinstance(raw_json, dict):
            for k, v in raw_json.items():
                merged[str(k).strip().lower()] = v
        elif isinstance(raw_json, list):
            for item in raw_json:
                if isinstance(item, dict):
                    for k, v in item.items():
                        merged[str(k).strip().lower()] = v

        aqi_num = self._parse_optional_float(merged.get("aqi"))
        if aqi_num is None or aqi_num < 0:
            return None

        aqi_val = max(0, int(round(aqi_num)))
        pm25_avg = self._parse_optional_float(merged.get("avpm25") or merged.get("pm25_avg"))
        pm25_hr = self._parse_optional_float(merged.get("pm25_fix") or merged.get("pm25"))
        pm10_avg = self._parse_optional_float(merged.get("avpm10") or merged.get("pm10_avg"))
        pm10_hr = self._parse_optional_float(merged.get("pm10_fix") or merged.get("pm10"))
        o3_8hr = self._parse_optional_float(merged.get("avo3") or merged.get("o3_8hr"))
        o3_hr = self._parse_optional_float(merged.get("o3_fix") or merged.get("o3"))

        pm25 = round(pm25_hr, 1) if pm25_hr is not None else (round(pm25_avg, 1) if pm25_avg is not None else None)
        pm10 = round(pm10_hr, 1) if pm10_hr is not None else (round(pm10_avg, 1) if pm10_avg is not None else None)
        ozone_ppb = round(o3_hr, 1) if o3_hr is not None else (round(o3_8hr, 1) if o3_8hr is not None else None)

        obs_time = str(merged.get("date") or merged.get("datatime") or merged.get("publishtime") or "").strip()
        raw_pollutant = (
            merged.get("pollutant")
            or merged.get("majorpollutant")
            or merged.get("pollutant_name")
            or ""
        )
        pollutant = self._normalize_pollutant_label(raw_pollutant)
        if not pollutant and aqi_val > 50:
            _, inferred_pollutant = calc_taiwan_aqi_detail(
                pm25=pm25_avg if pm25_avg is not None else pm25_hr,
                pm10=pm10_avg if pm10_avg is not None else pm10_hr,
                ozone_8hr_ppb=o3_8hr,
                ozone_1hr_ppb=o3_hr,
            )
            pollutant = self._normalize_pollutant_label(inferred_pollutant)

        meta = aqi_level_info(aqi_val)
        return {
            "aqi": aqi_val,
            "pm2_5": pm25,
            "pm2_5_avg": round(pm25_avg, 1) if pm25_avg is not None else None,
            "pm10": pm10,
            "pm10_avg": round(pm10_avg, 1) if pm10_avg is not None else None,
            "ozone": ozone_ppb,
            "o3_8hr": round(o3_8hr, 1) if o3_8hr is not None else None,
            "ozone_unit": "ppb",
            "pollutant": pollutant,
            "station_name": f"環境部 {site_name}測站",
            "observed_at": obs_time,
            "level": meta["level"],
            "label": meta["label"],
            "advice": meta["advice"],
            "source": f"台灣環境部地面測站（{site_name}測站實測，與中央氣象署同源）",
            "source_tier": "moenv_widget",
            "aqi_schema_version": AQI_SCHEMA_VERSION,
        }

    def _fetch_air_quality_moenv_widget_html(self, site_id: int, site_name: str) -> Optional[Dict[str, Any]]:
        """備援解析 WebWidget.aspx 頁面文字（僅於 ajax_Widget.aspx 格式異常時啟用）。"""
        url = f"https://airtw.moenv.gov.tw/AirQuality_APIs/WebWidget.aspx?site={site_id}"
        req = urllib.request.Request(
            url,
            headers={"Accept": "text/html,application/xhtml+xml", "User-Agent": "PersonalLifeDashboard/2.3"},
        )
        html = _urlopen_read(req, timeout=8, allow_ssl_fallback=True).decode("utf-8", errors="ignore")
        plain = re.sub(r"<[^>]+>", " ", html)
        plain = re.sub(r"\s+", " ", plain)

        aqi_match = re.search(
            r"AQI\s*(?:指標污染物[：:]\s*([^\s]+))?\s*(良好|普通|對敏感族群不健康|對所有族群不健康|非常不健康|危害)\s+(\d{1,3})",
            plain,
        )
        if not aqi_match:
            return None

        pollutant = self._normalize_pollutant_label(aqi_match.group(1) or "")
        aqi_val = int(aqi_match.group(3))
        time_match = re.search(r"(\d{4}/\d{2}/\d{2}\s+\d{2}:\d{2})", plain)
        pm25_hr = re.search(r"PM2\.5\s+([\d.]+)\s+小時濃度", plain)
        pm25_avg = re.search(r"PM2\.5\s+([\d.]+)\s+小時移動平均", plain)
        pm10_hr = re.search(r"PM10\s+([\d.]+)\s+小時濃度", plain)
        pm10_avg = re.search(r"PM10\s+([\d.]+)\s+小時移動平均", plain)
        o3_hr = re.search(r"O3\s+([\d.]+)\s+小時濃度", plain)
        o3_8hr = re.search(r"O3\s+([\d.]+)\s+8\s*小時移動平均", plain)

        p25_h = self._parse_optional_float(pm25_hr.group(1)) if pm25_hr else None
        p25_a = self._parse_optional_float(pm25_avg.group(1)) if pm25_avg else None
        p10_h = self._parse_optional_float(pm10_hr.group(1)) if pm10_hr else None
        p10_a = self._parse_optional_float(pm10_avg.group(1)) if pm10_avg else None
        o3_h = self._parse_optional_float(o3_hr.group(1)) if o3_hr else None
        o3_a = self._parse_optional_float(o3_8hr.group(1)) if o3_8hr else None

        meta = aqi_level_info(aqi_val)
        return {
            "aqi": aqi_val,
            "pm2_5": round(p25_h, 1) if p25_h is not None else (round(p25_a, 1) if p25_a is not None else None),
            "pm2_5_avg": round(p25_a, 1) if p25_a is not None else None,
            "pm10": round(p10_h, 1) if p10_h is not None else (round(p10_a, 1) if p10_a is not None else None),
            "pm10_avg": round(p10_a, 1) if p10_a is not None else None,
            "ozone": round(o3_h, 1) if o3_h is not None else (round(o3_a, 1) if o3_a is not None else None),
            "o3_8hr": round(o3_a, 1) if o3_a is not None else None,
            "ozone_unit": "ppb",
            "pollutant": pollutant,
            "station_name": f"環境部 {site_name}測站",
            "observed_at": time_match.group(1) if time_match else "",
            "level": meta["level"],
            "label": meta["label"],
            "advice": meta["advice"],
            "source": f"台灣環境部地面測站（{site_name}測站實測，與中央氣象署同源）",
            "source_tier": "moenv_widget",
            "aqi_schema_version": AQI_SCHEMA_VERSION,
        }

    def _fetch_air_quality_moenv_widget(
        self,
        county: str,
        town: str,
        lat: float,
        lng: float,
        is_gps: bool = False,
    ) -> Optional[Dict[str, Any]]:
        """
        免 API Key 串接台灣環境部空氣品質監測網官方公開即時測站資料 (airtw.moenv.gov.tw)。
        若最近測站正在例行校驗／維護（有效數據不足），自動依距離順延嘗試次近測站（最多前 3 站）。
        """
        candidates = self._rank_moenv_stations(
            MOENV_WIDGET_STATIONS, county, town, lat, lng, is_gps=is_gps
        )[:3]
        if not candidates:
            return None

        post_time = None
        try:
            post_time = self._get_moenv_widget_post_time()
        except Exception as exc:
            sys.stderr.write(f"[Weather/AQI] 環境部監測網 system_time 讀取失敗: {exc}\n")

        ajax_url = "https://airtw.moenv.gov.tw/AirQuality_APIs/ajax_Widget.aspx"
        for st in candidates:
            site_id = int(st["site_id"])
            site_name = str(st["sitename"])
            if post_time:
                try:
                    body = urllib.parse.urlencode({
                        "Target": "air_list",
                        "SiteID": str(site_id),
                        "Datatime": post_time,
                        "Type": "home",
                    }).encode("utf-8")
                    req = urllib.request.Request(
                        ajax_url,
                        data=body,
                        headers={
                            "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
                            "X-Requested-With": "XMLHttpRequest",
                            "Referer": f"https://airtw.moenv.gov.tw/AirQuality_APIs/WebWidget.aspx?site={site_id}",
                            "Accept": "application/json, text/javascript, */*; q=0.01",
                            "User-Agent": "PersonalLifeDashboard/2.3",
                        },
                        method="POST",
                    )
                    raw_bytes = _urlopen_read(req, timeout=8, allow_ssl_fallback=True)
                    raw_json = json.loads(raw_bytes.decode("utf-8-sig"))
                    parsed = self._parse_moenv_widget_payload(raw_json, site_name)
                    if parsed:
                        return parsed
                except Exception as exc:
                    sys.stderr.write(f"[Weather/AQI] 環境部 {site_name}測站(site={site_id}) AJAX 讀取失敗: {exc}\n")

            # 若 AJAX 取得失敗（非單純測站維護），嘗試 HTML 頁面解析備援
            if not post_time:
                try:
                    parsed_html = self._fetch_air_quality_moenv_widget_html(site_id, site_name)
                    if parsed_html:
                        return parsed_html
                except Exception as exc:
                    sys.stderr.write(f"[Weather/AQI] 環境部 {site_name}測站 HTML 備援失敗: {exc}\n")

        return None

    @staticmethod
    def _moenv_particulate_moving_avg(series: List[float]) -> Optional[float]:
        """依環境部官方公式計算 PM2.5 / PM10 移動平均：0.5 × 近 12 小時平均 + 0.5 × 近 4 小時平均。"""
        valid = [float(x) for x in series if x is not None]
        if not valid:
            return None
        last_12 = valid[-12:]
        last_4 = valid[-4:]
        avg_12 = sum(last_12) / len(last_12)
        avg_4 = sum(last_4) / len(last_4)
        return 0.5 * avg_12 + 0.5 * avg_4

    def _fetch_air_quality_open_meteo(self, lat: float, lng: float) -> Optional[Dict[str, Any]]:
        """
        備援串接 Open-Meteo Air Quality API 取得近 24 小時逐時污染物濃度（免 API Key）。
        依台灣環境部 2025 年新版官方規範計算 PM2.5 / PM10 移動平均與 O3 8 小時平均後折算 AQI。
        """
        try:
            params = urllib.parse.urlencode({
                "latitude": f"{lat:.4f}",
                "longitude": f"{lng:.4f}",
                "current": "pm2_5,pm10,ozone,nitrogen_dioxide,sulphur_dioxide,carbon_monoxide",
                "hourly": "pm2_5,pm10,ozone,nitrogen_dioxide,sulphur_dioxide,carbon_monoxide",
                "past_hours": "24",
                "forecast_hours": "1",
                "timezone": "Asia/Taipei",
            })
            url = f"https://air-quality-api.open-meteo.com/v1/air-quality?{params}"
            req = urllib.request.Request(
                url,
                headers={"Accept": "application/json", "User-Agent": "PersonalLifeDashboard/2.3"},
            )
            raw = json.loads(_urlopen_read(req, timeout=8).decode("utf-8"))
            cur = raw.get("current") or {}
            hourly = raw.get("hourly") or {}
            if cur.get("pm2_5") is None and cur.get("pm10") is None and cur.get("ozone") is None:
                return None

            cur_time_str = str(cur.get("time") or "")
            h_times = hourly.get("time") or []
            cutoff_idx = len(h_times)
            if cur_time_str and h_times:
                # 僅截取至目前小時（含）為止的觀測／分析序列，排除未來預報點
                cur_hour_prefix = cur_time_str[:13]
                matched_indices = [i for i, t in enumerate(h_times) if str(t)[:13] <= cur_hour_prefix]
                if matched_indices:
                    cutoff_idx = matched_indices[-1] + 1

            def _slice_valid(key: str) -> List[float]:
                vals = (hourly.get(key) or [])[:cutoff_idx]
                return [max(0.0, float(v)) for v in vals if v is not None]

            pm25_cur = max(0.0, float(cur.get("pm2_5") or 0.0))
            pm10_cur = max(0.0, float(cur.get("pm10") or 0.0))
            # 25°C, 1 atm 標準換算：O3 μg/m³ ÷ 1.96 -> ppb；NO2 ÷ 1.88 -> ppb；SO2 ÷ 2.62 -> ppb；CO ÷ 1145 -> ppm
            o3_cur_ppb = max(0.0, float(cur.get("ozone") or 0.0)) / 1.96
            no2_cur_ppb = (
                max(0.0, float(cur["nitrogen_dioxide"])) / 1.88
                if cur.get("nitrogen_dioxide") is not None
                else None
            )
            so2_cur_ppb = (
                max(0.0, float(cur["sulphur_dioxide"])) / 2.62
                if cur.get("sulphur_dioxide") is not None
                else None
            )

            pm25_series = _slice_valid("pm2_5")
            pm10_series = _slice_valid("pm10")
            o3_series_ppb = [v / 1.96 for v in _slice_valid("ozone")]
            co_series_ppm = [v / 1145.0 for v in _slice_valid("carbon_monoxide")]

            pm25_avg = self._moenv_particulate_moving_avg(pm25_series)
            if pm25_avg is None:
                pm25_avg = pm25_cur
            pm10_avg = self._moenv_particulate_moving_avg(pm10_series)
            if pm10_avg is None:
                pm10_avg = pm10_cur
            o3_8hr_ppb = (
                sum(o3_series_ppb[-8:]) / len(o3_series_ppb[-8:])
                if o3_series_ppb
                else o3_cur_ppb
            )
            co_8hr_ppm = (
                sum(co_series_ppm[-8:]) / len(co_series_ppm[-8:])
                if co_series_ppm
                else (max(0.0, float(cur["carbon_monoxide"])) / 1145.0 if cur.get("carbon_monoxide") is not None else None)
            )

            aqi_val, raw_pollutant = calc_taiwan_aqi_detail(
                pm25=pm25_avg,
                pm10=pm10_avg,
                ozone_8hr_ppb=o3_8hr_ppb,
                ozone_1hr_ppb=o3_cur_ppb,
                no2_ppb=no2_cur_ppb,
                so2_ppb=so2_cur_ppb,
                co_ppm=co_8hr_ppm,
            )
            obs_time = cur_time_str.replace("T", " ")
            meta = aqi_level_info(aqi_val)
            return {
                "aqi": aqi_val,
                "pm2_5": round(pm25_cur, 1),
                "pm2_5_avg": round(pm25_avg, 1),
                "pm10": round(pm10_cur, 1),
                "pm10_avg": round(pm10_avg, 1),
                "ozone": round(o3_cur_ppb, 1),
                "o3_8hr": round(o3_8hr_ppb, 1),
                "ozone_unit": "ppb",
                "pollutant": self._normalize_pollutant_label(raw_pollutant),
                "station_name": "Open-Meteo 衛星模式備援（無法連線環境部測站時啟用）",
                "observed_at": obs_time,
                "level": meta["level"],
                "label": meta["label"],
                "advice": meta["advice"],
                "source": "Open-Meteo 衛星模式備援（依台灣 2025+ 環境部標準折算）",
                "source_tier": "open_meteo",
                "aqi_schema_version": AQI_SCHEMA_VERSION,
            }
        except Exception as exc:
            sys.stderr.write(f"[Weather/AQI] Open-Meteo 空氣品質備援讀取失敗: {exc}\n")
            return None

    def _generate_realistic_air_quality(self, county: str, town: str) -> Dict[str, Any]:
        """離線時依台灣地區常見範圍產生穩定備援空氣品質指標（依 2025+ 環境部公式保持數值一致）。"""
        now = datetime.now()
        seed_str = f"aqi-{county}-{town}-{now.strftime('%Y-%m-%d-%H')}"
        seed_int = int(hashlib.md5(seed_str.encode("utf-8")).hexdigest()[:8], 16)
        base_pm25 = 9.0
        if county in ("高雄市", "臺南市", "彰化縣", "雲林縣", "屏東縣"):
            base_pm25 = 16.0
        elif county in ("臺中市", "苗栗縣"):
            base_pm25 = 12.5
        elif county in ("花蓮縣", "臺東縣", "宜蘭縣"):
            base_pm25 = 5.5
        pm25 = round(max(3.5, base_pm25 + ((seed_int % 11) - 4) * 0.7), 1)
        pm10 = round(max(9.0, pm25 * 1.7), 1)
        ozone = round(24.0 + (seed_int % 22), 1)
        aqi_val, raw_pollutant = calc_taiwan_aqi_detail(pm25=pm25, pm10=pm10, ozone_8hr_ppb=ozone)
        meta = aqi_level_info(aqi_val)
        return {
            "aqi": aqi_val,
            "pm2_5": pm25,
            "pm2_5_avg": pm25,
            "pm10": pm10,
            "pm10_avg": pm10,
            "ozone": ozone,
            "o3_8hr": ozone,
            "ozone_unit": "ppb",
            "pollutant": self._normalize_pollutant_label(raw_pollutant),
            "station_name": "離線估算備援（連線後自動同步環境部測站）",
            "level": meta["level"],
            "label": meta["label"],
            "advice": meta["advice"],
            "source": "空氣品質估算備援（連線後自動同步即時值）",
            "source_tier": "offline_mock",
            "aqi_schema_version": AQI_SCHEMA_VERSION,
        }

    def _fetch_from_open_meteo(self, county: str, town: str, lat: float, lng: float) -> Optional[Dict[str, Any]]:
        """
        串接 Open-Meteo 即時氣象 API (免 API Key、高精準度、支援全球含台灣各鄉鎮精確經緯度)。
        回傳真實即時氣溫、體感、逐時 36 小時與未來 7 日預報。
        """
        try:
            params = urllib.parse.urlencode({
                "latitude": f"{lat:.4f}",
                "longitude": f"{lng:.4f}",
                "current": "temperature_2m,relative_humidity_2m,apparent_temperature,precipitation,weather_code,wind_speed_10m,wind_direction_10m",
                "hourly": "temperature_2m,precipitation_probability,precipitation,weather_code,wind_speed_10m,wind_direction_10m",
                "daily": "weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,precipitation_sum,wind_speed_10m_max,wind_direction_10m_dominant",
                "wind_speed_unit": "ms",
                "timezone": "Asia/Taipei",
                "forecast_days": 7,
            })
            url = f"https://api.open-meteo.com/v1/forecast?{params}"
            req = urllib.request.Request(
                url,
                headers={"Accept": "application/json", "User-Agent": "PersonalLifeDashboard/2.0"},
            )
            with urllib.request.urlopen(req, timeout=8) as resp:
                raw = json.loads(resp.read().decode("utf-8"))

            cur_raw = raw.get("current", {})
            hourly_raw = raw.get("hourly", {})
            daily_raw = raw.get("daily", {})

            h_times = hourly_raw.get("time", [])
            h_temps = hourly_raw.get("temperature_2m", [])
            h_pops = hourly_raw.get("precipitation_probability", [])
            h_precips = hourly_raw.get("precipitation", [])
            h_codes = hourly_raw.get("weather_code", [])
            h_winds = hourly_raw.get("wind_speed_10m", [])
            h_wdirs = hourly_raw.get("wind_direction_10m", [])

            if not h_times or not daily_raw.get("time"):
                return None

            # 定位目前小時在 hourly 陣列中的索引（以 API 回傳的 current.time 為準，避免本機時鐘偏差）
            cur_time_str = cur_raw.get("time", "")
            cur_hour_prefix = cur_time_str[:13] if len(cur_time_str) >= 13 else datetime.now().strftime("%Y-%m-%dT%H")
            start_idx = 0
            for idx, t_str in enumerate(h_times):
                if t_str[:13] >= cur_hour_prefix:
                    start_idx = idx
                    break

            today_date_str = (cur_time_str[:10] if len(cur_time_str) >= 10 else h_times[start_idx][:10])
            today_dt = datetime.strptime(today_date_str, "%Y-%m-%d").date()
            tomorrow_dt = today_dt + timedelta(days=1)

            hourly_list = []
            for i in range(start_idx, min(len(h_times), start_idx + 36)):
                dt = datetime.strptime(h_times[i], "%Y-%m-%dT%H:%M")
                is_night = dt.hour < 6 or dt.hour >= 18
                cond_text, icon = wmo_code_to_zh(h_codes[i] if i < len(h_codes) else 2, is_night=is_night)
                wind_ms = round(float(h_winds[i] or 0.0), 1)
                beaufort = wind_ms_to_beaufort(wind_ms)
                wind_dir = wind_deg_to_zh(h_wdirs[i] if i < len(h_wdirs) else None)
                pop = int(h_pops[i] or 0) if i < len(h_pops) and h_pops[i] is not None else 0
                rain_mm = round(float(h_precips[i] or 0.0), 1) if i < len(h_precips) and h_precips[i] is not None else 0.0

                if dt.date() == today_dt:
                    date_label = "今日"
                elif dt.date() == tomorrow_dt:
                    date_label = "明日"
                else:
                    date_label = dt.strftime("%m/%d")

                hourly_list.append({
                    "time": dt.strftime("%H:%M"),
                    "date_label": date_label,
                    "full_time": dt.strftime("%Y-%m-%d %H:%M"),
                    "temp": round(float(h_temps[i]), 1),
                    "pop": pop,
                    "rainfall_mm": rain_mm,
                    "wind_speed_ms": wind_ms,
                    "wind_scale": f"{beaufort} 級",
                    "wind_dir": wind_dir,
                    "condition": cond_text,
                    "icon": icon,
                })

            weekdays = ["週一", "週二", "週三", "週四", "週五", "週六", "週日"]
            d_times = daily_raw.get("time", [])
            d_maxs = daily_raw.get("temperature_2m_max", [])
            d_mins = daily_raw.get("temperature_2m_min", [])
            d_pops = daily_raw.get("precipitation_probability_max", [])
            d_rains = daily_raw.get("precipitation_sum", [])
            d_codes = daily_raw.get("weather_code", [])
            d_winds = daily_raw.get("wind_speed_10m_max", [])
            d_wdirs = daily_raw.get("wind_direction_10m_dominant", [])

            weekly_list = []
            for d in range(min(7, len(d_times))):
                day_dt = datetime.strptime(d_times[d], "%Y-%m-%d")
                cond_text, icon = wmo_code_to_zh(d_codes[d] if d < len(d_codes) else 2, is_night=False)
                wind_ms = round(float(d_winds[d] or 0.0), 1)
                bf = wind_ms_to_beaufort(wind_ms)
                wind_dir = wind_deg_to_zh(d_wdirs[d] if d < len(d_wdirs) else None)
                pop = int(d_pops[d] or 0) if d < len(d_pops) and d_pops[d] is not None else 0
                rain_mm = round(float(d_rains[d] or 0.0), 1) if d < len(d_rains) and d_rains[d] is not None else 0.0

                weekly_list.append({
                    "date": day_dt.strftime("%m/%d"),
                    "day_name": "今日" if d == 0 else ("明日" if d == 1 else weekdays[day_dt.weekday()]),
                    "min_temp": round(float(d_mins[d]), 1),
                    "max_temp": round(float(d_maxs[d]), 1),
                    "pop": pop,
                    "rainfall_mm": rain_mm,
                    "wind_summary": f"{wind_dir} {bf}級 ({wind_ms}m/s)",
                    "wind_dir": wind_dir,
                    "wind_speed_ms": wind_ms,
                    "condition": cond_text,
                    "icon": icon,
                })

            cur_hour = int(cur_time_str[11:13]) if len(cur_time_str) >= 13 else datetime.now().hour
            cur_is_night = cur_hour < 6 or cur_hour >= 18
            cur_cond, cur_icon = wmo_code_to_zh(cur_raw.get("weather_code"), is_night=cur_is_night)
            cur_temp = round(float(cur_raw.get("temperature_2m", hourly_list[0]["temp"])), 1)
            cur_wind_ms = round(float(cur_raw.get("wind_speed_10m", hourly_list[0]["wind_speed_ms"])), 1)
            cur_wind_dir = wind_deg_to_zh(cur_raw.get("wind_direction_10m"))
            cur_bf = wind_ms_to_beaufort(cur_wind_ms)
            cur_pop = hourly_list[0]["pop"] if hourly_list else 0
            cur_rain = round(float(cur_raw.get("precipitation", hourly_list[0]["rainfall_mm"]) or 0.0), 1)
            apparent_t = cur_raw.get("apparent_temperature")
            humidity = cur_raw.get("relative_humidity_2m")

            comfort_str = comfort_label(cur_temp)
            if apparent_t is not None and humidity is not None:
                comfort_str = f"體感 {round(float(apparent_t), 1)}°C • 濕度 {int(humidity)}%"

            return {
                "location": {
                    "county": county,
                    "town": town,
                    "full_name": f"{county}{town}",
                    "lat": lat,
                    "lng": lng,
                },
                "current": {
                    "temp": cur_temp,
                    "min_temp": weekly_list[0]["min_temp"],
                    "max_temp": weekly_list[0]["max_temp"],
                    "pop": cur_pop,
                    "rainfall_mm": cur_rain,
                    "wind_speed_ms": cur_wind_ms,
                    "wind_scale": f"{cur_bf} 級",
                    "wind_dir": cur_wind_dir,
                    "condition": cur_cond,
                    "icon": cur_icon,
                    "comfort": comfort_str,
                },
                "hourly": hourly_list,
                "weekly": weekly_list,
            }
        except Exception:
            return None

    def _fetch_from_cwa_api(self, county: str, town: str, base_override: Optional[Dict[str, Any]] = None) -> Optional[Dict[str, Any]]:
        """
        串接中央氣象署開放資料平台 API (F-C0032-001 縣市預報)
        若金鑰無效或無網路則安全回傳 None。
        """
        try:
            params = urllib.parse.urlencode({
                "Authorization": Config.CWA_API_KEY,
                "locationName": county,
                "format": "JSON",
            })
            url = f"https://opendata.cwa.gov.tw/api/v1/rest/datastore/F-C0032-001?{params}"
            req = urllib.request.Request(url, headers={"Accept": "application/json", "User-Agent": "PersonalLifeDashboard/2.0"})
            with urllib.request.urlopen(req, timeout=6) as resp:
                raw = json.loads(resp.read().decode("utf-8"))
                if raw.get("success") == "true":
                    base = base_override or self._generate_realistic_forecast(county, town)
                    records = raw.get("records", {}).get("location", [])
                    if records:
                        elements = {el["elementName"]: el["time"] for el in records[0].get("weatherElement", [])}
                        if "MinT" in elements and "MaxT" in elements:
                            min_t = int(elements["MinT"][0]["parameter"]["parameterName"])
                            max_t = int(elements["MaxT"][0]["parameter"]["parameterName"])
                            base["weekly"][0]["min_temp"] = min_t
                            base["weekly"][0]["max_temp"] = max_t
                            base["current"]["min_temp"] = min_t
                            base["current"]["max_temp"] = max_t
                        if "PoP" in elements:
                            pop = int(elements["PoP"][0]["parameter"]["parameterName"])
                            base["current"]["pop"] = pop
                            base["weekly"][0]["pop"] = pop
                        if "Wx" in elements:
                            wx = elements["Wx"][0]["parameter"]["parameterName"]
                            base["current"]["condition"] = wx
                            base["weekly"][0]["condition"] = wx
                    return base
        except Exception:
            return None
        return None

    def _generate_realistic_forecast(self, county: str, town: str) -> Dict[str, Any]:
        """完全離線時的備援氣象模型（僅在外部即時氣象 API 無法連線時使用）。"""
        now = datetime.now().replace(minute=0, second=0, microsecond=0)
        seed_int = int(hashlib.md5(f"{county}_{town}_{now.strftime('%Y-%m-%d')}".encode()).hexdigest()[:8], 16)

        base_temp = 21
        wind_boost = 0.0
        rain_bias = 0
        if "新竹" in county:
            wind_boost = 2.2
            base_temp = 21
        elif county in ("臺南市", "高雄市"):
            base_temp = 25
            rain_bias = -10
        elif county in ("宜蘭縣", "花蓮縣"):
            rain_bias = 15
            base_temp = 20

        hourly_list = []
        for h in range(36):
            dt = now + timedelta(hours=h)
            hour_of_day = dt.hour
            diurnal = math.sin((hour_of_day - 8) * math.pi / 12) * 3.8
            loc_offset = ((seed_int + h * 7) % 5 - 2) * 0.3
            temp = round(base_temp + diurnal + loc_offset, 1)

            wave = math.sin((h + (seed_int % 12)) * 0.35) * 20
            pop = max(5, min(90, int((25 + wave + rain_bias) // 5 * 5)))
            rainfall_mm = round((pop / 100.0) * 3.2, 1) if pop >= 35 else 0.0

            wind_speed = round(max(1.5, 3.0 + wind_boost + math.sin(h * 0.4) * 1.6), 1)
            wind_dir = WIND_DIRECTIONS[(seed_int + h // 4) % len(WIND_DIRECTIONS)]
            beaufort = wind_ms_to_beaufort(wind_speed)

            cond = next(c for c in WEATHER_CONDITIONS if pop <= c["pop_max"])
            is_night = hour_of_day < 6 or hour_of_day >= 18
            icon = "🌙" if (is_night and pop <= 20) else cond["icon"]

            hourly_list.append({
                "time": dt.strftime("%H:%M"),
                "date_label": "今日" if dt.date() == now.date() else ("明日" if dt.date() == (now + timedelta(days=1)).date() else dt.strftime("%m/%d")),
                "full_time": dt.strftime("%Y-%m-%d %H:%M"),
                "temp": temp,
                "pop": pop,
                "rainfall_mm": rainfall_mm,
                "wind_speed_ms": wind_speed,
                "wind_scale": f"{beaufort} 級",
                "wind_dir": wind_dir,
                "condition": cond["desc"],
                "icon": icon,
            })

        weekdays = ["週一", "週二", "週三", "週四", "週五", "週六", "週日"]
        weekly_list = []
        for d in range(7):
            day_dt = now + timedelta(days=d)
            day_seed = (seed_int + d * 31) % 100
            min_t = round(base_temp - 3.5 + ((day_seed % 5) - 2) * 0.6, 1)
            max_t = round(base_temp + 4.2 + ((day_seed % 7) - 3) * 0.6, 1)
            pop = max(10, min(85, int((20 + (day_seed % 55) + rain_bias) // 10 * 10)))
            rainfall_mm = round((pop / 100.0) * 12.5, 1) if pop >= 30 else 0.0
            wind_ms = round(2.8 + wind_boost + ((day_seed % 4) * 0.5), 1)
            bf = wind_ms_to_beaufort(wind_ms)
            wind_dir = WIND_DIRECTIONS[(seed_int + d) % len(WIND_DIRECTIONS)]
            cond = next(c for c in WEATHER_CONDITIONS if pop <= c["pop_max"])

            weekly_list.append({
                "date": day_dt.strftime("%m/%d"),
                "day_name": "今日" if d == 0 else ("明日" if d == 1 else weekdays[day_dt.weekday()]),
                "min_temp": min_t,
                "max_temp": max_t,
                "pop": pop,
                "rainfall_mm": rainfall_mm,
                "wind_summary": f"{wind_dir} {bf}級 ({wind_ms}m/s)",
                "wind_dir": wind_dir,
                "wind_speed_ms": wind_ms,
                "condition": cond["desc"],
                "icon": cond["icon"],
            })

        current = hourly_list[0]
        return {
            "location": {
                "county": county,
                "town": town,
                "full_name": f"{county}{town}",
            },
            "current": {
                "temp": current["temp"],
                "min_temp": weekly_list[0]["min_temp"],
                "max_temp": weekly_list[0]["max_temp"],
                "pop": current["pop"],
                "rainfall_mm": current["rainfall_mm"],
                "wind_speed_ms": current["wind_speed_ms"],
                "wind_scale": current["wind_scale"],
                "wind_dir": current["wind_dir"],
                "condition": current["condition"],
                "icon": current["icon"],
                "comfort": comfort_label(current["temp"]),
            },
            "hourly": hourly_list,
            "weekly": weekly_list,
            "air_quality": self._generate_realistic_air_quality(county, town),
        }

    def on_cron_tick(self, now_dt: datetime) -> None:
        """
        排程更新：每日 06:00 與 16:00 準時刷新空氣品質（並具備錯過整點／休眠醒來自動補抓機制）。
        - 若已進入最新 06:00 或 16:00 時段，但目前快取仍停在舊時段（例如電腦剛從休眠醒來或前次網路逾時），
          每隔 10 分鐘內最多補抓一次直到成功對齊當下時段。
        """
        settings = get_settings()
        county, town = settings["county"], settings["town"]
        lat, lng = self._resolve_coordinates(county, town, settings)
        loc_key = f"{county}_{town}"

        current_slot = self._get_current_aqi_slot(now_dt)
        existing = self._get_cached_air_quality(loc_key)
        is_exact_trigger = now_dt.hour in AQI_UPDATE_HOURS and now_dt.minute == 0
        needs_catchup = self._is_aqi_cache_stale_or_upgradable(existing, current_slot)

        if not (is_exact_trigger or needs_catchup):
            return

        # 避免網路異常時每分鐘連打：同一個時段補抓每 10 分鐘最多嘗試一次
        attempt_key = f"aqi_cron_attempt_{loc_key}_{current_slot}"
        if not is_exact_trigger:
            attempted, is_fresh, _ = memory_cache.get(attempt_key)
            if attempted and is_fresh:
                return
        memory_cache.set(attempt_key, True, ttl_seconds=600, persist_disk=False)

        memory_cache.trigger_background(
            f"weather_aqi_cron_{loc_key}",
            lambda: self._refresh_weather_sync(county, town, lat, lng, loc_key, force_aqi_refresh=True),
        )


weather_module = WeatherModule()
