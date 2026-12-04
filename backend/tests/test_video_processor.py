from __future__ import annotations

from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.config import Settings, get_settings
from app.main import create_app
from scripts.verify_video_engine import create_synthetic_vertical_video


@pytest.fixture()
def isolated_env(tmp_path: Path):
    settings = Settings(
        data_dir=str(tmp_path / "data"),
        temp_video_dir=str(tmp_path / "temp_videos"),
        pending_cache_dir=str(tmp_path / "pending_sync"),
        google_token_file=str(tmp_path / "google_token.json"),
        google_client_id="",
        google_client_secret="",
        ffmpeg_x264_preset="veryfast",  # fast test execution while verifying same pipeline
    )
    app = create_app()
    app.dependency_overrides[get_settings] = lambda: settings
    client = TestClient(app)
    return client, settings, tmp_path


def test_upload_analyze_and_trim_gemini_notebook_video(isolated_env):
    client, _settings, tmp_path = isolated_env
    sample_mp4 = tmp_path / "notebooklm_clip.mp4"
    create_synthetic_vertical_video(
        sample_mp4, content_seconds=8.0, outro_seconds=3.0, width=540, height=960, fps=30
    )

    with sample_mp4.open("rb") as fh:
        up = client.post("/api/videos/upload", files={"file": ("notebooklm_clip.mp4", fh, "video/mp4")})
    assert up.status_code == 200, up.text
    up_data = up.json()
    video_id = up_data["video_id"]
    assert up_data["video_info"]["width"] == 540
    assert up_data["video_info"]["height"] == 960
    assert up_data["video_info"]["aspect_ratio"] == "9:16"

    # Analyze outro via video_id
    an = client.post("/api/analyze-outro", json={"video_id": video_id})
    assert an.status_code == 200, an.text
    an_data = an.json()
    assert an_data["detected"] is True
    assert abs(an_data["suggested_cut_time"] - 8.0) <= 0.3
    assert an_data["confidence"] >= 0.7
    assert abs(an_data["preview_start_time"] - (an_data["suggested_cut_time"] - 2.0)) <= 0.05

    # Trim video preserving exact resolution, FPS, and audio
    tr = client.post(
        "/api/trim-video",
        json={"video_id": video_id, "cut_time": an_data["suggested_cut_time"], "mode": "auto"},
    )
    assert tr.status_code == 200, tr.text
    tr_data = tr.json()
    assert tr_data["quality_report"]["same_resolution"] is True
    assert tr_data["quality_report"]["same_fps"] is True
    assert tr_data["quality_report"]["audio_copied"] is True
    assert tr_data["trimmed_info"]["width"] == 540
    assert tr_data["trimmed_info"]["height"] == 960
    assert abs(tr_data["trimmed_info"]["duration"] - an_data["suggested_cut_time"]) <= 0.15

    # Stream trimmed video supports Range requests
    stream_resp = client.get(tr_data["stream_url"], headers={"Range": "bytes=0-1023"})
    assert stream_resp.status_code in (200, 206)


def test_no_outro_edge_case_allows_manual_cut(isolated_env):
    client, _settings, tmp_path = isolated_env
    sample_mp4 = tmp_path / "no_outro.mp4"
    create_synthetic_vertical_video(
        sample_mp4, content_seconds=7.0, outro_seconds=0.0, width=540, height=960, fps=30
    )

    with sample_mp4.open("rb") as fh:
        an = client.post("/api/analyze-outro", files={"file": ("no_outro.mp4", fh, "video/mp4")})
    assert an.status_code == 200, an.text
    an_data = an.json()
    assert an_data["detected"] is False

    # Manual cut still works seamlessly
    tr = client.post(
        "/api/trim-video",
        json={"video_id": an_data["video_id"], "cut_time": 5.5, "mode": "high_fidelity"},
    )
    assert tr.status_code == 200, tr.text
    assert abs(tr.json()["trimmed_info"]["duration"] - 5.5) <= 0.15
