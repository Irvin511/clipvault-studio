from __future__ import annotations

from functools import lru_cache
from pathlib import Path
from typing import List

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict


PROJECT_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_ENV_FILES = (
    str(PROJECT_ROOT / ".env"),
    str(PROJECT_ROOT / "backend" / ".env"),
)


class Settings(BaseSettings):
    """Application settings loaded from environment variables or .env files."""

    model_config = SettingsConfigDict(
        env_file=DEFAULT_ENV_FILES,
        env_file_encoding="utf-8",
        extra="ignore",
    )

    app_env: str = Field(default="development")
    backend_host: str = Field(default="0.0.0.0")
    backend_port: int = Field(default=8000)
    frontend_url: str = Field(default="http://localhost:5173")
    session_secret: str = Field(default="dev-insecure-session-secret-change-me")

    # Storage directories
    data_dir: str = Field(default=str(PROJECT_ROOT / ".clipvault_data"))
    temp_video_dir: str = Field(default=str(PROJECT_ROOT / ".clipvault_data" / "temp_videos"))
    pending_cache_dir: str = Field(default=str(PROJECT_ROOT / ".clipvault_data" / "pending_sync"))
    google_token_file: str = Field(default=str(PROJECT_ROOT / ".clipvault_data" / "google_token.json"))
    max_upload_mb: int = Field(default=500)

    # Google Drive OAuth 2.0
    google_client_id: str = Field(default="")
    google_client_secret: str = Field(default="")
    google_redirect_uri: str = Field(default="http://localhost:8000/api/drive/callback")
    google_drive_root_folder: str = Field(default="ClipVault_Videos")
    google_drive_scopes: str = Field(
        default="https://www.googleapis.com/auth/drive.file,https://www.googleapis.com/auth/drive.readonly"
    )

    # Video Engine (FFmpeg / OpenCV)
    ffmpeg_bin: str = Field(default="ffmpeg")
    ffprobe_bin: str = Field(default="ffprobe")
    outro_scan_window_seconds: float = Field(default=10.0)
    outro_coarse_fps: float = Field(default=5.0)
    outro_white_luminance_threshold: int = Field(default=235)
    outro_white_ratio_threshold: float = Field(default=0.75)
    ffmpeg_x264_crf: int = Field(default=16)
    ffmpeg_x264_preset: str = Field(default="slow")

    @property
    def data_path(self) -> Path:
        path = Path(self.data_dir)
        if not path.is_absolute():
            path = (PROJECT_ROOT / path).resolve()
        path.mkdir(parents=True, exist_ok=True)
        return path

    @property
    def temp_video_path(self) -> Path:
        path = Path(self.temp_video_dir)
        if not path.is_absolute():
            path = (PROJECT_ROOT / path).resolve()
        path.mkdir(parents=True, exist_ok=True)
        return path

    @property
    def pending_cache_path(self) -> Path:
        path = Path(self.pending_cache_dir)
        if not path.is_absolute():
            path = (PROJECT_ROOT / path).resolve()
        path.mkdir(parents=True, exist_ok=True)
        return path

    @property
    def google_token_path(self) -> Path:
        path = Path(self.google_token_file)
        if not path.is_absolute():
            path = (PROJECT_ROOT / path).resolve()
        path.parent.mkdir(parents=True, exist_ok=True)
        return path

    @property
    def drive_scopes_list(self) -> List[str]:
        return [s.strip() for s in self.google_drive_scopes.split(",") if s.strip()]

    @property
    def google_oauth_configured(self) -> bool:
        cid = self.google_client_id.strip()
        csec = self.google_client_secret.strip()
        if not cid or not csec:
            return False
        placeholder_markers = ("your_", "tu_", "placeholder", "example", "changeme")
        if any(m in cid.lower() or m in csec.lower() for m in placeholder_markers):
            return False
        return True


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    return Settings()
