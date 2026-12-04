from __future__ import annotations

import io
import json
import re
import secrets
import unicodedata
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from google.auth.transport.requests import Request
from google.oauth2.credentials import Credentials
from google_auth_oauthlib.flow import Flow
from googleapiclient.discovery import build
from googleapiclient.errors import HttpError
from googleapiclient.http import MediaFileUpload, MediaIoBaseDownload, MediaIoBaseUpload

from app.config import Settings
from app.models import (
    DriveItem,
    DriveProjectItem,
    ProjectMetadataPayload,
    ProjectStatus,
)


FOLDER_MIME = "application/vnd.google-apps.folder"
VIDEO_MIME_PREFIXES = ("video/mp4", "video/quicktime", "video/")
SUPPORTED_VIDEO_EXTS = (".mp4", ".mov", ".m4v")


class DriveNotConfiguredError(RuntimeError):
    """Raised when Google OAuth Client ID/Secret are missing from environment."""


class DriveNotConnectedError(RuntimeError):
    """Raised when Google Drive OAuth has not been completed yet."""


class DriveSyncError(RuntimeError):
    """Raised when a Google Drive API call fails."""


def sanitize_folder_slug(title: str) -> str:
    """Create a clean, Drive-safe folder slug from the video title."""
    normalized = unicodedata.normalize("NFKD", title or "Video")
    ascii_only = normalized.encode("ascii", "ignore").decode("ascii")
    cleaned = re.sub(r"[^A-Za-z0-9\s_-]+", "", ascii_only).strip()
    slug = re.sub(r"[\s_]+", "-", cleaned).strip("-")
    if not slug:
        slug = "Video"
    return slug[:64]


def build_project_folder_name(title: str, created_at: Optional[datetime] = None) -> str:
    """Format subfolder name as YYYY-MM-DD_Nombre-del-Video."""
    dt = created_at or datetime.now(timezone.utc)
    date_prefix = dt.strftime("%Y-%m-%d")
    slug = sanitize_folder_slug(title)
    return f"{date_prefix}_{slug}"


def format_metadata_txt(metadata: Dict[str, Any]) -> str:
    """Render human-readable metadatos.txt ready to open from any device."""
    title = metadata.get("title", "")
    status = metadata.get("status", ProjectStatus.DRAFT.value)
    created_at = metadata.get("created_at", "")
    updated_at = metadata.get("updated_at", "")
    fecha_planeada = metadata.get("fecha_planeada")
    fecha_publicacion = metadata.get("fecha_publicacion")
    notas_internas = metadata.get("notas_internas") or ""
    canal = metadata.get("canal") or "Sin asignar"
    description = metadata.get("description", "")
    pinned_message = metadata.get("pinned_message", "")
    original_filename = metadata.get("original_filename", "")
    cut_ts = metadata.get("cut_timestamp")
    orig_dur = metadata.get("original_duration")
    trim_dur = metadata.get("trimmed_duration")
    resolution = metadata.get("resolution", "")
    fps = metadata.get("fps")
    encoding_mode = metadata.get("encoding_mode", "")

    lines = [
        "==================================================",
        "CLIPVAULT STUDIO — METADATOS DE PUBLICACIÓN",
        "==================================================",
        f"Canal: {canal}",
        f"Estado: {status}",
        f"Fecha de creación: {created_at}",
        f"Última actualización: {updated_at}",
        f"Fecha planeada de publicación: {fecha_planeada or 'Sin asignar'}",
        f"Fecha de publicación: {fecha_publicacion or 'Pendiente'}",
        "",
        "--- TÍTULO ---",
        title,
        "",
        "--- DESCRIPCIÓN ---",
        description,
        "",
        "--- MENSAJE FIJADO ---",
        pinned_message,
        "",
    ]
    if notas_internas.strip():
        lines.extend(
            [
                "--- NOTAS INTERNAS ---",
                notas_internas,
                "",
            ]
        )
    lines.extend(
        [
            "--- DETALLES TÉCNICOS ---",
            f"Archivo original: {original_filename}",
            f"Timestamp de corte aplicado: {f'{cut_ts:.3f} s' if cut_ts is not None else 'N/D'}",
            f"Duración original: {f'{orig_dur:.2f} s' if orig_dur is not None else 'N/D'}",
            f"Duración recortada: {f'{trim_dur:.2f} s' if trim_dur is not None else 'N/D'}",
            f"Resolución / FPS: {resolution or 'N/D'} @ {f'{fps} fps' if fps else 'N/D'}",
            f"Modo de recorte: {encoding_mode or 'N/D'}",
            "",
        ]
    )
    return "\n".join(lines)


