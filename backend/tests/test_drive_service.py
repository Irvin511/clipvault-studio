from __future__ import annotations

from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import MagicMock, patch

import pytest
from fastapi.testclient import TestClient

from app.config import Settings, get_settings
from app.main import create_app
from app.models import DriveProjectItem, ProjectMetadataPayload, ProjectStatus
from app.services.drive_service import (
    GoogleDriveService,
    build_project_folder_name,
    format_metadata_txt,
)
from scripts.verify_video_engine import create_synthetic_vertical_video


@pytest.fixture()
def unconfigured_client(tmp_path: Path):
    settings = Settings(
        data_dir=str(tmp_path / "data"),
        temp_video_dir=str(tmp_path / "temp_videos"),
        pending_cache_dir=str(tmp_path / "pending_sync"),
        google_token_file=str(tmp_path / "google_token.json"),
        google_client_id="",
        google_client_secret="",
        ffmpeg_x264_preset="veryfast",
    )
    app = create_app()
    app.dependency_overrides[get_settings] = lambda: settings
    return TestClient(app), settings, tmp_path


def test_folder_naming_and_metadata_txt_formatting():
    dt = datetime(2026, 12, 3, 18, 0, tzinfo=timezone.utc)
    folder = build_project_folder_name("IA en 60 segundos: ¡Truco Pro!", created_at=dt)
    assert folder == "2026-12-03_IA-en-60-segundos-Truco-Pro"

    txt = format_metadata_txt(
        {
            "title": "Cómo usar NotebookLM 🚀",
            "status": "Listo para publicar",
            "created_at": "2026-12-03T18:00:00+00:00",
            "updated_at": "2026-12-03T18:05:00+00:00",
            "description": "Línea 1\nLínea 2 #AI #NotebookLM",
            "pinned_message": "Descarga aquí 👉 https://example.com",
            "original_filename": "clip.mp4",
            "cut_timestamp": 41.25,
            "original_duration": 44.3,
            "trimmed_duration": 41.25,
            "resolution": "1080x1920",
            "fps": 30.0,
            "encoding_mode": "high_fidelity_reencode",
        }
    )
    assert "Cómo usar NotebookLM 🚀" in txt
    assert "Línea 1\nLínea 2 #AI #NotebookLM" in txt
    assert "Descarga aquí 👉 https://example.com" in txt
    assert "41.250 s" in txt


def test_honest_unconfigured_drive_status_and_auth_url(unconfigured_client):
    client, _settings, _tmp = unconfigured_client
    status = client.get("/api/drive/status")
    assert status.status_code == 200
    data = status.json()
    assert data["configured"] is False
    assert data["connected"] is False
    assert data["ffmpeg_available"] is True
    assert isinstance(data["setup_instructions"], list) and len(data["setup_instructions"]) >= 5

    auth = client.get("/api/drive/auth-url")
    assert auth.status_code == 503


def test_save_falls_back_to_pending_cache_and_retries_with_cleanup(unconfigured_client):
    client, settings, tmp_path = unconfigured_client
    sample_mp4 = tmp_path / "clip.mp4"
    create_synthetic_vertical_video(sample_mp4, content_seconds=5.0, outro_seconds=2.5, width=360, height=640, fps=30)

    with sample_mp4.open("rb") as fh:
        up = client.post("/api/videos/upload", files={"file": ("clip.mp4", fh, "video/mp4")}).json()
    tr = client.post("/api/trim-video", json={"video_id": up["video_id"], "cut_time": 4.9, "mode": "high_fidelity"}).json()

    # Save while Drive is unconfigured -> MUST preserve in pending cache, not fail silently
    save_resp = client.post(
        "/api/drive/save-project",
        json={
            "trimmed_video_id": tr["trimmed_video_id"],
            "source_video_id": up["video_id"],
            "title": "Mi Video Vertical",
            "description": "Descripción multilínea\n#Shorts",
            "pinned_message": "Comenta abajo 👇",
            "status": "Listo para publicar",
            "original_filename": "clip.mp4",
            "cut_timestamp": 4.9,
            "original_duration": 7.5,
            "trimmed_duration": 4.9,
            "encoding_mode": tr["encoding_mode"],
            "resolution": "360x640",
            "fps": 30.0,
        },
    )
    assert save_resp.status_code == 200
    save_data = save_resp.json()
    assert save_data["synced"] is False
    job_id = save_data["pending_job_id"]
    assert job_id and job_id.startswith("pending_")

    # Pending project appears in library and can be filtered by status & updated
    lib = client.get("/api/drive/projects", params={"status": "Listo para publicar"}).json()
    assert len(lib) == 1
    assert lib[0]["id"] == job_id

    upd = client.put(
        f"/api/drive/projects/{job_id}/metadata",
        json={
            "title": "Mi Video Vertical Editado",
            "description": "Nueva desc",
            "pinned_message": "Link fijado",
            "status": "Publicado",
        },
    )
    assert upd.status_code == 200
    assert upd.json()["status"] == "Publicado"

    # Unit-test retry sync using a mocked Drive upload -> verifies cleanup of temp + pending cache
    fake_synced_project = DriveProjectItem(
        id="drive_folder_123",
        folder_id="drive_folder_123",
        folder_name="2026-12-03_Mi-Video-Vertical",
        title="Mi Video Vertical Editado",
        description="Nueva desc",
        pinned_message="Link fijado",
        status=ProjectStatus.PUBLISHED,
        created_at="2026-12-03T18:00:00+00:00",
        updated_at="2026-12-03T18:05:00+00:00",
        source="drive",
    )
    with patch.object(GoogleDriveService, "upload_project", return_value=fake_synced_project) as mock_up:
        retry = client.post(f"/api/cache/pending/{job_id}/retry")
        assert retry.status_code == 200
        retry_data = retry.json()
        assert retry_data["synced"] is True
        assert retry_data["temp_cleaned"] is True
        mock_up.assert_called_once()

    # Pending cache and temporary source/trimmed videos must now be deleted
    assert client.get("/api/cache/pending").json() == []
    assert not list(settings.temp_video_path.glob(f"{tr['trimmed_video_id']}*"))
    assert not list(settings.temp_video_path.glob(f"{up['video_id']}*"))


