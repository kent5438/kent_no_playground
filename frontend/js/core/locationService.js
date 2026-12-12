/**
 * 共用定位服務（locationService.js）
 * - 專為手機與行動裝置最佳化：支援高精準度 GPS + 室內低耗電自動備援
 * - 提供「📍 當前位置 (GPS)」與「🏠 住家預設」雙模式切換，不覆蓋使用者住家設定
 * - 透過後端 /api/location/resolve 反查台灣縣市、鄉鎮市區與精簡地址
 * - 自動推算距離最近之「果菜批發市場」與「肉品市場」，供買菜行情模組一鍵對應
 */

const SESSION_GPS_KEY = "dashboard_session_gps_v1";
const SESSION_MODE_KEY = "dashboard_session_loc_mode_v1";

/** 台灣主要果菜批發市場座標（對應 market/constants.js 之 MARKETS） */
const PRODUCE_MARKET_COORDS = [
  { value: "台北一", label: "台北一（第一果菜）", lat: 25.0193, lng: 121.4946 },
  { value: "台北二", label: "台北二（濱江果菜）", lat: 25.0684, lng: 121.5364 },
  { value: "三重", label: "三重（三重果菜）", lat: 25.0666, lng: 121.4878 },
  { value: "新竹", label: "新竹（新竹果菜）", lat: 24.8126, lng: 120.9756 },
  { value: "台中", label: "台中（台中果菜）", lat: 24.1972, lng: 120.6656 },
  { value: "高雄", label: "高雄（高雄果菜）", lat: 22.6461, lng: 120.3204 },
];

/** 全臺主要肉品市場座標（對應 market/livestockConstants.js 之 PORK_MARKETS） */
const PORK_MARKET_COORDS = [
  { value: "新竹縣肉品市場", lat: 24.8351, lng: 121.0124 },
  { value: "新北市肉品市場", lat: 25.0025, lng: 121.4258 },
  { value: "桃園市肉品市場", lat: 25.0752, lng: 121.2588 },
  { value: "苗栗縣肉品市場", lat: 24.5964, lng: 120.8467 },
  { value: "台中市肉品市場", lat: 24.3612, lng: 120.6054 },
  { value: "彰化縣肉品市場", lat: 23.9519, lng: 120.5174 },
  { value: "南投縣肉品市場", lat: 23.8952, lng: 120.7082 },
  { value: "雲林縣肉品市場", lat: 23.7026, lng: 120.4321 },
  { value: "嘉義縣肉品市場", lat: 23.4795, lng: 120.3511 },
  { value: "台南市肉品市場", lat: 23.1333, lng: 120.2968 },
  { value: "高雄市肉品市場", lat: 22.6273, lng: 120.3574 },
  { value: "屏東縣肉品市場", lat: 22.6581, lng: 120.4861 },
  { value: "宜蘭縣肉品市場", lat: 24.7021, lng: 121.7712 },
  { value: "花蓮縣肉品市場", lat: 23.9872, lng: 121.6016 },
  { value: "台東縣肉品市場", lat: 22.7583, lng: 121.1444 },
];

