from __future__ import annotations

import json
import shutil
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional

from app.config import Settings
from app.models import DriveProjectItem, ProjectMetadataPayload, ProjectStatus


class LocalCacheService:
    """
    Manages temporary uploaded/trimmed videos and a persistent pending-sync cache
    so users never lose trimmed videos or metadata if Google Drive sync fails.
    Automatically cleans up temporary files once Drive upload is confirmed.
    """

    def __init__(self, settings: Settings) -> None:
        self.settings = settings
        self.temp_dir = settings.temp_video_path
        self.pending_dir = settings.pending_cache_path

    # ---- Temporary video workspace ----

    def _video_meta_path(self, video_id: str) -> Path:
        return self.temp_dir / f"{video_id}.meta.json"

    def register_temp_video(
        self,
        video_id: str,
        file_path: Path,
        original_filename: str,
        thumbnail_path: Optional[Path] = None,
        extra: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        record: Dict[str, Any] = {
            "video_id": video_id,
            "file_path": str(file_path.resolve()),
            "original_filename": original_filename,
            "thumbnail_path": str(thumbnail_path.resolve()) if thumbnail_path and thumbnail_path.exists() else None,
            "created_at": datetime.now(timezone.utc).isoformat(),
            **(extra or {}),
        }
        self._video_meta_path(video_id).write_text(json.dumps(record, ensure_ascii=False, indent=2), encoding="utf-8")
        return record

    def get_temp_video(self, video_id: str) -> Optional[Dict[str, Any]]:
        meta_path = self._video_meta_path(video_id)
        if not meta_path.exists():
            return None
        try:
            data = json.loads(meta_path.read_text(encoding="utf-8"))
            if not Path(data["file_path"]).exists():
                return None
            return data
        except Exception:
            return None

    def cleanup_temp_videos(self, video_ids: List[str]) -> bool:
        """Delete temporary video, thumbnail, and metadata files after confirmed Drive upload."""
        cleaned = False
        for vid in video_ids:
            if not vid:
                continue
            record = self.get_temp_video(vid)
            meta_path = self._video_meta_path(vid)
            if record:
                for key in ("file_path", "thumbnail_path"):
                    raw_path = record.get(key)
                    if raw_path:
                        p = Path(raw_path)
                        if p.exists() and p.is_file():
                            p.unlink(missing_ok=True)
                            cleaned = True
            if meta_path.exists():
                meta_path.unlink(missing_ok=True)
                cleaned = True
        return cleaned

    # ---- Pending Drive sync cache ----

    def save_pending_sync(
        self,
        trimmed_video_path: Path,
        thumbnail_path: Optional[Path],
        folder_name: str,
        metadata_dict: Dict[str, Any],
        root_folder_name: str,
        sync_error: str,
        source_video_id: Optional[str] = None,
        trimmed_video_id: Optional[str] = None,
    ) -> DriveProjectItem:
        job_id = f"pending_{uuid.uuid4().hex[:12]}"
        job_dir = self.pending_dir / job_id
        job_dir.mkdir(parents=True, exist_ok=True)

        cached_video = job_dir / "video_editado.mp4"
        shutil.copy2(trimmed_video_path, cached_video)

        cached_thumb: Optional[Path] = None
        if thumbnail_path and thumbnail_path.exists():
            cached_thumb = job_dir / "thumbnail.jpg"
            shutil.copy2(thumbnail_path, cached_thumb)

        job_manifest = {
            "job_id": job_id,
            "folder_name": folder_name,
            "root_folder_name": root_folder_name,
            "video_path": str(cached_video.resolve()),
            "thumbnail_path": str(cached_thumb.resolve()) if cached_thumb else None,
            "metadata": metadata_dict,
            "sync_error": sync_error,
            "source_video_id": source_video_id,
            "trimmed_video_id": trimmed_video_id,
            "saved_at": datetime.now(timezone.utc).isoformat(),
        }
        (job_dir / "job.json").write_text(json.dumps(job_manifest, ensure_ascii=False, indent=2), encoding="utf-8")
        return self._manifest_to_project_item(job_manifest)

    def list_pending_sync(self) -> List[DriveProjectItem]:
        items: List[DriveProjectItem] = []
        for job_json in sorted(self.pending_dir.glob("*/job.json"), reverse=True):
            try:
                manifest = json.loads(job_json.read_text(encoding="utf-8"))
                if Path(manifest["video_path"]).exists():
                    items.append(self._manifest_to_project_item(manifest))
            except Exception:
                continue
        return items

    def get_pending_manifest(self, job_id: str) -> Optional[Dict[str, Any]]:
        job_json = self.pending_dir / job_id / "job.json"
        if not job_json.exists():
            return None
        return json.loads(job_json.read_text(encoding="utf-8"))

    def update_pending_metadata(self, job_id: str, payload: ProjectMetadataPayload) -> Optional[DriveProjectItem]:
        manifest = self.get_pending_manifest(job_id)
        if not manifest:
            return None
        meta = manifest["metadata"]
        now_iso = datetime.now(timezone.utc).isoformat()
        prev_status = meta.get("status")

        meta["title"] = payload.title
        meta["description"] = payload.description
        meta["pinned_message"] = payload.pinned_message
        meta["status"] = payload.status.value
        meta["updated_at"] = now_iso
        meta["fecha_planeada"] = payload.fecha_planeada or None
        meta["notas_internas"] = payload.notas_internas if payload.notas_internas else None
        meta["canal"] = payload.canal.strip() if payload.canal else None
        if payload.plataformas is not None:
            meta["plataformas"] = {
                "tiktok": bool(payload.plataformas.get("tiktok", False)),
                "shorts": bool(payload.plataformas.get("shorts", False)),
                "reels": bool(payload.plataformas.get("reels", False)),
            }

        if payload.status == ProjectStatus.PUBLISHED:
            if payload.fecha_publicacion:
                meta["fecha_publicacion"] = payload.fecha_publicacion
            elif not meta.get("fecha_publicacion") or prev_status != ProjectStatus.PUBLISHED.value:
                meta["fecha_publicacion"] = now_iso
        else:
            meta["fecha_publicacion"] = payload.fecha_publicacion if payload.fecha_publicacion else None

        (self.pending_dir / job_id / "job.json").write_text(
            json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8"
        )
        return self._manifest_to_project_item(manifest)

    def update_pending_error(self, job_id: str, error_message: str) -> None:
        manifest = self.get_pending_manifest(job_id)
        if not manifest:
            return
        manifest["sync_error"] = error_message
        (self.pending_dir / job_id / "job.json").write_text(
            json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8"
        )

    def delete_pending_sync(self, job_id: str) -> bool:
        job_dir = self.pending_dir / job_id
        if job_dir.exists() and job_dir.is_dir():
            shutil.rmtree(job_dir, ignore_errors=True)
            return True
        return False

    def _manifest_to_project_item(self, manifest: Dict[str, Any]) -> DriveProjectItem:
        meta = manifest["metadata"]
        job_id = manifest["job_id"]
        thumb_url = f"/api/cache/pending/{job_id}/thumbnail" if manifest.get("thumbnail_path") else None
        status_raw = meta.get("status", ProjectStatus.DRAFT.value)
        try:
            status = ProjectStatus(status_raw)
        except ValueError:
            status = ProjectStatus.DRAFT

        raw_plat = meta.get("plataformas") or {}
        plataformas = {
            "tiktok": bool(raw_plat.get("tiktok", False)),
            "shorts": bool(raw_plat.get("shorts", False)),
            "reels": bool(raw_plat.get("reels", False)),
        }

        return DriveProjectItem(
            id=job_id,
            folder_id=None,
            folder_name=manifest["folder_name"],
            title=meta.get("title", "Sin título"),
            description=meta.get("description", ""),
            pinned_message=meta.get("pinned_message", ""),
            status=status,
            created_at=meta.get("created_at", manifest.get("saved_at", "")),
            updated_at=meta.get("updated_at", manifest.get("saved_at", "")),
            fecha_planeada=meta.get("fecha_planeada"),
            fecha_publicacion=meta.get("fecha_publicacion"),
            notas_internas=meta.get("notas_internas"),
            canal=meta.get("canal"),
            plataformas=plataformas,
            cut_timestamp=meta.get("cut_timestamp"),
            original_duration=meta.get("original_duration"),
            trimmed_duration=meta.get("trimmed_duration"),
            original_filename=meta.get("original_filename"),
            encoding_mode=meta.get("encoding_mode"),
            resolution=meta.get("resolution"),
            fps=meta.get("fps"),
            thumbnail_url=thumb_url,
            video_stream_url=f"/api/drive/projects/{job_id}/video",
            video_download_url=f"/api/drive/projects/{job_id}/video?download=1",
            source="pending_cache",
            sync_error=manifest.get("sync_error"),
            pending_job_id=job_id,
        )
