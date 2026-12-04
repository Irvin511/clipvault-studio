# ClipVault Studio

Aplicación Web Progresiva (PWA) Mobile-First para importar videos verticales 9:16 generados en **Gemini Notebook (NotebookLM)**, detectar y recortar automáticamente su cortinilla blanca final sin pérdida perceptible de calidad, gestionar metadatos de publicación (**Título**, **Descripción** y **Mensaje fijado**) y sincronizar todo organizadamente en **Google Drive**.

---

## Arquitectura del Proyecto

```text
clipvault-studio/
├── backend/                 # Python + FastAPI + OpenCV + FFmpeg + Google Drive API v3
│   ├── app/
│   │   ├── main.py          # Entrada FastAPI y rutas estáticas/CORS
│   │   ├── config.py        # Configuración por variables de entorno (.env)
│   │   ├── models.py        # Esquemas Pydantic
│   │   ├── services/
│   │   │   ├── video_processor.py  # Detección de outro blanco (OpenCV) y recorte (FFmpeg)
│   │   │   ├── drive_service.py    # OAuth 2.0 y operaciones reales de Google Drive API v3
│   │   │   └── local_cache.py      # Caché temporal para reintentos ante fallos de red
│   │   └── routers/
│   │       ├── video.py     # /api/videos/upload, /api/analyze-outro, /api/trim-video
│   │       └── drive.py     # /api/drive/* y /api/cache/*
│   ├── scripts/
│   │   └── verify_video_engine.py  # Prueba automatizada end-to-end con videos sintéticos 9:16
│   ├── tests/               # Pruebas unitarias y de API (pytest)
│   └── requirements.txt
├── frontend/                # React + Vite + Tailwind CSS + PWA (manifest + SW)
│   ├── public/
│   │   ├── manifest.json    # Manifiesto PWA instalable (Android/iOS)
│   │   ├── sw.js            # Service Worker
│   │   └── icons/           # Íconos PWA (192x192, 512x512, apple-touch-icon)
│   └── src/
├── .env.example             # Plantilla de variables de entorno
└── README.md
```

---

## 1. Requisitos Previos

- **Python 3.10+** (recomendado 3.12)
- **Node.js 20+** y `npm`
- **FFmpeg y FFprobe** instalados en el sistema

### Instalar y verificar FFmpeg

- **Ubuntu / Debian:**
  ```bash
  sudo apt-get update && sudo apt-get install -y ffmpeg
  ```
- **macOS (Homebrew):**
  ```bash
  brew install ffmpeg
  ```
- **Windows (winget):**
  ```powershell
  winget install Gyan.FFmpeg
  ```

Verifica la instalación:
```bash
ffmpeg -version
ffprobe -version
```

---

## 2. Configurar Credenciales de Google Drive API v3 (OAuth 2.0)

Para habilitar la lectura de carpetas de Drive y el guardado automático en `ClipVault_Videos/YYYY-MM-DD_Nombre-del-Video/`:

1. Ingresa a [Google Cloud Console](https://console.cloud.google.com/).
2. Crea un proyecto nuevo (por ejemplo, `ClipVault Studio`) o selecciona uno existente.
3. En el menú lateral ve a **APIs y servicios → Biblioteca**, busca **Google Drive API** y haz clic en **Habilitar**.
4. Ve a **APIs y servicios → Pantalla de consentimiento de OAuth** (o **Google Auth Platform → Público**):
   - Selecciona tipo **Externo** (para uso personal con cuentas Gmail).
   - Completa nombre de la app (`ClipVault Studio`) y correos requeridos.
   - En **Permisos (Scopes)** agrega:
     - `https://www.googleapis.com/auth/drive.file`
     - `https://www.googleapis.com/auth/drive.readonly` *(opcional, necesario si deseas explorar carpetas existentes en Drive que no fueron creadas por la app)*.
   - En **Usuarios de prueba**, agrega tu correo de Google mientras la app esté en modo Prueba.
5. Ve a **APIs y servicios → Credenciales → + Crear credenciales → ID de cliente de OAuth**:
   - Tipo de aplicación: **Aplicación web**.
   - Nombre: `ClipVault Studio Web`.
   - **Orígenes de JavaScript autorizados**:
     - `http://localhost:5173`
   - **URI de redireccionamiento autorizados**:
     - `http://localhost:8000/api/drive/callback`
6. Copia el **ID de cliente** (`GOOGLE_CLIENT_ID`) y el **Secreto de cliente** (`GOOGLE_CLIENT_SECRET`).
7. Crea el archivo `.env` a partir de `.env.example`:
   ```bash
   cp .env.example .env
   ```
   y pega `GOOGLE_CLIENT_ID` y `GOOGLE_CLIENT_SECRET`.

> **Nota de seguridad:** Nunca subas `.env` ni `google_token.json` al repositorio. Si las credenciales no están configuradas, ClipVault Studio te lo indicará explícitamente sin simular conexiones falsas, y te permitirá probar el análisis/recorte de video y conservar borradores en caché temporal hasta conectar Drive.

---

## 3. Instalación y Ejecución Local

### Backend (FastAPI)

```bash
cd backend
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
uvicorn app.main:app --reload --host 0.0.0.0 --port 8000
```

### Frontend (React + Vite PWA)

```bash
cd frontend
npm install
npm run dev
```

Abre la app en tu navegador móvil o escritorio en `http://localhost:5173`.

---

## 4. Estructura Guardada en Google Drive

Al guardar un video editado se crea automáticamente:

```text
ClipVault_Videos/
└── 2026-12-03_Nombre-del-Video/
    ├── video_editado.mp4   # Video recortado preservando resolución, FPS y audio original
    ├── metadatos.json      # Metadatos estructurados + datos técnicos del corte
    └── metadatos.txt       # Versión legible para abrir desde cualquier dispositivo
```

Al editar posteriormente el **Título**, **Descripción**, **Mensaje fijado** o **Estado** (`Borrador`, `Listo para publicar`, `Publicado`), únicamente se actualizan `metadatos.json` y `metadatos.txt` sin volver a subir `video_editado.mp4`.

---

## 5. Pruebas y Verificación

```bash
# Ejecutar pruebas unitarias y de endpoints
cd backend
.venv/bin/pytest -v

# Verificar detección <= 0.3s y preservación de resolución/FPS en videos sintéticos 9:16
.venv/bin/python scripts/verify_video_engine.py
```