function haversineKm(lat1, lng1, lat2, lng2) {
  const R = 6371;
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function findNearestProduceMarket(lat, lng) {
  let best = PRODUCE_MARKET_COORDS[0];
  let bestDist = Infinity;
  for (const m of PRODUCE_MARKET_COORDS) {
    const d = haversineKm(lat, lng, m.lat, m.lng);
    if (d < bestDist) {
      bestDist = d;
      best = m;
    }
  }
  return { ...best, distanceKm: Math.round(bestDist * 10) / 10 };
}

export function findNearestPorkMarket(lat, lng) {
  let best = PORK_MARKET_COORDS[0];
  let bestDist = Infinity;
  for (const m of PORK_MARKET_COORDS) {
    const d = haversineKm(lat, lng, m.lat, m.lng);
    if (d < bestDist) {
      bestDist = d;
      best = m;
    }
  }
  return { ...best, distanceKm: Math.round(bestDist * 10) / 10 };
}

function loadSessionGps() {
  try {
    const raw = sessionStorage.getItem(SESSION_GPS_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed.lat === "number" && typeof parsed.lng === "number") {
      return parsed;
    }
  } catch {
    // ignore storage errors
  }
  return null;
}

function loadSessionMode() {
  try {
    const m = sessionStorage.getItem(SESSION_MODE_KEY);
    return m === "gps" && loadSessionGps() ? "gps" : "home";
  } catch {
    return "home";
  }
}

const state = {
  mode: loadSessionMode(), // 'home' | 'gps'
  gps: loadSessionGps(),
  isLocating: false,
  lastError: null,
};

function saveSessionState() {
  try {
    if (state.gps) {
      sessionStorage.setItem(SESSION_GPS_KEY, JSON.stringify(state.gps));
    }
    sessionStorage.setItem(SESSION_MODE_KEY, state.mode);
  } catch {
    // ignore storage errors
  }
}

function emitLocationChanged(reason = "update") {
  window.dispatchEvent(
    new CustomEvent("dashboard:location-changed", {
      detail: {
        reason,
        state: getLocationState(),
      },
    })
  );
}

export function getLocationState() {
  return {
    mode: state.mode,
    gps: state.gps ? { ...state.gps } : null,
    isLocating: state.isLocating,
    lastError: state.lastError,
  };
}

export function isUsingCurrentLocation() {
  return state.mode === "gps" && Boolean(state.gps);
}

export function getActiveLocation(homeSettings = null) {
  const fallbackHome = {
    county: homeSettings?.county || localStorage.getItem("pref_county") || "新竹縣",
    town: homeSettings?.town || localStorage.getItem("pref_town") || "竹東鎮",
    lat: Number(homeSettings?.lat ?? localStorage.getItem("pref_lat") ?? 24.7376),
    lng: Number(homeSettings?.lng ?? localStorage.getItem("pref_lng") ?? 121.0887),
    radius: Number(homeSettings?.radius ?? localStorage.getItem("pref_radius") ?? 2500),
  };

  if (state.mode === "gps" && state.gps) {
    return {
      isGps: true,
      county: state.gps.county,
      town: state.gps.town,
      lat: state.gps.lat,
      lng: state.gps.lng,
      radius: fallbackHome.radius,
      label: state.gps.detailLabel || state.gps.fullName || `${state.gps.county}${state.gps.town}`,
      shortLabel: state.gps.fullName || `${state.gps.county}${state.gps.town}`,
      accuracy: state.gps.accuracy,
      nearestProduceMarket: state.gps.nearestProduceMarket,
      nearestPorkMarket: state.gps.nearestPorkMarket,
    };
  }

  return {
    isGps: false,
    county: fallbackHome.county,
    town: fallbackHome.town,
    lat: fallbackHome.lat,
    lng: fallbackHome.lng,
    radius: fallbackHome.radius,
    label: `${fallbackHome.county}${fallbackHome.town}`,
    shortLabel: `${fallbackHome.county}${fallbackHome.town}`,
    accuracy: null,
    nearestProduceMarket: findNearestProduceMarket(fallbackHome.lat, fallbackHome.lng),
    nearestPorkMarket: findNearestPorkMarket(fallbackHome.lat, fallbackHome.lng),
  };
}

function getGeolocationOnce(options) {
  return new Promise((resolve, reject) => {
    navigator.geolocation.getCurrentPosition(resolve, reject, options);
  });
}

function formatGeolocationError(err) {
  const host = window.location.hostname || "";
  const isLocal = host === "localhost" || host === "127.0.0.1" || host === "::1";
  if (!window.isSecureContext && !isLocal) {
    return "手機瀏覽器需透過 HTTPS 安全連線才能啟用 GPS 定位（若使用區網 HTTP，請改以 Cloudflare Tunnel / Tailscale HTTPS 開啟，或先手動切換縣市）";
  }
  if (!err) return "無法取得目前位置，請確認手機定位服務已開啟";
  if (err.code === 1) {
    return "已拒絕定位權限，請在手機瀏覽器設定中允許此網站存取位置";
  }
  if (err.code === 2) {
    return "目前無法取得 GPS 訊號，請移至窗邊或確認手機定位已開啟";
  }
  if (err.code === 3) {
    return "GPS 定位逾時，請稍後再試一次";
  }
  return err.message || "無法取得目前位置";
}

/**
 * 取得裝置當前 GPS 位置並透過後端反查台灣行政區與最近批發市場
 * @param {{ activateMode?: boolean, forceFresh?: boolean }} opts
 */
export async function requestCurrentPosition(opts = {}) {
  const { activateMode = true, forceFresh = false } = opts;

  if (!("geolocation" in navigator)) {
    const msg = "此瀏覽器不支援 GPS 定位功能";
    state.lastError = msg;
    throw new Error(msg);
  }

  const host = window.location.hostname || "";
  const isLocal = host === "localhost" || host === "127.0.0.1" || host === "::1";
  if (!window.isSecureContext && !isLocal) {
    const msg = formatGeolocationError(null);
    state.lastError = msg;
    throw new Error(msg);
  }

  // 若已有 2 分鐘內的定位且不強制重抓，可直接快速啟用
  if (!forceFresh && state.gps && Date.now() - state.gps.updatedAt < 120000) {
    if (activateMode) {
      state.mode = "gps";
      saveSessionState();
      emitLocationChanged("gps_reused");
    }
    return { ...state.gps };
  }

  state.isLocating = true;
  state.lastError = null;
  emitLocationChanged("locating");

  try {
    let pos;
    try {
      // 第一階段：高精準度 GPS（適合戶外與手機行動使用）
      pos = await getGeolocationOnce({
        enableHighAccuracy: true,
        timeout: 9000,
        maximumAge: forceFresh ? 0 : 60000,
      });
    } catch (firstErr) {
      // 若權限被拒直接中斷；若僅逾時或室內 GPS 訊號弱，自動降級使用網路/基地台定位
      if (firstErr && firstErr.code === 1) {
        throw firstErr;
      }
      pos = await getGeolocationOnce({
        enableHighAccuracy: false,
        timeout: 9000,
        maximumAge: 300000,
      });
    }

    const lat = Number(pos.coords.latitude.toFixed(6));
    const lng = Number(pos.coords.longitude.toFixed(6));
    const accuracy = pos.coords.accuracy ? Math.round(pos.coords.accuracy) : null;

    let resolved = {
      county: localStorage.getItem("pref_county") || "新竹縣",
      town: localStorage.getItem("pref_town") || "竹東鎮",
      full_name: "目前位置",
      detail_label: `目前位置 (${lat.toFixed(4)}, ${lng.toFixed(4)})`,
      road: "",
      source: "coords_only",
    };

    try {
      const resp = await fetch(`/api/location/resolve?lat=${encodeURIComponent(lat)}&lng=${encodeURIComponent(lng)}`);
      if (resp.ok) {
        const data = await resp.json();
        if (data && data.ok) {
          resolved = data;
        }
      }
    } catch {
      // 若反查失敗仍保留精確經緯度可用
    }

    const nearestProduceMarket = findNearestProduceMarket(lat, lng);
    const nearestPorkMarket = findNearestPorkMarket(lat, lng);

    state.gps = {
      lat,
      lng,
      accuracy,
      county: resolved.county,
      town: resolved.town,
      fullName: resolved.full_name || `${resolved.county}${resolved.town}`,
      detailLabel: resolved.detail_label || resolved.full_name || `${resolved.county}${resolved.town}`,
      road: resolved.road || "",
      source: resolved.source || "gps",
      nearestProduceMarket,
      nearestPorkMarket,
      updatedAt: Date.now(),
    };

    if (activateMode) {
      state.mode = "gps";
    }
    state.isLocating = false;
    saveSessionState();
    emitLocationChanged("gps_located");
    return { ...state.gps };
  } catch (err) {
    state.isLocating = false;
    const msg = formatGeolocationError(err);
    state.lastError = msg;
    emitLocationChanged("gps_error");
    throw new Error(msg);
  }
}

export function switchToHomeLocation() {
  state.mode = "home";
  state.lastError = null;
  saveSessionState();
  emitLocationChanged("home_selected");
}

export function switchToGpsIfAvailable() {
  if (state.gps) {
    state.mode = "gps";
    saveSessionState();
    emitLocationChanged("gps_selected");
    return true;
  }
  return false;
}
