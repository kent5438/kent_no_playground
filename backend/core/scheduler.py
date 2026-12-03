"""Background Cron Scheduler & Non-blocking Startup Warm-up for all registered modules."""
import threading
import time
from .cache import get_taipei_now
from .database import cleanup_previous_days
from .module_registry import registry


class CronScheduler:
    def __init__(self):
        self._stop_event = threading.Event()
        self._thread = None
        self._warmup_thread = None
        self.last_tick = None

    def start(self):
        if self._thread and self._thread.is_alive():
            return
        # Ensure previous day records are cleaned on startup (using Asia/Taipei date)
        cleanup_previous_days(get_taipei_now().strftime("%Y-%m-%d"))

        # 非阻塞啟動預熱（Startup Warm-up）：於背景執行緒預熱各模組快取，絕不阻塞伺服器監聽
        self._warmup_thread = threading.Thread(
            target=self._run_startup_warmup,
            name="startup-warmup",
            daemon=True,
        )
        self._warmup_thread.start()

        self._thread = threading.Thread(
            target=self._run_loop,
            name="cron-scheduler",
            daemon=True,
        )
        self._thread.start()

    def _run_startup_warmup(self):
        for mod in registry.all_modules():
            try:
                mod.on_startup()
            except Exception as e:
                print(f"[Scheduler] Startup warm-up error in {mod.module_id}: {e}")

    def _run_loop(self):
        last_minute_key = ""
        while not self._stop_event.is_set():
            now = get_taipei_now()
            minute_key = now.strftime("%Y-%m-%d %H:%M")
            if minute_key != last_minute_key:
                last_minute_key = minute_key
                self.last_tick = now.isoformat()
                # 跨日時自動執行前日資料清理
                if now.hour == 0 and now.minute == 1:
                    try:
                        cleanup_previous_days(now.strftime("%Y-%m-%d"))
                    except Exception as e:
                        print(f"[Scheduler] Daily cleanup error: {e}")
                for mod in registry.all_modules():
                    try:
                        mod.on_cron_tick(now)
                    except Exception as e:
                        print(f"[Scheduler] Cron tick error in {mod.module_id}: {e}")
            time.sleep(15)

    def stop(self):
        self._stop_event.set()


scheduler = CronScheduler()
