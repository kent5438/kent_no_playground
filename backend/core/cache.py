"""
執行緒安全雙層快取引擎（RAM 記憶體優先 + 磁碟備援 + 背景防重複任務排程器）
- 所有 API 讀取均直接命中 RAM Cache（< 20ms）
- 冷啟動時自動讀取 ./backend/data/ 既有 JSON 備援（Stale-While-Revalidate）
- 背景任務依 job_key 去重，避免重複觸發耗時外部抓取
"""
import json
import os
import threading
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Callable, Dict, Optional, Tuple

try:
    from zoneinfo import ZoneInfo
except Exception:
    ZoneInfo = None

from .config import DATA_DIR

TAIPEI_FALLBACK_TZ = timezone(timedelta(hours=8))


def get_taipei_tz():
    """取得 Asia/Taipei 時區（相容 python:3.12-slim 無 tzdata 環境）。"""
    if ZoneInfo is not None:
        try:
            return ZoneInfo("Asia/Taipei")
        except Exception:
            pass
    return TAIPEI_FALLBACK_TZ


def get_taipei_now() -> datetime:
    """取得台灣時間 (Asia/Taipei) 之 aware datetime。"""
    return datetime.now(get_taipei_tz())


def is_twse_market_open(now_dt: Optional[datetime] = None) -> bool:
    """判斷目前是否為台灣股市開盤時段（週一至週五 09:00–13:35 Asia/Taipei）。"""
    dt = now_dt or get_taipei_now()
    if dt.weekday() >= 5:  # 5=週六, 6=週日
        return False
    hhmm = dt.hour * 100 + dt.minute
    return 900 <= hhmm <= 1335


class TwoTierCache:
    """執行緒安全記憶體快取 + 磁碟 JSON 備援 + 背景去重執行器。"""

    def __init__(self, cache_dir: Optional[Path] = None):
        self._lock = threading.RLock()
        self._store: Dict[str, Dict[str, Any]] = {}
        self._active_jobs: Dict[str, float] = {}
        self._hits = 0
        self._misses = 0
        self._disk_fallbacks = 0
        self._cache_dir = Path(cache_dir or DATA_DIR)
        self._cache_dir.mkdir(parents=True, exist_ok=True)

    def _disk_path(self, key: str) -> Path:
        safe = "".join(c if c.isalnum() or c in ("_", "-", ".") else "_" for c in key)
        return self._cache_dir / f"cache_{safe}.json"

    def get(self, key: str) -> Tuple[Optional[Any], bool, Optional[float]]:
        """
        從 RAM 讀取快取。
        回傳 (value, is_fresh, updated_at_epoch)。
        """
        now = time.time()
        with self._lock:
            entry = self._store.get(key)
            if not entry:
                self._misses += 1
                return None, False, None
            self._hits += 1
            ttl = entry["ttl"]
            is_fresh = ttl <= 0 or (now - entry["updated_at"]) < ttl
            return entry["value"], is_fresh, entry["updated_at"]

    def set(
        self,
        key: str,
        value: Any,
        ttl_seconds: float = 1200.0,
        persist_disk: bool = False,
        updated_at: Optional[float] = None,
    ) -> None:
        """寫入 RAM 快取，可選原子性同步寫入磁碟備援檔。"""
        ts = updated_at if updated_at is not None else time.time()
        with self._lock:
            self._store[key] = {
                "value": value,
                "updated_at": ts,
                "ttl": ttl_seconds,
            }
        if persist_disk:
            self.save_disk(key, value, ts)

    def delete(self, key: str) -> None:
        with self._lock:
            self._store.pop(key, None)

    def delete_prefix(self, prefix: str) -> None:
        with self._lock:
            to_del = [k for k in self._store.keys() if k.startswith(prefix)]
            for k in to_del:
                self._store.pop(k, None)

    def save_disk(self, key: str, value: Any, updated_at: Optional[float] = None) -> None:
        """原子性寫入磁碟 JSON 備援（避免容器重啟寫到一半損毀）。"""
        path = self._disk_path(key)
        tmp_path = path.with_suffix(".json.tmp")
        envelope = {
            "key": key,
            "updated_at": updated_at if updated_at is not None else time.time(),
            "saved_at_taipei": get_taipei_now().isoformat(),
            "value": value,
        }
        try:
            tmp_path.write_text(
                json.dumps(envelope, ensure_ascii=False, separators=(",", ":")),
                encoding="utf-8",
            )
            os.replace(tmp_path, path)
        except Exception as exc:
            print(f"[Cache] Disk persist error ({key}): {exc}")

    def load_disk(self, key: str, ttl_seconds: float = 1200.0) -> Tuple[Optional[Any], bool, Optional[float]]:
        """冷啟動磁碟備援讀取，讀到後立即回填 RAM。"""
        path = self._disk_path(key)
        if not path.exists():
            return None, False, None
        try:
            envelope = json.loads(path.read_text(encoding="utf-8"))
            value = envelope.get("value")
            ts = float(envelope.get("updated_at") or 0)
            if value is None:
                return None, False, None
            with self._lock:
                self._disk_fallbacks += 1
                self._store[key] = {
                    "value": value,
                    "updated_at": ts,
                    "ttl": ttl_seconds,
                }
            is_fresh = ttl_seconds <= 0 or (time.time() - ts) < ttl_seconds
            return value, is_fresh, ts
        except Exception as exc:
            print(f"[Cache] Disk load error ({key}): {exc}")
            return None, False, None

    def is_job_running(self, job_key: str) -> bool:
        with self._lock:
            return job_key in self._active_jobs

    def trigger_background(self, job_key: str, fn: Callable[[], Any]) -> bool:
        """
        以非阻塞背景執行緒執行更新任務；若同 job_key 已在執行則直接忽略並回傳 False。
        """
        with self._lock:
            if job_key in self._active_jobs:
                return False
            self._active_jobs[job_key] = time.time()

        def _runner():
            try:
                fn()
            except Exception as exc:
                print(f"[Cache] Background job '{job_key}' failed: {exc}")
            finally:
                with self._lock:
                    self._active_jobs.pop(job_key, None)

        t = threading.Thread(target=_runner, name=f"bg-{job_key}", daemon=True)
        t.start()
        return True

    def stats(self) -> Dict[str, Any]:
        with self._lock:
            return {
                "ram_entries": len(self._store),
                "ram_keys": sorted(self._store.keys()),
                "ram_hits": self._hits,
                "ram_misses": self._misses,
                "disk_fallbacks": self._disk_fallbacks,
                "active_background_jobs": list(self._active_jobs.keys()),
            }


# 全站共用執行緒安全快取實例
memory_cache = TwoTierCache()
