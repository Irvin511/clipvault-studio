from __future__ import annotations

import uuid
from pathlib import Path
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse

from app.config import Settings, get_settings
from app.models import (
    AnalyzeOutroRequest,
    AnalyzeOutroResponse,
    TrimVideoRequest,
    TrimVideoResponse,
    UploadVideoResponse,
)
from app.services.local_cache import LocalCacheService
from app.services.video_processor import (
    VideoProcessingError,
    analyze_outro,
    generate_thumbnail,
    probe_video,
    trim_video,
)

router = APIRouter(prefix="/api", tags=["video"])

ALLOWED_EXTENSIONS = {".mp4", ".mov", ".m4v"}


def _get_cache(settings: Settings = Depends(get_settings)) -> LocalCacheService:
    return LocalCacheService(settings)


async def _save_upload_file(
    upload: UploadFile,
    settings: Settings,
    cache: LocalCacheService,
) -> tuple[str, Path, str, Optional[Path]]:
    original_name = Path(upload.filename or "video.mp4").name
    ext = Path(original_name).suffix.lower()
    if ext not in ALLOWED_EXTENSIONS:
        raise HTTPException(
            status_code=400,
            detail=f"Formato no soportado ({ext or 'sin extensión'}). Usa archivos .mp4 o .mov.",
        )

    video_id = f"vid_{uuid.uuid4().hex[:12]}"
    dest_path = settings.temp_video_path / f"{video_id}{ext}"
    max_bytes = settings.max_upload_mb * 1024 * 1024
    written = 0

    try:
        with dest_path.open("wb") as out:
            while True:
                chunk = await upload.read(1024 * 1024)
                if not chunk:
                    break
                written += len(chunk)
                if written > max_bytes:
                    raise HTTPException(
                        status_code=413,
                        detail=f"El archivo supera el límite permitido de {settings.max_upload_mb} MB.",
                    )
                out.write(chunk)
    except HTTPException:
        dest_path.unlink(missing_ok=True)
        raise
    except Exception as exc:
        dest_path.unlink(missing_ok=True)
        raise HTTPException(status_code=500, detail=f"Error al guardar el video subido: {exc}") from exc

    thumb_path = settings.temp_video_path / f"{video_id}_thumb.jpg"
    try:
        generated_thumb = generate_thumbnail(dest_path, thumb_path, settings)
    except Exception:
        generated_thumb = None

    cache.register_temp_video(
        video_id=video_id,
        file_path=dest_path,
        original_filename=original_name,
        thumbnail_path=generated_thumb,
    )
    return video_id, dest_path, original_name, generated_thumb


@router.post("/videos/upload", response_model=UploadVideoResponse)
async def upload_video(
    file: UploadFile,
    settings: Settings = Depends(get_settings),
    cache: LocalCacheService = Depends(_get_cache),
) -> UploadVideoResponse:
    """Upload a local .mp4/.mov video for outro analysis and trimming."""
    video_id, dest_path, original_name, thumb_path = await _save_upload_file(file, settings, cache)
    try:
        info = probe_video(dest_path, settings)
    except VideoProcessingError as exc:
        cache.cleanup_temp_videos([video_id])
        raise HTTPException(status_code=422, detail=str(exc)) from exc

    return UploadVideoResponse(
        video_id=video_id,
        original_filename=original_name,
        stream_url=f"/api/videos/{video_id}/stream",
        thumbnail_url=f"/api/videos/{video_id}/thumbnail" if thumb_path else None,
        video_info=info,
    )


@router.post("/analyze-outro", response_model=AnalyzeOutroResponse)
async def analyze_video_outro(
    request: Request,
    settings: Settings = Depends(get_settings),
    cache: LocalCacheService = Depends(_get_cache),
) -> AnalyzeOutroResponse:
    """
    Analyze the last 10 seconds of a video to detect Gemini Notebook's solid-white outro.
    Accepts either JSON `{"video_id": "..."}` or a direct multipart file upload (`file`).
    """
    content_type = request.headers.get("content-type", "")
    if "multipart/form-data" in content_type:
        form = await request.form()
        upload = form.get("file")
        if upload is None or not hasattr(upload, "read"):
            raise HTTPException(status_code=400, detail="Debes adjuntar un archivo en el campo 'file'.")
        video_id, video_path, _, _ = await _save_upload_file(upload, settings, cache)  # type: ignore[arg-type]
    else:
        try:
            body = await request.json()
            req_model = AnalyzeOutroRequest(**body)
        except Exception as exc:
            raise HTTPException(status_code=400, detail=f"Cuerpo de solicitud inválido: {exc}") from exc

        record = cache.get_temp_video(req_model.video_id)
        if not record:
            raise HTTPException(
                status_code=404,
                detail="Video temporal no encontrado o ya fue limpiado. Vuelve a importarlo.",
            )
        video_id = req_model.video_id
        video_path = Path(record["file_path"])

    try:
        return analyze_outro(video_path=video_path, video_id=video_id, settings=settings)
    except VideoProcessingError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@router.post("/trim-video", response_model=TrimVideoResponse)