class GoogleDriveService:
    """Real Google Drive API v3 integration with OAuth 2.0 and honest unconfigured handling."""

    def __init__(self, settings: Settings) -> None:
        self.settings = settings
        self._oauth_states: Dict[str, str] = {}
        self._config_file = settings.data_path / "drive_preferences.json"

    # ---- Preferences (root folder name) ----

    def get_root_folder_name(self) -> str:
        if self._config_file.exists():
            try:
                data = json.loads(self._config_file.read_text(encoding="utf-8"))
                name = str(data.get("root_folder_name") or "").strip()
                if name:
                    return name
            except Exception:
                pass
        return self.settings.google_drive_root_folder

    def set_root_folder_name(self, folder_name: str) -> str:
        clean = folder_name.strip().replace("/", "-")
        if not clean:
            raise ValueError("El nombre de la carpeta raíz no puede estar vacío.")
        self._config_file.write_text(
            json.dumps({"root_folder_name": clean}, ensure_ascii=False, indent=2),
            encoding="utf-8",
        )
        return clean

    # ---- OAuth 2.0 Credentials ----

    def is_configured(self) -> bool:
        return self.settings.google_oauth_configured

    def get_setup_instructions(self) -> List[str]:
        return [
            "1. Abre Google Cloud Console (https://console.cloud.google.com/) y selecciona o crea un proyecto.",
            "2. Habilita 'Google Drive API' en APIs y servicios -> Biblioteca.",
            "3. Configura la Pantalla de consentimiento OAuth (Externo) y añade tu correo como usuario de prueba.",
            "4. Crea un 'ID de cliente de OAuth' tipo 'Aplicación web'.",
            f"5. Agrega '{self.settings.google_redirect_uri}' en URI de redireccionamiento autorizados.",
            "6. Copia .env.example a .env y completa GOOGLE_CLIENT_ID y GOOGLE_CLIENT_SECRET.",
            "7. Reinicia el servidor backend FastAPI y pulsa 'Conectar Google Drive'.",
        ]

    def _client_config(self) -> Dict[str, Any]:
        if not self.is_configured():
            raise DriveNotConfiguredError(
                "Credenciales de Google Drive OAuth 2.0 no configuradas en .env "
                "(GOOGLE_CLIENT_ID y GOOGLE_CLIENT_SECRET)."
            )
        return {
            "web": {
                "client_id": self.settings.google_client_id,
                "client_secret": self.settings.google_client_secret,
                "auth_uri": "https://accounts.google.com/o/oauth2/auth",
                "token_uri": "https://oauth2.googleapis.com/token",
                "redirect_uris": [self.settings.google_redirect_uri],
            }
        }

    def get_authorization_url(self) -> Tuple[str, str]:
        flow = Flow.from_client_config(
            self._client_config(),
            scopes=self.settings.drive_scopes_list,
            redirect_uri=self.settings.google_redirect_uri,
        )
        state = secrets.token_urlsafe(24)
        auth_url, _ = flow.authorization_url(
            access_type="offline",
            include_granted_scopes="true",
            prompt="consent",
            state=state,
        )
        self._oauth_states[state] = datetime.now(timezone.utc).isoformat()
        return auth_url, state

    def exchange_code_for_token(self, code: str, state: Optional[str] = None) -> Dict[str, Any]:
        if state and state in self._oauth_states:
            self._oauth_states.pop(state, None)

        flow = Flow.from_client_config(
            self._client_config(),
            scopes=self.settings.drive_scopes_list,
            redirect_uri=self.settings.google_redirect_uri,
        )
        flow.fetch_token(code=code)
        creds = flow.credentials
        self._save_credentials(creds)
        return {"connected": True, "user_email": self.get_connected_user_email()}

    def _save_credentials(self, creds: Credentials) -> None:
        token_path = self.settings.google_token_path
        token_path.write_text(creds.to_json(), encoding="utf-8")
        try:
            token_path.chmod(0o600)
        except OSError:
            pass

    def load_credentials(self) -> Optional[Credentials]:
        if not self.is_configured():
            return None
        token_path = self.settings.google_token_path
        if not token_path.exists():
            return None

        try:
            creds = Credentials.from_authorized_user_file(str(token_path), self.settings.drive_scopes_list)
        except Exception:
            return None

        if creds and creds.expired and creds.refresh_token:
            try:
                creds.refresh(Request())
                self._save_credentials(creds)
            except Exception:
                return None

        if not creds or not creds.valid:
            return None
        return creds

    def is_connected(self) -> bool:
        return self.load_credentials() is not None

    def disconnect(self) -> None:
        token_path = self.settings.google_token_path
        if token_path.exists():
            token_path.unlink(missing_ok=True)

    def _build_client(self):
        if not self.is_configured():
            raise DriveNotConfiguredError(
                "Google Drive OAuth 2.0 no está configurado. Define GOOGLE_CLIENT_ID y GOOGLE_CLIENT_SECRET en .env."
            )
        creds = self.load_credentials()
        if not creds:
            raise DriveNotConnectedError("Google Drive no está conectado. Inicia sesión con Google primero.")
        return build("drive", "v3", credentials=creds, cache_discovery=False)

    def get_connected_user_email(self) -> Optional[str]:
        if not self.is_connected():
            return None
        try:
            service = self._build_client()
            about = service.about().get(fields="user(emailAddress)").execute()
            return about.get("user", {}).get("emailAddress")
        except Exception:
            return None

    # ---- Folder & Video Browsing ----

    def browse_folder(self, parent_id: str = "root") -> List[DriveItem]:
        """List subfolders and video files inside a Drive folder."""
        service = self._build_client()
        safe_parent = parent_id.replace("'", "")
        query = (
            f"'{safe_parent}' in parents and trashed = false and "
            f"(mimeType = '{FOLDER_MIME}' or mimeType contains 'video/')"
        )
        try:
            resp = (
                service.files()
                .list(
                    q=query,
                    pageSize=100,
                    orderBy="folder,modifiedTime desc",
                    fields="files(id,name,mimeType,size,modifiedTime,thumbnailLink)",
                )
                .execute()
            )
        except HttpError as exc:
            raise DriveSyncError(f"Error al explorar Google Drive: {exc}") from exc

        items: List[DriveItem] = []
        for f in resp.get("files", []):
            mime = f.get("mimeType", "")
            is_folder = mime == FOLDER_MIME
            name = f.get("name", "")
            if not is_folder:
                lower = name.lower()
                if not (mime.startswith(VIDEO_MIME_PREFIXES) or lower.endswith(SUPPORTED_VIDEO_EXTS)):
                    continue
            items.append(
                DriveItem(
                    id=f["id"],
                    name=name,
                    mime_type=mime,
                    is_folder=is_folder,
                    size_bytes=int(f["size"]) if f.get("size") else None,
                    modified_time=f.get("modifiedTime"),
                    thumbnail_link=f.get("thumbnailLink"),
                )
            )
        return items

    def download_video(self, file_id: str, dest_path: Path) -> str:
        """Download a video file from Google Drive to dest_path and return its original name."""
        service = self._build_client()
        try:
            meta = service.files().get(fileId=file_id, fields="id,name,mimeType").execute()
            request = service.files().get_media(fileId=file_id)
            dest_path.parent.mkdir(parents=True, exist_ok=True)
            with dest_path.open("wb") as fh:
                downloader = MediaIoBaseDownload(fh, request, chunksize=4 * 1024 * 1024)
                done = False
                while not done:
                    _, done = downloader.next_chunk()
            return meta.get("name") or f"{file_id}.mp4"
        except HttpError as exc:
            raise DriveSyncError(f"Error al descargar el video desde Google Drive: {exc}") from exc

    # ---- Project Persistence (Root Folder -> YYYY-MM-DD_Nombre -> 3 files) ----

    def ensure_root_folder(self, service: Any, root_folder_name: Optional[str] = None) -> str:
        target_name = (root_folder_name or self.get_root_folder_name()).strip()
        escaped = target_name.replace("'", "\\'")
        query = (
            f"name = '{escaped}' and mimeType = '{FOLDER_MIME}' "
            f"and 'root' in parents and trashed = false"
        )
        resp = service.files().list(q=query, pageSize=1, fields="files(id,name)").execute()
        files = resp.get("files") or []
        if files:
            return files[0]["id"]

        folder_meta = {
            "name": target_name,
            "mimeType": FOLDER_MIME,
            "parents": ["root"],
        }
        created = service.files().create(body=folder_meta, fields="id").execute()
        return created["id"]

    def upload_project(
        self,
        video_path: Path,
        metadata: Dict[str, Any],
        folder_name: Optional[str] = None,
        root_folder_name: Optional[str] = None,
    ) -> DriveProjectItem:
        """
        Create YYYY-MM-DD_Nombre-del-Video/ inside the configured Drive root folder
        and upload video_editado.mp4, metadatos.json, and metadatos.txt.
        """
        service = self._build_client()
        try:
            root_id = self.ensure_root_folder(service, root_folder_name)
            project_folder_name = folder_name or build_project_folder_name(metadata.get("title", "Video"))

            subfolder = (
                service.files()
                .create(
                    body={
                        "name": project_folder_name,
                        "mimeType": FOLDER_MIME,
                        "parents": [root_id],
                        "appProperties": {
                            "clipvault_project": "true",
                            "clipvault_status": str(metadata.get("status", ProjectStatus.DRAFT.value)),
                        },
                    },
                    fields="id,name,webViewLink",
                )
                .execute()
            )
            folder_id = subfolder["id"]

            # 1. Upload video_editado.mp4 (resumable upload)
            video_media = MediaFileUpload(str(video_path), mimetype="video/mp4", resumable=True)
            video_file = (
                service.files()
                .create(
                    body={"name": "video_editado.mp4", "parents": [folder_id]},
                    media_body=video_media,
                    fields="id,webViewLink,thumbnailLink",
                )
                .execute()
            )

            # 2. Upload metadatos.json
            json_bytes = json.dumps(metadata, ensure_ascii=False, indent=2).encode("utf-8")
            json_media = MediaIoBaseUpload(io.BytesIO(json_bytes), mimetype="application/json", resumable=False)
            service.files().create(
                body={"name": "metadatos.json", "parents": [folder_id]},
                media_body=json_media,
                fields="id",
            ).execute()

            # 3. Upload metadatos.txt
            txt_bytes = format_metadata_txt(metadata).encode("utf-8")
            txt_media = MediaIoBaseUpload(io.BytesIO(txt_bytes), mimetype="text/plain; charset=utf-8", resumable=False)
            service.files().create(
                body={"name": "metadatos.txt", "parents": [folder_id]},
                media_body=txt_media,
                fields="id",
            ).execute()

            return self._build_project_item(
                folder_id=folder_id,
                folder_name=project_folder_name,
                folder_link=subfolder.get("webViewLink"),
                metadata=metadata,
                video_file_id=video_file.get("id"),
                video_link=video_file.get("webViewLink"),
                thumbnail_url=video_file.get("thumbnailLink"),
            )
        except HttpError as exc:
            raise DriveSyncError(f"Error al subir proyecto a Google Drive: {exc}") from exc

    def _download_json_file(self, service: Any, file_id: str) -> Dict[str, Any]:
        request = service.files().get_media(fileId=file_id)
        buf = io.BytesIO()
        downloader = MediaIoBaseDownload(buf, request)
        done = False
        while not done:
            _, done = downloader.next_chunk()
        return json.loads(buf.getvalue().decode("utf-8"))

    def list_projects(self, root_folder_name: Optional[str] = None) -> List[DriveProjectItem]:
        """List saved ClipVault projects from the configured Drive root folder."""
        if not self.is_connected():
            return []

        service = self._build_client()
        try:
            root_id = self.ensure_root_folder(service, root_folder_name)
            folders_resp = (
                service.files()
                .list(
                    q=f"'{root_id}' in parents and mimeType = '{FOLDER_MIME}' and trashed = false",
                    pageSize=100,
                    orderBy="createdTime desc",
                    fields="files(id,name,createdTime,modifiedTime,webViewLink)",
                )
                .execute()
            )
            projects: List[DriveProjectItem] = []
            for folder in folders_resp.get("files", []):
                fid = folder["id"]
                children_resp = (
                    service.files()
                    .list(
                        q=f"'{fid}' in parents and trashed = false",
                        pageSize=20,
                        fields="files(id,name,mimeType,webViewLink,thumbnailLink)",
                    )
                    .execute()
                )
                children = {c["name"]: c for c in children_resp.get("files", [])}
                meta_file = children.get("metadatos.json")
                video_file = children.get("video_editado.mp4")

                metadata: Dict[str, Any] = {
                    "title": folder["name"],
                    "description": "",
                    "pinned_message": "",
                    "status": ProjectStatus.DRAFT.value,
                    "created_at": folder.get("createdTime", ""),
                    "updated_at": folder.get("modifiedTime", ""),
                }
                if meta_file:
                    try:
                        metadata.update(self._download_json_file(service, meta_file["id"]))
                    except Exception:
                        pass

                projects.append(
                    self._build_project_item(
                        folder_id=fid,
                        folder_name=folder["name"],
                        folder_link=folder.get("webViewLink"),
                        metadata=metadata,
                        video_file_id=video_file["id"] if video_file else None,
                        video_link=video_file.get("webViewLink") if video_file else None,
                        thumbnail_url=video_file.get("thumbnailLink") if video_file else None,
                    )
                )
            return projects
        except HttpError as exc:
            raise DriveSyncError(f"Error al leer biblioteca desde Google Drive: {exc}") from exc

    def update_project_metadata(self, folder_id: str, payload: ProjectMetadataPayload) -> DriveProjectItem:
        """
        Update ONLY metadatos.json and metadatos.txt inside an existing Drive project folder
        without re-uploading video_editado.mp4.
        """
        service = self._build_client()
        try:
            folder = service.files().get(fileId=folder_id, fields="id,name,webViewLink,createdTime").execute()
            children_resp = (
                service.files()
                .list(
                    q=f"'{folder_id}' in parents and trashed = false",
                    pageSize=20,
                    fields="files(id,name,webViewLink,thumbnailLink)",
                )
                .execute()
            )
            children = {c["name"]: c for c in children_resp.get("files", [])}
            meta_file = children.get("metadatos.json")
            txt_file = children.get("metadatos.txt")
            video_file = children.get("video_editado.mp4")

            existing_meta: Dict[str, Any] = {}
            if meta_file:
                try:
                    existing_meta = self._download_json_file(service, meta_file["id"])
                except Exception:
                    existing_meta = {}

            now_iso = datetime.now(timezone.utc).isoformat()
            prev_status = existing_meta.get("status")
            if payload.status == ProjectStatus.PUBLISHED:
                if payload.fecha_publicacion:
                    published_at = payload.fecha_publicacion
                elif existing_meta.get("fecha_publicacion") and prev_status == ProjectStatus.PUBLISHED.value:
                    published_at = existing_meta.get("fecha_publicacion")
                else:
                    published_at = now_iso
            else:
                published_at = payload.fecha_publicacion if payload.fecha_publicacion else None

            raw_plat = payload.plataformas if payload.plataformas is not None else (existing_meta.get("plataformas") or {})
            plataformas = {
                "tiktok": bool(raw_plat.get("tiktok", False)),
                "shorts": bool(raw_plat.get("shorts", False)),
                "reels": bool(raw_plat.get("reels", False)),
            }

            updated_meta = {
                **existing_meta,
                "title": payload.title,
                "description": payload.description,
                "pinned_message": payload.pinned_message,
                "status": payload.status.value,
                "fecha_planeada": payload.fecha_planeada or None,
                "fecha_publicacion": published_at,
                "notas_internas": payload.notas_internas if payload.notas_internas else None,
                "canal": payload.canal.strip() if payload.canal else None,
                "plataformas": plataformas,
                "created_at": existing_meta.get("created_at") or folder.get("createdTime") or now_iso,
                "updated_at": now_iso,
            }

            # Update or create metadatos.json (never touches video_editado.mp4)
            json_bytes = json.dumps(updated_meta, ensure_ascii=False, indent=2).encode("utf-8")
            json_media = MediaIoBaseUpload(io.BytesIO(json_bytes), mimetype="application/json", resumable=False)
            if meta_file:
                service.files().update(fileId=meta_file["id"], media_body=json_media, fields="id").execute()
            else:
                service.files().create(
                    body={"name": "metadatos.json", "parents": [folder_id]},
                    media_body=json_media,
                    fields="id",
                ).execute()

            # Update or create metadatos.txt
            txt_bytes = format_metadata_txt(updated_meta).encode("utf-8")
            txt_media = MediaIoBaseUpload(io.BytesIO(txt_bytes), mimetype="text/plain; charset=utf-8", resumable=False)
            if txt_file:
                service.files().update(fileId=txt_file["id"], media_body=txt_media, fields="id").execute()
            else:
                service.files().create(
                    body={"name": "metadatos.txt", "parents": [folder_id]},
                    media_body=txt_media,
                    fields="id",
                ).execute()

            # Update folder appProperties with new status
            service.files().update(
                fileId=folder_id,
                body={"appProperties": {"clipvault_status": payload.status.value}},
                fields="id",
            ).execute()

            return self._build_project_item(
                folder_id=folder_id,
                folder_name=folder["name"],
                folder_link=folder.get("webViewLink"),
                metadata=updated_meta,
                video_file_id=video_file["id"] if video_file else None,
                video_link=video_file.get("webViewLink") if video_file else None,
                thumbnail_url=video_file.get("thumbnailLink") if video_file else None,
            )
        except HttpError as exc:
            raise DriveSyncError(f"Error al actualizar metadatos en Google Drive: {exc}") from exc

    def trash_project(self, folder_id: str) -> bool:
        """Move an entire project subfolder (video + metadata) to Google Drive Trash."""
        service = self._build_client()
        try:
            service.files().update(
                fileId=folder_id,
                body={"trashed": True},
                fields="id,trashed",
            ).execute()
            return True
        except HttpError as exc:
            raise DriveSyncError(f"Error al eliminar proyecto en Google Drive: {exc}") from exc

    def stream_project_video(self, folder_id: str) -> Tuple[str, Any]:
        """
        Locate video_editado.mp4 inside a Drive project folder and return
        (download_filename, chunk_iterator) backed directly by Google Drive API v3.
        """
        service = self._build_client()
        try:
            folder = service.files().get(fileId=folder_id, fields="id,name").execute()
            children_resp = (
                service.files()
                .list(
                    q=f"'{folder_id}' in parents and name = 'video_editado.mp4' and trashed = false",
                    pageSize=1,
                    fields="files(id,name,size)",
                )
                .execute()
            )
            files = children_resp.get("files") or []
            if not files:
                raise DriveSyncError("No se encontró video_editado.mp4 dentro de la carpeta del proyecto.")
            video_file = files[0]
            safe_name = f"{sanitize_folder_slug(folder.get('name', 'video'))}.mp4"
            request = service.files().get_media(fileId=video_file["id"])

            def _chunk_generator():
                buf = io.BytesIO()
                downloader = MediaIoBaseDownload(buf, request, chunksize=2 * 1024 * 1024)
                done = False
                while not done:
                    _, done = downloader.next_chunk()
                    data = buf.getvalue()
                    if data:
                        yield data
                        buf.seek(0)
                        buf.truncate(0)

            return safe_name, _chunk_generator()
        except HttpError as exc:
            raise DriveSyncError(f"Error al descargar video_editado.mp4 desde Google Drive: {exc}") from exc

    def _build_project_item(
        self,
        folder_id: str,
        folder_name: str,
        folder_link: Optional[str],
        metadata: Dict[str, Any],
        video_file_id: Optional[str],
        video_link: Optional[str],
        thumbnail_url: Optional[str],
    ) -> DriveProjectItem:
        raw_status = metadata.get("status", ProjectStatus.DRAFT.value)
        try:
            status = ProjectStatus(raw_status)
        except ValueError:
            status = ProjectStatus.DRAFT

        raw_plat = metadata.get("plataformas") or {}
        plataformas = {
            "tiktok": bool(raw_plat.get("tiktok", False)),
            "shorts": bool(raw_plat.get("shorts", False)),
            "reels": bool(raw_plat.get("reels", False)),
        }

        return DriveProjectItem(
            id=folder_id,
            folder_id=folder_id,
            folder_name=folder_name,
            title=metadata.get("title") or folder_name,
            description=metadata.get("description") or "",
            pinned_message=metadata.get("pinned_message") or "",
            status=status,
            created_at=metadata.get("created_at") or "",
            updated_at=metadata.get("updated_at") or "",
            fecha_planeada=metadata.get("fecha_planeada"),
            fecha_publicacion=metadata.get("fecha_publicacion"),
            notas_internas=metadata.get("notas_internas"),
            canal=metadata.get("canal"),
            plataformas=plataformas,
            cut_timestamp=metadata.get("cut_timestamp"),
            original_duration=metadata.get("original_duration"),
            trimmed_duration=metadata.get("trimmed_duration"),
            original_filename=metadata.get("original_filename"),
            encoding_mode=metadata.get("encoding_mode"),
            resolution=metadata.get("resolution"),
            fps=metadata.get("fps"),
            video_file_id=video_file_id,
            video_web_view_link=video_link,
            folder_web_view_link=folder_link,
            thumbnail_url=thumbnail_url,
            video_stream_url=f"/api/drive/projects/{folder_id}/video" if video_file_id else None,
            video_download_url=f"/api/drive/projects/{folder_id}/video?download=1" if video_file_id else None,
            source="drive",
        )
