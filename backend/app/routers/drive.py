from __future__ import annotations

import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import List, Optional
from urllib.parse import urlencode

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import FileResponse, RedirectResponse, StreamingResponse

from app.config import Settings, get_settings
from app.models import (
    DriveBrowseResponse,
    DriveImportRequest,
    DriveProjectItem,
    DriveRootFolderUpdateRequest,
    DriveStatusResponse,
    GenericMessageResponse,
    ProjectMetadataPayload,
    ProjectStatus,
    SaveProjectRequest,
    SaveProjectResponse,
    UploadVideoResponse,
)
from app.services.drive_service import (
    DriveNotConfiguredError,
    DriveNotConnectedError,
    DriveSyncError,
    GoogleDriveService,
    build_project_folder_name,
    sanitize_folder_slug,
)
from app.services.local_cache import LocalCacheService
from app.services.video_processor import (
    VideoProcessingError,
    check_ffmpeg_tools,
    generate_thumbnail,
    probe_video,
)

router = APIRouter(prefix="/api", tags=["drive"])


def _get_drive(settings: Settings = Depends(get_settings)) -> GoogleDriveService:
    return GoogleDriveService(settings)


def _get_cache(settings: Settings = Depends(get_settings)) -> LocalCacheService:
    return LocalCacheService(settings)


@router.get("/drive/status", response_model=DriveStatusResponse)
def drive_status(
    settings: Settings = Depends(get_settings),
    drive: GoogleDriveService = Depends(_get_drive),
) -> DriveStatusResponse:
    """Return honest status of Google Drive OAuth 2.0 configuration, connection, and FFmpeg availability."""
    configured = drive.is_configured()
    connected = drive.is_connected() if configured else False
    email = drive.get_connected_user_email() if connected else None
    ffmpeg_ok, ffprobe_ok, ffmpeg_ver = check_ffmpeg_tools(settings)

    return DriveStatusResponse(
        configured=configured,
        connected=connected,
        user_email=email,
        root_folder_name=drive.get_root_folder_name(),
        scopes=settings.drive_scopes_list,
        redirect_uri=settings.google_redirect_uri,
        setup_instructions=None if configured else drive.get_setup_instructions(),
        ffmpeg_available=ffmpeg_ok,
        ffprobe_available=ffprobe_ok,
        ffmpeg_version=ffmpeg_ver,
    )


@router.get("/drive/auth-url")
def drive_auth_url(drive: GoogleDriveService = Depends(_get_drive)) -> dict:
    try:
        auth_url, state = drive.get_authorization_url()
        return {"auth_url": auth_url, "state": state}
    except DriveNotConfiguredError as exc:
        raise HTTPException(
            status_code=503,
            detail={
                "error": str(exc),
                "setup_instructions": drive.get_setup_instructions(),
            },
        ) from exc


@router.get("/drive/callback")
def drive_oauth_callback(
    code: Optional[str] = None,
    state: Optional[str] = None,
    error: Optional[str] = None,
    settings: Settings = Depends(get_settings),
    drive: GoogleDriveService = Depends(_get_drive),
) -> RedirectResponse:
    if settings.app_env == "production" and (
        not settings.frontend_url or "localhost" in settings.frontend_url
    ):
        base_redirect = ""
    else:
        base_redirect = settings.frontend_url.rstrip("/")

    if error:
        qs = urlencode({"drive_error": error})
        return RedirectResponse(url=f"{base_redirect}/?{qs}")
    if not code:
        qs = urlencode({"drive_error": "missing_code"})
        return RedirectResponse(url=f"{base_redirect}/?{qs}")

    try:
        drive.exchange_code_for_token(code=code, state=state)
        return RedirectResponse(url=f"{base_redirect}/?drive=connected")
    except Exception as exc:
        qs = urlencode({"drive_error": str(exc)[:200]})
        return RedirectResponse(url=f"{base_redirect}/?{qs}")


@router.post("/drive/disconnect", response_model=GenericMessageResponse)
def drive_disconnect(drive: GoogleDriveService = Depends(_get_drive)) -> GenericMessageResponse:
    drive.disconnect()
    return GenericMessageResponse(ok=True, message="Sesión de Google Drive desconectada.")


@router.put("/drive/root-folder", response_model=GenericMessageResponse)
def update_root_folder(
    payload: DriveRootFolderUpdateRequest,
    drive: GoogleDriveService = Depends(_get_drive),
) -> GenericMessageResponse:
    try:
        updated = drive.set_root_folder_name(payload.root_folder_name)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return GenericMessageResponse(
        ok=True,
        message=f"Carpeta raíz configurada en '{updated}/'.",
        details={"root_folder_name": updated},
    )