def test_drive_service_update_metadata_does_not_reupload_video(tmp_path: Path):
    """Unit test verifying update_project_metadata ONLY updates metadatos.json and metadatos.txt."""
    settings = Settings(
        data_dir=str(tmp_path / "data"),
        google_client_id="fake-client-id-for-unit-test",
        google_client_secret="fake-secret-for-unit-test",
    )
    drive = GoogleDriveService(settings)

    mock_service = MagicMock()
    files_api = mock_service.files.return_value
    files_api.get.return_value.execute.return_value = {
        "id": "folder_abc",
        "name": "2026-12-03_Test",
        "webViewLink": "https://drive.google.com/drive/folders/folder_abc",
        "createdTime": "2026-12-03T18:00:00Z",
    }
    files_api.list.return_value.execute.return_value = {
        "files": [
            {"id": "vid_1", "name": "video_editado.mp4", "webViewLink": "https://drive/vid_1"},
            {"id": "json_1", "name": "metadatos.json"},
            {"id": "txt_1", "name": "metadatos.txt"},
        ]
    }
    files_api.update.return_value.execute.return_value = {"id": "ok"}

    with patch.object(drive, "_build_client", return_value=mock_service), patch.object(
        drive, "_download_json_file", return_value={"created_at": "2026-12-03T18:00:00Z", "cut_timestamp": 31.2}
    ):
        updated = drive.update_project_metadata(
            "folder_abc",
            ProjectMetadataPayload(
                title="Nuevo Título",
                description="Desc actualizada",
                pinned_message="Mensaje fijado",
                status=ProjectStatus.READY,
            ),
        )

    assert updated.title == "Nuevo Título"
    assert updated.status == ProjectStatus.READY
    assert updated.video_file_id == "vid_1"

    updated_file_ids = [call.kwargs.get("fileId") for call in files_api.update.call_args_list]
    assert "json_1" in updated_file_ids
    assert "txt_1" in updated_file_ids
    assert "vid_1" not in updated_file_ids  # Video was NOT re-uploaded!


