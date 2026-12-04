from __future__ import annotations

from enum import Enum
from typing import Any, Dict, List, Optional

from pydantic import BaseModel, Field


class ProjectStatus(str, Enum):
    DRAFT = "Borrador"
    READY = "Listo para publicar"
    PUBLISHED = "Publicado"


class TrimMode(str, Enum):
    AUTO = "auto"
    COPY = "copy"
    HIGH_FIDELITY = "high_fidelity"


class VideoTechnicalInfo(BaseModel):
    duration: float = Field(..., description="Duration in seconds")
    width: int
    height: int
    fps: float
    fps_fraction: str
    aspect_ratio: str
    bitrate_kbps: Optional[float] = None
    video_codec: Optional[str] = None
    audio_codec: Optional[str] = None
    has_audio: bool = False
    file_size_bytes: int


class UploadVideoResponse(BaseModel):
    video_id: str
    original_filename: str
    stream_url: str
    thumbnail_url: Optional[str] = None
    video_info: VideoTechnicalInfo


class OutroDetectionMetrics(BaseModel):
    pre_white_ratio: float
    outro_white_ratio: float
    pre_entropy: float
    outro_entropy: float
    persistence_ratio: float
    frames_analyzed: int


class AnalyzeOutroRequest(BaseModel):
    video_id: str


class AnalyzeOutroResponse(BaseModel):
    video_id: str
    detected: bool
    suggested_cut_time: float
    confidence: float = Field(..., ge=0.0, le=1.0)
    outro_duration: float
    preview_start_time: float
    scan_window_start: float
    scan_window_end: float
    coarse_fps: float
    metrics: OutroDetectionMetrics
    message: str
    video_info: VideoTechnicalInfo


class TrimVideoRequest(BaseModel):
    video_id: str
    cut_time: float = Field(..., gt=0.0, description="Cut timestamp in seconds from start")
    mode: TrimMode = Field(default=TrimMode.AUTO)


class QualityPreservationReport(BaseModel):
    same_resolution: bool
    same_fps: bool
    audio_copied: bool
    target_cut_delta_seconds: float


class TrimVideoResponse(BaseModel):
    source_video_id: str
    trimmed_video_id: str
    original_filename: str
    stream_url: str
    thumbnail_url: Optional[str] = None
    cut_time: float
    removed_duration: float
    encoding_mode: str
    original_info: VideoTechnicalInfo
    trimmed_info: VideoTechnicalInfo
    quality_report: QualityPreservationReport


class ProjectMetadataPayload(BaseModel):
    title: str = Field(..., min_length=1, max_length=200)
    description: str = Field(default="")
    pinned_message: str = Field(default="")
    status: ProjectStatus = Field(default=ProjectStatus.DRAFT)
    fecha_planeada: Optional[str] = Field(
        default=None,
        description="Planned publication date (YYYY-MM-DD) or null",
    )
    fecha_publicacion: Optional[str] = Field(
        default=None,
        description="Actual publication ISO timestamp or null",
    )
    notas_internas: Optional[str] = Field(
        default=None,
        description="Optional internal creator notes",
    )
    plataformas: Optional[Dict[str, bool]] = Field(
        default=None,
        description="Published platform checklist (tiktok, shorts, reels)",
    )
    canal: Optional[str] = Field(
        default=None,
        description="Channel/brand label (e.g. Psicología, Ciencia Perruna, Snack Paw)",
    )


class SaveProjectRequest(ProjectMetadataPayload):
    trimmed_video_id: str
    source_video_id: Optional[str] = None
    original_filename: str = Field(default="video.mp4")
    cut_timestamp: float
    original_duration: float
    trimmed_duration: float
    encoding_mode: str = Field(default="high_fidelity_reencode")
    resolution: str = Field(default="")
    fps: float = Field(default=0.0)
    root_folder_name: Optional[str] = None


class DriveProjectItem(BaseModel):
    id: str
    folder_id: Optional[str] = None
    folder_name: str
    title: str
    description: str
    pinned_message: str
    status: ProjectStatus
    created_at: str
    updated_at: str
    fecha_planeada: Optional[str] = None
    fecha_publicacion: Optional[str] = None
    notas_internas: Optional[str] = None
    canal: Optional[str] = None
    plataformas: Dict[str, bool] = Field(
        default_factory=lambda: {"tiktok": False, "shorts": False, "reels": False}
    )
    cut_timestamp: Optional[float] = None
    original_duration: Optional[float] = None
    trimmed_duration: Optional[float] = None
    original_filename: Optional[str] = None
    encoding_mode: Optional[str] = None
    resolution: Optional[str] = None
    fps: Optional[float] = None
    video_file_id: Optional[str] = None
    video_web_view_link: Optional[str] = None
    folder_web_view_link: Optional[str] = None
    thumbnail_url: Optional[str] = None
    video_stream_url: Optional[str] = None
    video_download_url: Optional[str] = None
    source: str = Field(default="drive", description="'drive' or 'pending_cache'")
    sync_error: Optional[str] = None
    pending_job_id: Optional[str] = None


class SaveProjectResponse(BaseModel):
    synced: bool
    project: DriveProjectItem
    pending_job_id: Optional[str] = None
    temp_cleaned: bool = False
    error: Optional[str] = None
    message: str


class DriveStatusResponse(BaseModel):
    configured: bool
    connected: bool
    user_email: Optional[str] = None
    root_folder_name: str
    scopes: List[str]
    redirect_uri: str
    setup_instructions: Optional[List[str]] = None
    ffmpeg_available: bool
    ffprobe_available: bool
    ffmpeg_version: Optional[str] = None


class DriveItem(BaseModel):
    id: str
    name: str
    mime_type: str
    is_folder: bool
    size_bytes: Optional[int] = None
    modified_time: Optional[str] = None
    thumbnail_link: Optional[str] = None


class DriveBrowseResponse(BaseModel):
    parent_id: str
    items: List[DriveItem]


class DriveImportRequest(BaseModel):
    file_id: str
    file_name: Optional[str] = None


class DriveRootFolderUpdateRequest(BaseModel):
    root_folder_name: str = Field(..., min_length=1, max_length=120)


class GenericMessageResponse(BaseModel):
    ok: bool
    message: str
    details: Optional[Dict[str, Any]] = None