@router.get("/drive/folders", response_model=DriveBrowseResponse)
def browse_drive_folder(
    parent_id: str = Query(default="root"),
    drive: GoogleDriveService = Depends(_get_drive),
) -> DriveBrowseResponse:
    try:
        items = drive.browse_folder(parent_id=parent_id)
        return DriveBrowseResponse(parent_id=parent_id, items=items)
    except (DriveNotConfiguredError, DriveNotConnectedError) as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except DriveSyncError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@router.post("/drive/import", response_model=UploadVideoResponse)
def import_from_drive(
    payload: DriveImportRequest,
    settings: Settings = Depends(get_settings),
    drive: GoogleDriveService = Depends(_get_drive),
    cache: LocalCacheService = Depends(_get_cache),
) -> UploadVideoResponse:
    """Download a video selected from Google Drive into temporary storage for analysis & trimming."""
    video_id = f"drv_{uuid.uuid4().hex[:12]}"
    ext = Path(payload.file_name or "video.mp4").suffix.lower()
    if ext not in {".mp4", ".mov", ".m4v"}:
        ext = ".mp4"
    dest_path = settings.temp_video_path / f"{video_id}{ext}"

    try:
        original_name = drive.download_video(payload.file_id, dest_path)
    except (DriveNotConfiguredError, DriveNotConnectedError) as exc:
        dest_path.unlink(missing_ok=True)
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except DriveSyncError as exc:
        dest_path.unlink(missing_ok=True)
        raise HTTPException(status_code=502, detail=str(exc)) from exc

    try:
        info = probe_video(dest_path, settings)
    except VideoProcessingError as exc:
        dest_path.unlink(missing_ok=True)
        raise HTTPException(status_code=422, detail=str(exc)) from exc

    thumb_path = settings.temp_video_path / f"{video_id}_thumb.jpg"
    generated_thumb = generate_thumbnail(dest_path, thumb_path, settings)

    cache.register_temp_video(
        video_id=video_id,
        file_path=dest_path,
        original_filename=original_name,
        thumbnail_path=generated_thumb,
        extra={"drive_source_file_id": payload.file_id},
    )
    return UploadVideoResponse(
        video_id=video_id,
        original_filename=original_name,
        stream_url=f"/api/videos/{video_id}/stream",
        thumbnail_url=f"/api/videos/{video_id}/thumbnail" if generated_thumb else None,
        video_info=info,
    )


@router.post("/drive/save-project", response_model=SaveProjectResponse)
def save_project_to_drive(
    payload: SaveProjectRequest,
    drive: GoogleDriveService = Depends(_get_drive),
    cache: LocalCacheService = Depends(_get_cache),
) -> SaveProjectResponse:
    """
    Save trimmed video + metadatos.json + metadatos.txt into Google Drive
    (RootFolder/YYYY-MM-DD_Nombre-del-Video/).
    - On confirmed upload: deletes temporary server files.
    - On Drive error / disconnect / unconfigured OAuth: preserves video + metadata in pending cache
      and exposes 'Reintentar sincronización'.
    """
    trimmed_record = cache.get_temp_video(payload.trimmed_video_id)
    if not trimmed_record:
        raise HTTPException(
            status_code=404,
            detail="El video recortado ya no existe en el servidor temporal. Vuelve a recortar el video.",
        )

    trimmed_path = Path(trimmed_record["file_path"])
    thumb_path = Path(trimmed_record["thumbnail_path"]) if trimmed_record.get("thumbnail_path") else None
    source_video_id = payload.source_video_id or trimmed_record.get("source_video_id")

    now = datetime.now(timezone.utc)
    now_iso = now.isoformat()
    folder_name = build_project_folder_name(payload.title, created_at=now)
    root_folder = payload.root_folder_name or drive.get_root_folder_name()

    published_at = payload.fecha_publicacion
    if payload.status == ProjectStatus.PUBLISHED and not published_at:
        published_at = now_iso

    raw_plat = payload.plataformas or {}
    metadata_dict = {
        "title": payload.title,
        "description": payload.description,
        "pinned_message": payload.pinned_message,
        "status": payload.status.value,
        "fecha_planeada": payload.fecha_planeada or None,
        "fecha_publicacion": published_at,
        "notas_internas": payload.notas_internas if payload.notas_internas else None,
        "canal": payload.canal.strip() if payload.canal else None,
        "plataformas": {
            "tiktok": bool(raw_plat.get("tiktok", False)),
            "shorts": bool(raw_plat.get("shorts", False)),
            "reels": bool(raw_plat.get("reels", False)),
        },
        "created_at": now_iso,
        "updated_at": now_iso,
        "cut_timestamp": payload.cut_timestamp,
        "original_duration": payload.original_duration,
        "trimmed_duration": payload.trimmed_duration,
        "original_filename": payload.original_filename,
        "encoding_mode": payload.encoding_mode,
        "resolution": payload.resolution,
        "fps": payload.fps,
    }

    try:
        project = drive.upload_project(
            video_path=trimmed_path,
            metadata=metadata_dict,
            folder_name=folder_name,
            root_folder_name=root_folder,
        )
        cleaned = cache.cleanup_temp_videos([payload.trimmed_video_id, source_video_id or ""])
        return SaveProjectResponse(
            synced=True,
            project=project,
            temp_cleaned=cleaned,
            message=f"Proyecto guardado en Google Drive ({root_folder}/{folder_name}/) y temporales limpiados.",
        )
    except (DriveNotConfiguredError, DriveNotConnectedError, DriveSyncError, Exception) as exc:
        err_msg = str(exc)
        pending_item = cache.save_pending_sync(
            trimmed_video_path=trimmed_path,
            thumbnail_path=thumb_path,
            folder_name=folder_name,
            metadata_dict=metadata_dict,
            root_folder_name=root_folder,
            sync_error=err_msg,
            source_video_id=source_video_id,
            trimmed_video_id=payload.trimmed_video_id,
        )
        return SaveProjectResponse(
            synced=False,
            project=pending_item,
            pending_job_id=pending_item.pending_job_id,
            temp_cleaned=False,
            error=err_msg,
            message=(
                "No se pudo sincronizar con Google Drive. El video recortado y sus metadatos se conservaron "
                "en caché temporal para reintentar la sincronización."
            ),
        )