def trim_video_endpoint(
    payload: TrimVideoRequest,
    settings: Settings = Depends(get_settings),
    cache: LocalCacheService = Depends(_get_cache),
) -> TrimVideoResponse:
    """Trim the video at the chosen timestamp while preserving resolution, FPS, and audio."""
    record = cache.get_temp_video(payload.video_id)
    if not record:
        raise HTTPException(
            status_code=404,
            detail="Video fuente no encontrado en el espacio temporal. Vuelve a cargarlo.",
        )

    source_path = Path(record["file_path"])
    trimmed_id = f"trim_{uuid.uuid4().hex[:12]}"
    trimmed_path = settings.temp_video_path / f"{trimmed_id}.mp4"

    try:
        original_info, trimmed_info, encoding_mode, quality_report = trim_video(
            input_path=source_path,
            output_path=trimmed_path,
            cut_time=payload.cut_time,
            mode=payload.mode,
            settings=settings,
        )
    except VideoProcessingError as exc:
        trimmed_path.unlink(missing_ok=True)
        raise HTTPException(status_code=422, detail=str(exc)) from exc

    thumb_path = settings.temp_video_path / f"{trimmed_id}_thumb.jpg"
    try:
        generated_thumb = generate_thumbnail(trimmed_path, thumb_path, settings)
    except Exception:
        generated_thumb = None

    cache.register_temp_video(
        video_id=trimmed_id,
        file_path=trimmed_path,
        original_filename=record.get("original_filename", "video.mp4"),
        thumbnail_path=generated_thumb,
        extra={
            "source_video_id": payload.video_id,
            "cut_time": payload.cut_time,
            "encoding_mode": encoding_mode,
        },
    )

    removed_duration = round(max(0.0, original_info.duration - trimmed_info.duration), 3)

    return TrimVideoResponse(
        source_video_id=payload.video_id,
        trimmed_video_id=trimmed_id,
        original_filename=record.get("original_filename", "video.mp4"),
        stream_url=f"/api/videos/{trimmed_id}/stream",
        thumbnail_url=f"/api/videos/{trimmed_id}/thumbnail" if generated_thumb else None,
        cut_time=payload.cut_time,
        removed_duration=removed_duration,
        encoding_mode=encoding_mode,
        original_info=original_info,
        trimmed_info=trimmed_info,
        quality_report=quality_report,
    )


@router.get("/videos/{video_id}/stream")
def stream_temp_video(
    video_id: str,
    cache: LocalCacheService = Depends(_get_cache),
) -> FileResponse:
    """Stream temporary original or trimmed video with native HTTP Range support."""
    record = cache.get_temp_video(video_id)
    if not record:
        raise HTTPException(status_code=404, detail="Video no encontrado.")

    path = Path(record["file_path"])
    media_type = "video/quicktime" if path.suffix.lower() == ".mov" else "video/mp4"
    return FileResponse(path=path, media_type=media_type, headers={"Accept-Ranges": "bytes"})


@router.get("/videos/{video_id}/thumbnail")
def get_temp_thumbnail(
    video_id: str,
    cache: LocalCacheService = Depends(_get_cache),
) -> FileResponse:
    record = cache.get_temp_video(video_id)
    if not record or not record.get("thumbnail_path"):
        raise HTTPException(status_code=404, detail="Miniatura no disponible.")
    thumb = Path(record["thumbnail_path"])
    if not thumb.exists():
        raise HTTPException(status_code=404, detail="Miniatura no disponible.")
    return FileResponse(path=thumb, media_type="image/jpeg")
