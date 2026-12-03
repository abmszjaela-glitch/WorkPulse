"""Central configuration for the desktop agent.

Set SERVER_URL, TRACKING_INTERVAL, IDLE_THRESHOLD, or ACTIVE_WINDOW_INTERVAL in
the environment before starting. Configuration is read once on module import.
Other modules should import these constants rather than define their own values.
"""

import os
import re
from datetime import time as wall_time
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError
from math import isfinite
from pathlib import Path
from urllib.parse import urlsplit


def _positive_integer(name: str, default: int) -> int:
    """Read a positive integer setting, rejecting invalid overrides early."""
    raw_value = os.environ.get(name)
    if raw_value is None:
        return default

    try:
        value = int(raw_value)
    except ValueError:
        raise ValueError(f"{name} must be a positive integer.") from None

    if value <= 0:
        raise ValueError(f"{name} must be a positive integer.")
    return value


def _positive_seconds(name: str, default: int) -> int:
    """Read a positive integer duration, in seconds."""
    return _positive_integer(name, default)


# Backend API base URL. Override this with the deployed API address in production.
# No authentication tokens, API keys, or credentials belong in this module.
SERVER_URL: str = os.environ.get("SERVER_URL", "http://localhost:5000/api/v1").strip().rstrip("/")

try:
    _server_url = urlsplit(SERVER_URL)
    if (_server_url.scheme not in ("http", "https") or not _server_url.hostname
            or _server_url.username is not None or _server_url.password is not None
            or _server_url.query or _server_url.fragment):
        raise ValueError
    # Accessing port also rejects malformed or out-of-range port overrides.
    _server_url.port
except ValueError:
    raise ValueError("SERVER_URL must be a valid absolute HTTP or HTTPS URL.") from None

# Bounded network waits run on the control worker, never Tk or input listeners.
AUTH_CONNECT_TIMEOUT: int = _positive_seconds("AUTH_CONNECT_TIMEOUT", 3)
AUTH_READ_TIMEOUT: int = _positive_seconds("AUTH_READ_TIMEOUT", 10)
AUTH_REFRESH_LEAD_SECONDS: int = _positive_seconds("AUTH_REFRESH_LEAD_SECONDS", 30)
AUTH_REFRESH_RETRY_SECONDS: int = _positive_seconds("AUTH_REFRESH_RETRY_SECONDS", 15)
SYNC_INTERVAL: int = _positive_seconds("SYNC_INTERVAL", 30)
SYNC_BATCH_SIZE: int = _positive_integer("SYNC_BATCH_SIZE", 100)
# Leave headroom below the backend's existing 1 MB JSON request limit.
SYNC_MAX_BATCH_BYTES: int = _positive_integer("SYNC_MAX_BATCH_BYTES", 900 * 1024)
SYNC_RETRY_BASE: int = _positive_seconds("SYNC_RETRY_BASE", 2)
SYNC_RETRY_MAX: int = _positive_seconds("SYNC_RETRY_MAX", 60)
HEARTBEAT_INTERVAL: int = _positive_seconds("HEARTBEAT_INTERVAL", 60)

# Default sampling cadence: once per minute. This module does not start tracking.
TRACKING_INTERVAL: int = _positive_seconds("TRACKING_INTERVAL", 60)

# Web dashboard address is independent of the backend API; no route is guessed.
DASHBOARD_URL = os.environ.get("DASHBOARD_URL", "").strip()
if DASHBOARD_URL:
    _dashboard = urlsplit(DASHBOARD_URL)
    if (_dashboard.scheme not in ("http", "https") or not _dashboard.hostname
            or _dashboard.username is not None or _dashboard.password is not None):
        raise ValueError("DASHBOARD_URL must be an HTTP(S) URL without credentials.")

# Default inactivity duration before the agent considers the user idle: 5 minutes.
IDLE_THRESHOLD: int = _positive_seconds("IDLE_THRESHOLD", 300)

# Foreground process-name polling cadence, independent of summary reporting.
ACTIVE_WINDOW_INTERVAL: int = _positive_seconds("ACTIVE_WINDOW_INTERVAL", 2)


def _score_number(name: str, default: float, *, allow_zero: bool = False) -> float:
    """Read a finite score parameter without allowing invalid denominators."""
    try:
        value = float(os.environ.get(name, default))
    except (TypeError, ValueError):
        raise ValueError(f"{name} must be a valid numeric score parameter.") from None
    if not isfinite(value) or value < 0 or (value == 0 and not allow_zero):
        raise ValueError(f"{name} must be finite and {'non-negative' if allow_zero else 'positive'}.")
    return value


# Input-intensity weights, NOT productivity/performance measures. Weights are
# normalized by their sum; a zero weight disables that input's contribution.
ACTIVITY_SCORE_WEIGHTS: dict[str, float] = {
    "mouse_movements": _score_number("ACTIVITY_MOVEMENT_WEIGHT", 0.2, allow_zero=True),
    "mouse_clicks": _score_number("ACTIVITY_CLICK_WEIGHT", 0.3, allow_zero=True),
    "key_presses": _score_number("ACTIVITY_KEY_WEIGHT", 0.5, allow_zero=True),
}
if not isfinite(sum(ACTIVITY_SCORE_WEIGHTS.values())) or sum(ACTIVITY_SCORE_WEIGHTS.values()) <= 0:
    raise ValueError("Activity score weights must have a finite, positive sum.")

# At these per-minute event rates each component reaches its cap of 1.0.
# These are calibration defaults, not targets or judgments about a user's work.
ACTIVITY_REFERENCE_COUNTS_PER_MINUTE: dict[str, float] = {
    "mouse_movements": _score_number("ACTIVITY_MOVEMENTS_PER_MINUTE", 120.0),
    "mouse_clicks": _score_number("ACTIVITY_CLICKS_PER_MINUTE", 30.0),
    "key_presses": _score_number("ACTIVITY_KEYS_PER_MINUTE", 120.0),
}