@router.get("/drive/projects", response_model=List[DriveProjectItem])
def list_library_projects(
    status: Optional[ProjectStatus] = Query(default=None),
    drive: GoogleDriveService = Depends(_get_drive),
    cache: LocalCacheService = Depends(_get_cache),
) -> List[DriveProjectItem]:
    """Return unified library combining pending local-cache projects and Google Drive projects."""
    items: List[DriveProjectItem] = []
    items.extend(cache.list_pending_sync())

    if drive.is_connected():
        try:
            items.extend(drive.list_projects())
        except DriveSyncError:
            # Keep pending items accessible even if Drive is temporarily unreachable
            pass

    if status is not None:
        items = [item for item in items if item.status == status]

    items.sort(key=lambda x: x.updated_at or x.created_at or "", reverse=True)
    return items


@router.put("/drive/projects/{project_id}/metadata", response_model=DriveProjectItem)
def update_project_metadata(
    project_id: str,
    payload: ProjectMetadataPayload,
    drive: GoogleDriveService = Depends(_get_drive),
    cache: LocalCacheService = Depends(_get_cache),
) -> DriveProjectItem:
    """Update ONLY metadatos.json and metadatos.txt (or pending cache) without re-uploading the video."""
    if project_id.startswith("pending_"):
        updated = cache.update_pending_metadata(project_id, payload)
        if not updated:
            raise HTTPException(status_code=404, detail="Proyecto pendiente no encontrado en caché.")
        return updated

    try:
        return drive.update_project_metadata(folder_id=project_id, payload=payload)
    except (DriveNotConfiguredError, DriveNotConnectedError) as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except DriveSyncError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@router.delete("/drive/projects/{project_id}", response_model=GenericMessageResponse)
def delete_project(
    project_id: str,
    drive: GoogleDriveService = Depends(_get_drive),
    cache: LocalCacheService = Depends(_get_cache),
) -> GenericMessageResponse:
    """Delete a local cached project or move a Google Drive project folder to Trash."""
    if project_id.startswith("pending_"):
        deleted = cache.delete_pending_sync(project_id)
        if not deleted:
            raise HTTPException(status_code=404, detail="Proyecto local no encontrado.")
        return GenericMessageResponse(ok=True, message="Video eliminado del repositorio local.")

    try:
        drive.trash_project(folder_id=project_id)
        return GenericMessageResponse(ok=True, message="Video enviado a la papelera de Google Drive.")
    except (DriveNotConfiguredError, DriveNotConnectedError) as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except DriveSyncError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@router.get("/drive/projects/{project_id}/video")
