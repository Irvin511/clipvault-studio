from __future__ import annotations

from pathlib import Path

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from app.config import PROJECT_ROOT, get_settings
from app.routers import drive, video
from app.services.video_processor import check_ffmpeg_tools


def create_app() -> FastAPI:
    settings = get_settings()
    app = FastAPI(
        title="ClipVault Studio API",
        version="1.0.0",
        description=(
            "Backend de procesamiento automatizado de video (OpenCV + FFmpeg) e integración "
            "Google Drive API v3 para videos verticales de Gemini Notebook."
        ),
    )

    allowed_origins = [
        settings.frontend_url,
        "http://localhost:5173",
        "http://127.0.0.1:5173",
        "http://localhost:4173",
        "http://127.0.0.1:4173",
    ]
    app.add_middleware(
        CORSMiddleware,
        allow_origins=list(dict.fromkeys(allowed_origins)),
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    app.include_router(video.router)
    app.include_router(drive.router)

    @app.get("/api/health")
    def health_check() -> dict:
        ffmpeg_ok, ffprobe_ok, ffmpeg_ver = check_ffmpeg_tools(settings)
        return {
            "status": "ok",
            "ffmpeg_available": ffmpeg_ok,
            "ffprobe_available": ffprobe_ok,
            "ffmpeg_version": ffmpeg_ver,
            "google_oauth_configured": settings.google_oauth_configured,
        }

    # Serve compiled React PWA bundle from the same origin when built (single-container production deploy)
    frontend_dist = PROJECT_ROOT / "frontend" / "dist"
    if frontend_dist.exists() and (frontend_dist / "index.html").exists():
        assets_dir = frontend_dist / "assets"
        if assets_dir.exists():
            app.mount("/assets", StaticFiles(directory=str(assets_dir)), name="assets")

        icons_dir = frontend_dist / "icons"
        if icons_dir.exists():
            app.mount("/icons", StaticFiles(directory=str(icons_dir)), name="icons")

        @app.get("/{full_path:path}", include_in_schema=False)
        def serve_pwa(full_path: str):
            if full_path.startswith("api/"):
                raise HTTPException(status_code=404, detail="Endpoint no encontrado.")
            candidate = (frontend_dist / full_path).resolve()
            if (
                full_path
                and candidate.is_file()
                and frontend_dist.resolve() in candidate.parents
            ):
                return FileResponse(candidate)
            return FileResponse(frontend_dist / "index.html")

    return app


app = create_app()