def test_retrocompatible_metadata_and_publish_revert_and_video_download(unconfigured_client):
    client, _settings, tmp_path = unconfigured_client
    sample_mp4 = tmp_path / "publish_flow.mp4"
    create_synthetic_vertical_video(sample_mp4, content_seconds=4.5, outro_seconds=2.5, width=360, height=640, fps=30)

    with sample_mp4.open("rb") as fh:
        up = client.post("/api/videos/upload", files={"file": ("publish_flow.mp4", fh, "video/mp4")}).json()
    tr = client.post("/api/trim-video", json={"video_id": up["video_id"], "cut_time": 4.4, "mode": "high_fidelity"}).json()

    # Save with fecha_planeada and notas_internas
    sv = client.post(
        "/api/drive/save-project",
        json={
            "trimmed_video_id": tr["trimmed_video_id"],
            "source_video_id": up["video_id"],
            "title": "Clip Diferido",
            "description": "Texto listo",
            "pinned_message": "Link fijado",
            "status": "Listo para publicar",
            "fecha_planeada": "2026-12-10",
            "notas_internas": "Publicar a las 18:00",
            "original_filename": "publish_flow.mp4",
            "cut_timestamp": 4.4,
            "original_duration": 7.0,
            "trimmed_duration": 4.4,
            "encoding_mode": tr["encoding_mode"],
            "resolution": "360x640",
            "fps": 30.0,
        },
    ).json()
    job_id = sv["pending_job_id"]
    assert sv["project"]["fecha_planeada"] == "2026-12-10"
    assert sv["project"]["fecha_publicacion"] is None
    assert sv["project"]["notas_internas"] == "Publicar a las 18:00"
    assert sv["project"]["video_download_url"] == f"/api/drive/projects/{job_id}/video?download=1"

    # Direct download endpoint returns MP4 attachment
    dl = client.get(sv["project"]["video_download_url"])
    assert dl.status_code == 200
    assert dl.headers["content-type"] == "video/mp4"
    assert "attachment" in dl.headers.get("content-disposition", "")
    assert len(dl.content) > 1000

    # Mark as Publicado -> auto-stamps fecha_publicacion
    pub = client.put(
        f"/api/drive/projects/{job_id}/metadata",
        json={
            "title": "Clip Diferido",
            "description": "Texto listo",
            "pinned_message": "Link fijado",
            "status": "Publicado",
            "fecha_planeada": "2026-12-10",
            "notas_internas": "Publicar a las 18:00",
        },
    ).json()
    assert pub["status"] == "Publicado"
    assert pub["fecha_publicacion"] is not None

    # Revert back to Listo para publicar -> clears fecha_publicacion
    rev = client.put(
        f"/api/drive/projects/{job_id}/metadata",
        json={
            "title": "Clip Diferido",
            "description": "Texto listo",
            "pinned_message": "Link fijado",
            "status": "Listo para publicar",
            "fecha_planeada": "2026-12-10",
            "notas_internas": "Publicar a las 18:00",
        },
    ).json()
    assert rev["status"] == "Listo para publicar"
    assert rev["fecha_publicacion"] is None


def test_old_drive_metadata_without_new_fields_loads_retrocompatibly(tmp_path: Path):
    settings = Settings(data_dir=str(tmp_path / "data"))
    drive = GoogleDriveService(settings)
    legacy_metadata = {
        "title": "Video Antiguo",
        "description": "Sin campos nuevos",
        "pinned_message": "",
        "status": "Borrador",
        "created_at": "2026-11-01T12:00:00Z",
        "updated_at": "2026-11-01T12:00:00Z",
    }
    item = drive._build_project_item(
        folder_id="legacy_123",
        folder_name="2026-11-01_Video-Antiguo",
        folder_link="https://drive.google.com/drive/folders/legacy_123",
        metadata=legacy_metadata,
        video_file_id="vid_legacy",
        video_link="https://drive.google.com/file/d/vid_legacy/view",
        thumbnail_url=None,
    )
    assert item.fecha_planeada is None
    assert item.fecha_publicacion is None
    assert item.notas_internas is None
    assert item.video_download_url == "/api/drive/projects/legacy_123/video?download=1"


def test_delete_published_project_local_and_drive(unconfigured_client):
    client, _settings, tmp_path = unconfigured_client
    sample_mp4 = tmp_path / "to_delete.mp4"
    create_synthetic_vertical_video(sample_mp4, content_seconds=4.0, outro_seconds=2.0, width=360, height=640, fps=30)

    with sample_mp4.open("rb") as fh:
        up = client.post("/api/videos/upload", files={"file": ("to_delete.mp4", fh, "video/mp4")}).json()
    tr = client.post("/api/trim-video", json={"video_id": up["video_id"], "cut_time": 3.9, "mode": "high_fidelity"}).json()
    sv = client.post(
        "/api/drive/save-project",
        json={
            "trimmed_video_id": tr["trimmed_video_id"],
            "source_video_id": up["video_id"],
            "title": "Publicado para borrar",
            "description": "Desc",
            "pinned_message": "Msg",
            "status": "Publicado",
            "original_filename": "to_delete.mp4",
            "cut_timestamp": 3.9,
            "original_duration": 6.0,
            "trimmed_duration": 3.9,
            "encoding_mode": tr["encoding_mode"],
            "resolution": "360x640",
            "fps": 30.0,
        },
    ).json()
    job_id = sv["pending_job_id"]

    # Delete local published clip
    del_local = client.delete(f"/api/drive/projects/{job_id}")
    assert del_local.status_code == 200
    assert client.get("/api/drive/projects").json() == []

    # Delete Drive project calls trash_project
    with patch.object(GoogleDriveService, "trash_project", return_value=True) as mock_trash:
        del_drive = client.delete("/api/drive/projects/drive_folder_xyz")
        assert del_drive.status_code == 200
        mock_trash.assert_called_once_with(folder_id="drive_folder_xyz")


