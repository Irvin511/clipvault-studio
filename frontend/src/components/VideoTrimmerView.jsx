import { useEffect, useRef, useState } from 'react'
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Film,
  HardDrive,
  Loader2,
  Play,
  RotateCcw,
  Scissors,
  SlidersHorizontal,
  Sparkles,
  Upload,
} from 'lucide-react'
import { api, resolveApiUrl } from '../api/client'
import { formatBytes, formatTimecode } from '../utils/format'

const FINE_STEPS = [
  { label: '-0.5s', delta: -0.5 },
  { label: '-0.1s', delta: -0.1 },
  { label: '+0.1s', delta: 0.1 },
  { label: '+0.5s', delta: 0.5 },
]

export function VideoTrimmerView({
  onOpenDriveBrowser,
  onOpenBatchAi,
  externalVideo,
  onClearExternalVideo,
  pendingBatchFile,
  onClearPendingBatchFile,
  batchProgress = null, // null | { current, total, remaining }
  onStartBatch,
  onCancelBatch,
  onProceedToMetadata,
  onNotify,
}) {
  const fileInputRef = useRef(null)
  const videoRef = useRef(null)
  const stopAtCutRef = useRef(false)

  const [stage, setStage] = useState('intake') // intake | analyzing | review | trimming | trimmed
  const [uploadedVideo, setUploadedVideo] = useState(null)
  const [analysis, setAnalysis] = useState(null)
  const [cutTime, setCutTime] = useState(0)
  const [currentTime, setCurrentTime] = useState(0)
  const [trimMode, setTrimMode] = useState('auto')
  const [trimResult, setTrimResult] = useState(null)
  const [error, setError] = useState(null)
  const [uploadProgressText, setUploadProgressText] = useState('')

  const runAnalysisForVideo = async (videoData) => {
    setUploadedVideo(videoData)
    setTrimResult(null)
    setError(null)
    setStage('analyzing')
    setUploadProgressText('Escaneando los últimos 10 s para detectar la cortinilla blanca…')
    try {
      const res = await api.analyzeOutro(videoData.video_id)
      setAnalysis(res)
      const initialCut =
        res.detected && res.suggested_cut_time > 0.2
          ? Number(res.suggested_cut_time.toFixed(2))
          : Number(Math.max(0.5, res.video_info.duration).toFixed(2))
      setCutTime(initialCut)
      setStage('review')
    } catch (err) {
      setError(err.message)
      setStage('intake')
      onNotify?.(err.message, 'error')
    }
  }

  const processLocalFile = async (file) => {
    if (!file) return
    setError(null)
    setStage('analyzing')
    setUploadProgressText(`Cargando "${file.name}"…`)
    try {
      const uploaded = await api.uploadVideo(file)
      await runAnalysisForVideo(uploaded)
    } catch (err) {
      setError(err.message)
      setStage('intake')
      onNotify?.(err.message, 'error')
    }
  }

  // Handle video imported via DriveBrowserModal
  useEffect(() => {
    if (externalVideo) {
      runAnalysisForVideo(externalVideo)
      onClearExternalVideo?.()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [externalVideo])

  // Auto-process next file from batch queue
  useEffect(() => {
    if (pendingBatchFile) {
      const nextFile = pendingBatchFile
      onClearPendingBatchFile?.()
      processLocalFile(nextFile)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingBatchFile])

  // Auto-position video preview 2 seconds before the suggested cut point
  const handleVideoLoadedMetadata = () => {
    const vid = videoRef.current
    if (!vid || !analysis) return
    const previewPos = Math.max(0, cutTime - 2.0)
    vid.currentTime = previewPos
    setCurrentTime(previewPos)
  }

  const handleTimeUpdate = () => {
    const vid = videoRef.current
    if (!vid) return
    setCurrentTime(vid.currentTime)
    if (stopAtCutRef.current && vid.currentTime >= cutTime) {
      vid.pause()
      vid.currentTime = cutTime
      stopAtCutRef.current = false
    }
  }

  const handleFileChange = async (e) => {
    const files = Array.from(e.target.files || [])
    e.target.value = ''
    if (!files.length) return
    if (files.length > 1) {
      onStartBatch?.(files.slice(1), files.length)
      onNotify?.(`Lote iniciado: ${files.length} videos en cola ✓`, 'info')
    }
    await processLocalFile(files[0])
  }

  const adjustCutTime = (delta) => {
    if (!analysis) return
    const maxDur = analysis.video_info.duration
    const next = Math.min(maxDur, Math.max(0.2, Number((cutTime + delta).toFixed(2))))
    setCutTime(next)
    if (videoRef.current) {
      stopAtCutRef.current = false
      videoRef.current.pause()
      videoRef.current.currentTime = next
      setCurrentTime(next)
    }
  }

  const handlePreviewLastTwoSeconds = () => {
    const vid = videoRef.current
    if (!vid) return
    const startPos = Math.max(0, cutTime - 2.0)
    stopAtCutRef.current = true
    vid.currentTime = startPos
    vid.play().catch(() => {
      onNotify?.('Toca el reproductor para iniciar la reproducción con audio.', 'info')
    })
  }

  const handleSeekToCutFrame = () => {
    const vid = videoRef.current
    if (!vid) return
    stopAtCutRef.current = false
    vid.pause()
    vid.currentTime = cutTime
    setCurrentTime(cutTime)
  }

  const handleTrim = async () => {
    if (!uploadedVideo) return
    setError(null)
    // If cut point is at the very end, keep full original video instantaneously
    if (analysis && cutTime >= analysis.video_info.duration - 0.05) {
      handleKeepFullVideo()
      return
    }
    setStage('trimming')
    try {
      const res = await api.trimVideo(uploadedVideo.video_id, cutTime, trimMode)
      setTrimResult(res)
      setStage('trimmed')
      onNotify?.('Video recortado conservando calidad original.', 'success')
    } catch (err) {
      setError(err.message)
      setStage('review')
      onNotify?.(err.message, 'error')
    }
  }

  const handleKeepFullVideo = () => {
    if (!uploadedVideo || !analysis) return
    const orig = analysis.video_info
    const fullResult = {
      source_video_id: uploadedVideo.video_id,
      trimmed_video_id: uploadedVideo.video_id,
      original_filename: uploadedVideo.original_filename,
      stream_url: uploadedVideo.stream_url,
      thumbnail_url: uploadedVideo.thumbnail_url,
      cut_time: orig.duration,
      removed_duration: 0,
      encoding_mode: 'original_uncut',
      original_info: orig,
      trimmed_info: orig,
      quality_report: {
        same_resolution: true,
        same_fps: true,
        audio_copied: Boolean(orig.has_audio),
        target_cut_delta_seconds: 0,
      },
    }
    setTrimResult(fullResult)
    setStage('trimmed')
    onNotify?.('Video conservado completo (100% original sin recortar) ✓', 'success')
  }

  const handleReset = () => {
    setStage('intake')
    setUploadedVideo(null)
    setAnalysis(null)
    setTrimResult(null)
    setError(null)
    onCancelBatch?.()
  }

  const duration = analysis?.video_info?.duration || 0
  const removedPreview = Math.max(0, duration - cutTime)

  const batchBanner = batchProgress && batchProgress.total > 1 && (
    <div className="flex items-center justify-between gap-2 rounded-2xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-2.5 text-xs">
      <span className="font-semibold text-emerald-200">
        Lote: Video {batchProgress.current} de {batchProgress.total}
        {batchProgress.remaining > 0 ? ` · ${batchProgress.remaining} en espera` : ' · último del lote'}
      </span>
      <button
        type="button"
        onClick={onCancelBatch}
        className="rounded-lg bg-white/10 px-2.5 py-1 text-[11px] font-medium text-zinc-200 hover:bg-white/20"
      >
        Cancelar lote
      </button>
    </div>
  )

  // ---- STAGE 1: Dual Intake ----
  if (stage === 'intake') {
    return (
      <div className="space-y-4">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-[#F5F5F5]">Nuevo Clip</h1>
          <p className="mt-1 text-sm text-[#999999]">
            Importa uno o varios videos 9:16 de Gemini Notebook para recortar sus cortinillas en cola.
          </p>
        </div>

        {error && (
          <div className="rounded-2xl border border-red-500/30 bg-red-500/10 p-4 text-sm text-red-200">
            {error}
          </div>
        )}

        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept=".mp4,.mov,video/mp4,video/quicktime"
          onChange={handleFileChange}
          className="hidden"
          id="local-video-upload-input"
        />

        {onOpenBatchAi && (
          <button
            type="button"
            id="open-batch-ai-btn"
            onClick={onOpenBatchAi}
            className="group flex w-full items-center gap-4 rounded-2xl border border-emerald-500/40 bg-gradient-to-br from-emerald-500/18 via-[#16161A] to-[#16161A] p-5 text-left transition hover:border-emerald-400/60 hover:from-emerald-500/24 active:scale-[0.99]"
          >
            <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-emerald-500 text-[#04140D] shadow-lg shadow-emerald-950/50 transition group-hover:scale-105">
              <Sparkles className="h-5 w-5" />
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <h2 className="text-base font-bold text-[#F4F4F6]">Modo Lote Inteligente con IA</h2>
                <span className="rounded-full bg-emerald-500/20 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-emerald-300">
                  Nuevo
                </span>
              </div>
              <p className="mt-1 text-xs leading-relaxed text-zinc-300">
                Sube varios videos de golpe, pega todos tus Títulos + Descripciones + Mensajes fijados y la IA identifica
                cuál va con cuál (por voz e imágenes), los recorta y los guarda en Drive.
              </p>
            </div>
            <ArrowRight className="h-5 w-5 shrink-0 text-emerald-400 transition group-hover:translate-x-0.5" />
          </button>
        )}

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <button
            type="button"
            id="upload-from-device-btn"
            onClick={() => fileInputRef.current?.click()}
            className="studio-card group flex min-h-[168px] flex-col items-start justify-between rounded-2xl p-5 text-left transition hover:border-white/20 hover:bg-[#1B1B21] active:scale-[0.99]"
          >
            <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-emerald-500 text-[#04140D] transition group-hover:scale-105">
              <Upload className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-[#F4F4F6]">Subir desde dispositivo</h2>
              <p className="mt-1 text-xs leading-relaxed text-zinc-400">
                Elige 1 o varios videos <span className="font-mono-code text-zinc-200">.mp4</span> /{' '}
                <span className="font-mono-code text-zinc-200">.mov</span> para procesarlos en lote.
              </p>
            </div>
          </button>

          <button
            type="button"
            id="import-from-drive-btn"
            onClick={onOpenDriveBrowser}
            className="studio-card group flex min-h-[168px] flex-col items-start justify-between rounded-2xl p-5 text-left transition hover:border-[#3D3D3D] hover:bg-[#1E1E1E] active:scale-[0.99]"
          >
            <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-[#323232] bg-[#222222] text-[#F5F5F5] transition group-hover:scale-105">
              <HardDrive className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-[#F5F5F5]">Importar desde Google Drive</h2>
              <p className="mt-1 text-xs leading-relaxed text-[#9A9A9A]">
                Explora tus carpetas de Drive y procesa un video guardado sin descargarlo al teléfono.
              </p>
            </div>
          </button>
        </div>

        <section className="studio-card rounded-2xl p-4 sm:p-5">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-[#8A8A8A]">
            Qué hace el motor automático
          </h3>
          <ul className="mt-3 space-y-2.5 text-sm text-[#C7C7C7]">
            <li className="flex items-start gap-2.5">
              <Sparkles className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
              <span>Analiza solo los últimos 10 segundos a 5 fps y refina al fotograma exacto.</span>
            </li>
            <li className="flex items-start gap-2.5">
              <SlidersHorizontal className="mt-0.5 h-4 w-4 shrink-0 text-sky-400" />
              <span>Posiciona la vista previa 2 s antes del corte para ajustar ±0.1 s y cuidar la última palabra.</span>
            </li>
            <li className="flex items-start gap-2.5">
              <Film className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" />
              <span>Conserva resolución, FPS, relación 9:16 y pista de audio original sin degradación.</span>
            </li>
          </ul>
        </section>
      </div>
    )
  }

  // ---- STAGE 2: Analyzing / Trimming Spinner ----
  if (stage === 'analyzing' || stage === 'trimming') {
    return (
      <div className="studio-card flex min-h-[340px] flex-col items-center justify-center gap-4 rounded-2xl p-8 text-center">
        <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-[#222222]">
          <Loader2 className="h-7 w-7 animate-spin text-[#F5F5F5]" />
        </div>
        <div className="space-y-1">
          <h2 className="text-base font-semibold text-[#F5F5F5]">
            {stage === 'analyzing' ? 'Analizando cortinilla final…' : 'Recortando video con FFmpeg…'}
          </h2>
          <p className="max-w-sm text-sm text-[#999999]">
            {stage === 'analyzing'
              ? uploadProgressText
              : 'Preservando resolución original, FPS y pista de audio sin pérdida perceptible.'}
          </p>
        </div>
      </div>
    )
  }

  // ---- STAGE 3: Review & Fine-Tune Trimmer ----
  if (stage === 'review' && uploadedVideo && analysis) {
    const keptPercent = duration > 0 ? Math.min(100, Math.max(0, (cutTime / duration) * 100)) : 100

    return (
      <div className="space-y-4">
        {batchBanner}
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <h1 className="truncate text-lg font-bold tracking-tight text-[#F5F5F5]">
              Revisar punto de corte
            </h1>
            <p className="truncate text-xs text-[#999999]">{uploadedVideo.original_filename}</p>
          </div>
          <button
            type="button"
            onClick={handleReset}
            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-[#2C2C2C] bg-[#181818] px-3 text-xs font-medium text-[#D4D4D4] hover:bg-[#222222]"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Cambiar
          </button>
        </div>

        {/* Detection Banner */}
        <div
          className={`rounded-2xl border p-4 ${
            analysis.detected
              ? 'border-emerald-500/30 bg-emerald-500/8'
              : 'border-amber-500/35 bg-amber-500/10'
          }`}
        >
          <div className="flex items-start gap-3">
            {analysis.detected ? (
              <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-400" />
            ) : (
              <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-300" />
            )}
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-semibold text-[#F5F5F5]">
                  {analysis.detected ? 'Cortinilla detectada automáticamente' : 'Modo de corte manual activado'}
                </span>
                {analysis.detected && (
                  <span className="font-mono-code rounded-full bg-emerald-500/20 px-2 py-0.5 text-[11px] font-medium text-emerald-200">
                    Confianza {Math.round(analysis.confidence * 100)}%
                  </span>
                )}
              </div>
              <p className="text-xs leading-relaxed text-[#CCCCCC]">{analysis.message}</p>
            </div>
          </div>
        </div>

        {/* Vertical 9:16 Video Player */}
        <section className="studio-card overflow-hidden rounded-2xl p-4">
          <div className="mx-auto w-full max-w-[260px] overflow-hidden rounded-xl border border-[#2A2A2A] bg-black">
            <video
              ref={videoRef}
              src={resolveApiUrl(uploadedVideo.stream_url)}
              controls
              playsInline
              preload="metadata"
              onLoadedMetadata={handleVideoLoadedMetadata}
              onTimeUpdate={handleTimeUpdate}
              className="aspect-[9/16] max-h-[420px] w-full bg-black object-contain"
            />
          </div>

          <div className="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-2">
            <button
              type="button"
              id="preview-last-2s-btn"
              onClick={handlePreviewLastTwoSeconds}
              className="inline-flex min-h-[46px] items-center justify-center gap-2 rounded-xl bg-[#F5F5F5] px-4 text-sm font-semibold text-[#0F0F0F] transition hover:bg-white active:scale-[0.99]"
            >
              <Play className="h-4 w-4 fill-current" />
              Probar 2s antes del corte
            </button>
            <button
              type="button"
              onClick={handleSeekToCutFrame}
              className="inline-flex min-h-[46px] items-center justify-center gap-2 rounded-xl border border-[#2F2F2F] bg-[#212121] px-4 text-sm font-medium text-[#E5E5E5] transition hover:bg-[#2A2A2A]"
            >
              Ver fotograma exacto ({formatTimecode(cutTime)})
            </button>
          </div>
        </section>

        {/* Fine-Tune Controls */}
        <section className="studio-card space-y-4 rounded-2xl p-4 sm:p-5">
          <div className="flex items-end justify-between gap-2">
            <div>
              <span className="text-xs font-medium uppercase tracking-wider text-[#8A8A8A]">
                Punto de corte final
              </span>
              <div className="font-mono-code mt-0.5 text-2xl font-bold text-[#F5F5F5]">
                {formatTimecode(cutTime)}
              </div>
            </div>
            <div className="text-right text-xs text-[#9A9A9A]">
              <div>
                Actual: <span className="font-mono-code text-[#D4D4D4]">{formatTimecode(currentTime)}</span>
              </div>
              <div>
                Se recortan:{' '}
                <span className="font-mono-code text-emerald-300">{removedPreview.toFixed(2)}s</span> de{' '}
                <span className="font-mono-code">{duration.toFixed(2)}s</span>
              </div>
            </div>
          </div>

          {/* Visual kept vs trimmed bar + scrubber */}
          <div className="space-y-1.5">
            <div className="h-2 w-full overflow-hidden rounded-full bg-[#2B2B2B]">
              <div
                className="h-full rounded-full bg-emerald-400 transition-all duration-150"
                style={{ width: `${keptPercent}%` }}
              />
            </div>
            <input
              type="range"
              aria-label="Selector manual de punto de corte en segundos"
              min={0.2}
              max={duration}
              step={0.05}
              value={cutTime}
              onChange={(e) => {
                const val = Number(e.target.value)
                setCutTime(val)
                if (videoRef.current) {
                  stopAtCutRef.current = false
                  videoRef.current.pause()
                  videoRef.current.currentTime = val
                  setCurrentTime(val)
                }
              }}
              className="studio-slider"
            />
          </div>

          {/* 44x44px+ Fine Adjustment Buttons */}
          <div className="grid grid-cols-4 gap-2">
            {FINE_STEPS.map((btn) => (
              <button
                key={btn.label}
                type="button"
                onClick={() => adjustCutTime(btn.delta)}
                className="font-mono-code min-h-[48px] rounded-xl border border-[#2F2F2F] bg-[#212121] text-sm font-semibold text-[#F5F5F5] transition hover:border-[#454545] hover:bg-[#2B2B2B] active:scale-[0.97]"
              >
                {btn.label}
              </button>
            ))}
          </div>

          {/* Quality preservation mode */}
          <div className="border-t border-[#262626] pt-3">
            <label htmlFor="trim-mode-select" className="block text-xs font-medium text-[#9A9A9A]">
              Preservación de calidad (FFmpeg)
            </label>
            <select
              id="trim-mode-select"
              value={trimMode}
              onChange={(e) => setTrimMode(e.target.value)}
              className="mt-1.5 min-h-[46px] w-full rounded-xl border border-[#2A2A2A] bg-[#121212] px-3 text-sm text-[#F5F5F5] focus:border-[#4A4A4A] focus:outline-none"
            >
              <option value="auto">Automático (Stream Copy si coincide en keyframe, o CRF 16 exacto)</option>
              <option value="high_fidelity">Alta fidelidad exacta al fotograma (x264 CRF 16 + audio copy)</option>
              <option value="copy">Stream Copy puro (-c copy, sin recodificar)</option>
            </select>
          </div>

          {error && (
            <div className="rounded-xl border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-200">
              {error}
            </div>
          )}

          <div className="space-y-2.5">
            <button
              type="button"
              id="confirm-trim-btn"
              onClick={handleTrim}
              className="inline-flex min-h-[52px] w-full items-center justify-center gap-2 rounded-2xl bg-emerald-500 px-5 text-sm font-bold text-[#04140D] transition hover:bg-emerald-400 active:scale-[0.99]"
            >
              <Scissors className="h-4 w-4" />
              Recortar en {formatTimecode(cutTime)}
            </button>

            <button
              type="button"
              id="keep-full-video-btn"
              onClick={handleKeepFullVideo}
              className="inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-2xl border border-white/15 bg-[#1D1D24] px-5 text-xs font-semibold text-zinc-200 transition hover:bg-[#272731] active:scale-[0.99]"
            >
              <Film className="h-4 w-4 text-zinc-300" />
              Dejar video completo (sin recortar · {formatTimecode(duration)})
            </button>
          </div>
        </section>
      </div>
    )
  }

  // ---- STAGE 4: Technical Comparison & Preview of Trimmed Result ----
  if (stage === 'trimmed' && trimResult) {
    const orig = trimResult.original_info
    const trim = trimResult.trimmed_info
    const report = trimResult.quality_report

    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-lg font-bold tracking-tight text-[#F5F5F5]">
              {trimResult.encoding_mode === 'original_uncut' ? 'Video completo listo' : 'Recorte completado'}
            </h1>
            <p className="text-xs text-[#999999]">Verifica el resultado antes de añadir tus metadatos.</p>
          </div>
          <button
            type="button"
            onClick={() => setStage('review')}
            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-white/10 bg-[#16161A] px-3 text-xs font-medium text-zinc-200 hover:bg-[#202028]"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Reajustar
          </button>
        </div>

        {/* Trimmed Video Preview */}
        <section className="studio-card rounded-2xl p-4">
          <div className="mx-auto w-full max-w-[240px] overflow-hidden rounded-xl border border-white/10 bg-black">
            <video
              src={resolveApiUrl(trimResult.stream_url)}
              controls
              playsInline
              preload="metadata"
              className="aspect-[9/16] max-h-[380px] w-full bg-black object-contain"
            />
          </div>
        </section>

        {/* Technical Comparison Card */}
        <section className="studio-card space-y-3 rounded-2xl p-4 sm:p-5">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-[#F4F4F6]">Comparación técnica</h2>
            <span className="rounded-full border border-emerald-500/30 bg-emerald-500/12 px-2.5 py-0.5 text-[11px] font-medium text-emerald-300">
              {trimResult.encoding_mode === 'original_uncut'
                ? 'Original completo'
                : trimResult.encoding_mode === 'stream_copy'
                  ? 'Stream Copy'
                  : 'Alta fidelidad CRF 16'}
            </span>
          </div>

          <div className="grid grid-cols-2 gap-2.5 text-xs">
            <div className="rounded-xl border border-white/[0.08] bg-[#0F0F13] p-3">
              <p className="text-zinc-400">Original</p>
              <p className="font-mono-code mt-1 text-base font-semibold text-zinc-200">
                {orig.duration.toFixed(2)}s
              </p>
              <p className="font-mono-code mt-1 text-zinc-400">
                {orig.width}×{orig.height} · {orig.fps} fps
              </p>
              <p className="font-mono-code text-zinc-500">
                {orig.bitrate_kbps ? `${Math.round(orig.bitrate_kbps)} kbps` : '—'} ·{' '}
                {formatBytes(orig.file_size_bytes)}
              </p>
            </div>

            <div className="rounded-xl border border-emerald-500/25 bg-emerald-950/20 p-3">
              <p className="text-emerald-300">Recortado (-{trimResult.removed_duration.toFixed(2)}s)</p>
              <p className="font-mono-code mt-1 text-base font-semibold text-[#F4F4F6]">
                {trim.duration.toFixed(2)}s
              </p>
              <p className="font-mono-code mt-1 text-zinc-200">
                {trim.width}×{trim.height} · {trim.fps} fps
              </p>
              <p className="font-mono-code text-zinc-400">
                {trim.bitrate_kbps ? `${Math.round(trim.bitrate_kbps)} kbps` : '—'} ·{' '}
                {formatBytes(trim.file_size_bytes)}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap gap-2 pt-1 text-[11px]">
            <span className="rounded-lg bg-white/[0.06] px-2.5 py-1 text-zinc-200">
              Resolución: {report.same_resolution ? 'Idéntica ✓' : 'Ajustada'}
            </span>
            <span className="rounded-lg bg-white/[0.06] px-2.5 py-1 text-zinc-200">
              FPS: {report.same_fps ? 'Idéntico ✓' : 'Ajustado'}
            </span>
            <span className="rounded-lg bg-white/[0.06] px-2.5 py-1 text-zinc-200">
              Audio: {report.audio_copied ? 'Copia directa ✓' : orig.has_audio ? 'AAC 192k' : 'Sin audio'}
            </span>
          </div>
        </section>

        <button
          type="button"
          id="proceed-to-metadata-btn"
          onClick={() => onProceedToMetadata(trimResult)}
          className="inline-flex min-h-[52px] w-full items-center justify-center gap-2 rounded-2xl bg-emerald-500 px-5 text-sm font-bold text-[#04140D] transition hover:bg-emerald-400 active:scale-[0.99]"
        >
          Continuar a Metadatos y Guardar
          <ArrowRight className="h-4 w-4" />
        </button>
      </div>
    )
  }

  return null
}
