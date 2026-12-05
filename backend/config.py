"""Environment-based application configuration."""

import os
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parent.parent


class Config:
    """Default settings, overridable through environment variables."""

    PROJECT_ROOT = PROJECT_ROOT
    SECRET_KEY = os.environ.get("FOCUX_SECRET_KEY", "development-only-change-me")
    DATABASE_PATH = Path(os.environ.get("FOCUX_DATABASE_PATH", PROJECT_ROOT / "instance" / "tracker.db"))
    REPORTING_TIMEZONE = "Asia/Kolkata"
    HOST = os.environ.get("FOCUX_HOST", "0.0.0.0")
    PORT = int(os.environ.get("FOCUX_PORT", "5000"))
    DEBUG = os.environ.get("FOCUX_DEBUG", "false").strip().lower() in {"1", "true", "yes"}