def get_project_video(
    project_id: str,
    download: bool = Query(default=False),
    drive: GoogleDriveService = Depends(_get_drive),
    cache: LocalCacheService = Depends(_get_cache),
):
    """
    Stream or directly download `video_editado.mp4` for either a pending-cache project
    or a Google Drive project, ready for one-tap saving on mobile.
    """
    if project_id.startswith("pending_"):
        manifest = cache.get_pending_manifest(project_id)
        if not manifest or not manifest.get("video_path"):
            raise HTTPException(status_code=404, detail="Video en caché no encontrado.")
        video = Path(manifest["video_path"])
        if not video.exists():
            raise HTTPException(status_code=404, detail="Archivo de video en caché no disponible.")
        title = manifest.get("metadata", {}).get("title") or manifest.get("folder_name") or "video_editado"
        download_name = f"{sanitize_folder_slug(title)}.mp4"
        if download:
            return FileResponse(
                path=video,
                media_type="video/mp4",
                filename=download_name,
                headers={"Content-Disposition": f'attachment; filename="{download_name}"'},
            )
        return FileResponse(path=video, media_type="video/mp4", headers={"Accept-Ranges": "bytes"})

    try:
        download_name, chunk_iter = drive.stream_project_video(folder_id=project_id)
    except (DriveNotConfiguredError, DriveNotConnectedError) as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except DriveSyncError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc

    headers = {}
    if download:
        headers["Content-Disposition"] = f'attachment; filename="{download_name}"'
    return StreamingResponse(chunk_iter, media_type="video/mp4", headers=headers)


# ---- Pending sync cache endpoints ----


@router.get("/cache/pending", response_model=List[DriveProjectItem])
def list_pending_jobs(cache: LocalCacheService = Depends(_get_cache)) -> List[DriveProjectItem]:
    return cache.list_pending_sync()


@router.post("/cache/pending/{job_id}/retry", response_model=SaveProjectResponse)
def retry_pending_sync(
    job_id: str,
    drive: GoogleDriveService = Depends(_get_drive),
    cache: LocalCacheService = Depends(_get_cache),
) -> SaveProjectResponse:
    """Retry uploading a cached trimmed project to Google Drive and clean temporary files on success."""
    manifest = cache.get_pending_manifest(job_id)
    if not manifest:
        raise HTTPException(status_code=404, detail="Trabajo pendiente no encontrado en caché.")

    video_path = Path(manifest["video_path"])
    if not video_path.exists():
        raise HTTPException(status_code=404, detail="El archivo de video en caché ya no existe.")

    try:
        project = drive.upload_project(
            video_path=video_path,
            metadata=manifest["metadata"],
            folder_name=manifest["folder_name"],
            root_folder_name=manifest.get("root_folder_name"),
        )
        # Confirmed upload -> delete pending cache and any remaining temp source/trimmed files
        cache.delete_pending_sync(job_id)
        cleaned = cache.cleanup_temp_videos(
            [manifest.get("trimmed_video_id") or "", manifest.get("source_video_id") or ""]
        )
        return SaveProjectResponse(
            synced=True,
            project=project,
            temp_cleaned=cleaned or True,
            message=f"Sincronización completada en Google Drive ({manifest['folder_name']}/) y caché temporal liberada.",
        )
    except (DriveNotConfiguredError, DriveNotConnectedError, DriveSyncError, Exception) as exc:
        err_msg = str(exc)
        cache.update_pending_error(job_id, err_msg)
        pending_items = [p for p in cache.list_pending_sync() if p.pending_job_id == job_id]
        return SaveProjectResponse(
            synced=False,
            project=pending_items[0],
            pending_job_id=job_id,
            temp_cleaned=False,
            error=err_msg,
            message="El reintento de sincronización falló. Los archivos siguen protegidos en caché temporal.",
        )


@router.delete("/cache/pending/{job_id}", response_model=GenericMessageResponse)
def delete_pending_job(job_id: str, cache: LocalCacheService = Depends(_get_cache)) -> GenericMessageResponse:
    deleted = cache.delete_pending_sync(job_id)
    if not deleted:
        raise HTTPException(status_code=404, detail="Trabajo pendiente no encontrado.")
    return GenericMessageResponse(ok=True, message="Borrador temporal eliminado.")


@router.get("/cache/pending/{job_id}/thumbnail")
def get_pending_thumbnail(job_id: str, cache: LocalCacheService = Depends(_get_cache)) -> FileResponse:
    manifest = cache.get_pending_manifest(job_id)
    if not manifest or not manifest.get("thumbnail_path"):
        raise HTTPException(status_code=404, detail="Miniatura no disponible.")
    thumb = Path(manifest["thumbnail_path"])
    if not thumb.exists():
        raise HTTPException(status_code=404, detail="Miniatura no disponible.")
    return FileResponse(path=thumb, media_type="image/jpeg")


@router.get("/cache/pending/{job_id}/video")
def stream_pending_video(job_id: str, cache: LocalCacheService = Depends(_get_cache)) -> FileResponse:
    manifest = cache.get_pending_manifest(job_id)
    if not manifest or not manifest.get("video_path"):
        raise HTTPException(status_code=404, detail="Video en caché no disponible.")
    video = Path(manifest["video_path"])
    if not video.exists():
        raise HTTPException(status_code=404, detail="Video en caché no disponible.")
    return FileResponse(path=video, media_type="video/mp4", headers={"Accept-Ranges": "bytes"})