# This module only defines paths. A database is created only when OfflineQueue
# is explicitly constructed. The parent must be a dedicated, private directory.
def _offline_queue_path() -> Path | None:
    override = os.environ.get("OFFLINE_QUEUE_PATH")
    if override is not None:
        if not override.strip():
            raise ValueError("OFFLINE_QUEUE_PATH must not be blank.")
        return Path(override)
    local_app_data = os.environ.get("LOCALAPPDATA")
    if local_app_data:
        return Path(local_app_data) / "WorkPulse" / "queue" / "activity.sqlite3"
    # Importing unrelated tracking configuration must not require a user profile.
    # Queue construction fails closed unless an explicit local path is provided.
    return None


OFFLINE_QUEUE_PATH: Path | None = _offline_queue_path()
OFFLINE_QUEUE_RETENTION_DAYS: int = _positive_integer("OFFLINE_QUEUE_RETENTION_DAYS", 7)
OFFLINE_QUEUE_MAX_RECORDS: int = _positive_integer("OFFLINE_QUEUE_MAX_RECORDS", 10000)
OFFLINE_QUEUE_MAX_BYTES: int = _positive_integer("OFFLINE_QUEUE_MAX_BYTES", 64 * 1024 * 1024)
OFFLINE_QUEUE_MAX_RECORD_BYTES: int = _positive_integer("OFFLINE_QUEUE_MAX_RECORD_BYTES", 64 * 1024)
OFFLINE_QUEUE_DB_TIMEOUT: int = _positive_seconds("OFFLINE_QUEUE_DB_TIMEOUT", 5)

# Fixed IANA policy timezone, independent of the Windows display timezone.
# Environment changes take effect on restart; an authorized controller may
# replace the policy explicitly. Invalid settings fail closed during startup.
WORKING_TIMEZONE = os.environ.get("WORKING_TIMEZONE", "Asia/Colombo").strip()
try:
    ZoneInfo(WORKING_TIMEZONE)
except (ZoneInfoNotFoundError, ValueError):
    raise ValueError("WORKING_TIMEZONE must be an installed IANA timezone.") from None

def _working_time(name, default):
    value = os.environ.get(name, default)
    if not re.fullmatch(r"(?:[01][0-9]|2[0-3]):[0-5][0-9]", value):
        raise ValueError(f"{name} must use 24-hour HH:MM format.")
    return wall_time.fromisoformat(value)

WORKING_START = _working_time("WORKING_START", "09:00")
WORKING_END = _working_time("WORKING_END", "17:30")
if WORKING_START == WORKING_END:
    raise ValueError("Working-hours start and end must differ.")
try:
    WORKING_DAYS = frozenset(int(day.strip()) for day in os.environ.get(
        "WORKING_DAYS", "0,1,2,3,4").split(","))
    if not WORKING_DAYS or not WORKING_DAYS <= set(range(7)):
        raise ValueError
except ValueError:
    raise ValueError("WORKING_DAYS must list weekday numbers 0 (Monday) to 6 (Sunday).") from None
WORKING_POLICY_CHECK_SECONDS = 0.25

# Opt-in performance diagnostics; normal tracking never starts the sampler.
PERF_SAMPLE_SECONDS = _positive_seconds("PERF_SAMPLE_SECONDS", 1)
PERF_PHASE_SECONDS = _positive_seconds("PERF_PHASE_SECONDS", 15)
PERF_LIFECYCLE_CYCLES = _positive_integer("PERF_LIFECYCLE_CYCLES", 10)
PERF_EVENT_HZ = _positive_integer("PERF_EVENT_HZ", 20)
PERF_MAX_AVG_CPU_PERCENT = _positive_integer("PERF_MAX_AVG_CPU_PERCENT", 5)
PERF_MAX_PEAK_CPU_PERCENT = _positive_integer("PERF_MAX_PEAK_CPU_PERCENT", 25)
PERF_MAX_MEMORY_MB = _positive_integer("PERF_MAX_MEMORY_MB", 200)
PERF_MAX_RSS_GROWTH_MB = _positive_integer("PERF_MAX_RSS_GROWTH_MB", 10)
PERF_MAX_PYTHON_GROWTH_MB = _positive_integer("PERF_MAX_PYTHON_GROWTH_MB", 2)
PERF_MAX_ADDITIONAL_THREADS = _positive_integer("PERF_MAX_ADDITIONAL_THREADS", 8)
PERF_REPORT_DIRECTORY = Path(os.environ.get(
    "PERF_REPORT_DIRECTORY", str(Path(__file__).resolve().parents[1] / "reports")))

# Operational logs contain fixed event messages only, never activity payloads.
_log_base = (Path(os.environ["LOCALAPPDATA"]) / "WorkPulse" if os.environ.get("LOCALAPPDATA")
             else Path(__file__).resolve().parents[1])
LOG_DIRECTORY = Path(os.environ.get("LOG_DIRECTORY", str(_log_base / "logs")))
LOG_MAX_BYTES = _positive_integer("LOG_MAX_BYTES", 2 * 1024 * 1024)
LOG_BACKUP_COUNT = _positive_integer("LOG_BACKUP_COUNT", 3)
LOG_REPEAT_SECONDS = _positive_seconds("LOG_REPEAT_SECONDS", 30)
LOG_LEVEL = os.environ.get("LOG_LEVEL", "INFO").upper().strip()
if LOG_LEVEL not in {"DEBUG", "INFO", "WARNING", "ERROR"}:
    raise ValueError("LOG_LEVEL must be DEBUG, INFO, WARNING or ERROR.")
