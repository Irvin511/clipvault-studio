import { useEffect, useRef, useState } from 'react'
import {
  Check,
  Loader2,
  Pause,
  Play,
  RotateCcw,
  Scissors,
  Sparkles,
  Upload,
  X,
} from 'lucide-react'
import { api } from '../api/client'
import {
  analyzeOutroInBrowser,
  registerLocalVideoBlob,
  releaseActiveVideos,
} from '../engine/localVideoEngine'
import { formatTimecode } from '../utils/format'

export function EditSavedVideoModal({ project, onClose, onUpdated, onNotify }) {
  const videoRef = useRef(null)
  const fileInputRef = useRef(null)
  const registeredIdsRef = useRef([])
  const previewStopTimerRef = useRef(null)

  const [loadingSource, setLoadingSource] = useState(true)
  const [loadError, setLoadError] = useState(null)
  const [sourceVideo, setSourceVideo] = useState(null) // { video_id, stream_url, original_filename, video_info }
  const [replacedWithNewFile, setReplacedWithNewFile] = useState(false)

  const [startTime, setStartTime] = useState(0)
  const [endTime, setEndTime] = useState(0)
  const [currentTime, setCurrentTime] = useState(0)
  const [isPlaying, setIsPlaying] = useState(false)

  const [detectingOutro, setDetectingOutro] = useState(false)
  const [outroNotice, setOutroNotice] = useState(null)
  const [saving, setSaving] = useState(false)
  const [saveStepText, setSaveStepText] = useState('')

  const duration = sourceVideo?.video_info?.duration || 0

  const cleanupRegisteredVideos = () => {
    if (registeredIdsRef.current.length > 0) {
      releaseActiveVideos(registeredIdsRef.current)
      registeredIdsRef.current = []
    }
  }

  // Load the saved video from Drive or local IndexedDB as soon as modal opens
  useEffect(() => {
    let active = true
    ;(async () => {
      setLoadingSource(true)
      setLoadError(null)
      try {
        const blob = await api.getProjectVideoBlob(project)
        if (!blob) {
          throw new Error('No se encontró el archivo de video en este proyecto. Puedes subir uno nuevo abajo.')
        }
        const registered = await registerLocalVideoBlob(
          blob,
          project.original_filename || `${project.title || 'video_editado'}.mp4`
        )
        if (!active) {
          releaseActiveVideos([registered.video_id])
          return
        }
        registeredIdsRef.current.push(registered.video_id)
        setSourceVideo(registered)
        setStartTime(0)
        setEndTime(Number((registered.video_info?.duration || 0).toFixed(2)))
      } catch (err) {
        if (active) {
          setLoadError(err?.message || 'No se pudo cargar el video actual para editar.')
        }
      } finally {
        if (active) setLoadingSource(false)
      }
    })()

    return () => {
      active = false
      if (previewStopTimerRef.current) clearInterval(previewStopTimerRef.current)
      cleanupRegisteredVideos()
    }
  }, [project])

  // Keep playhead bounded visually and sync currentTime
  const handleTimeUpdate = () => {
    const v = videoRef.current
    if (!v) return
    setCurrentTime(v.currentTime || 0)
    if (endTime > 0 && v.currentTime >= endTime - 0.02 && !v.paused) {
      v.pause()
      v.currentTime = endTime
      setIsPlaying(false)
    }
  }

  const togglePlay = () => {
    const v = videoRef.current
    if (!v) return
    if (v.paused) {
      if (v.currentTime < startTime || v.currentTime >= endTime - 0.05) {
        v.currentTime = startTime
      }
      v.play().catch(() => {})
      setIsPlaying(true)
    } else {
      v.pause()
      setIsPlaying(false)
    }
  }

  const seekPreviewTo = (t) => {
    const v = videoRef.current
    const clamped = Math.max(0, Math.min(duration, t))
    setCurrentTime(clamped)
    if (v) {
      v.pause()
      setIsPlaying(false)
      v.currentTime = clamped
    }
  }

  const nudgeStart = (delta) => {
    const next = Number(Math.max(0, Math.min(endTime - 0.5, startTime + delta)).toFixed(2))
    setStartTime(next)
    seekPreviewTo(next)
  }

  const nudgeEnd = (delta) => {
    const next = Number(Math.max(startTime + 0.5, Math.min(duration, endTime + delta)).toFixed(2))
    setEndTime(next)
    seekPreviewTo(Math.max(0, next - 0.05))
  }

  const handlePreviewLastTwoSeconds = () => {
    const v = videoRef.current
    if (!v) return
    const targetStart = Math.max(startTime, endTime - 2.0)
    v.currentTime = targetStart
    v.play().catch(() => {})
    setIsPlaying(true)
  }

  const handleDetectWhiteOutro = async () => {
    if (!sourceVideo?.video_id) return
    setDetectingOutro(true)
    setOutroNotice(null)
    try {
      const analysis = await analyzeOutroInBrowser(sourceVideo.video_id)
      if (analysis.detected && analysis.suggested_cut_time > startTime + 0.4) {
        const nextEnd = Number(analysis.suggested_cut_time.toFixed(2))
        setEndTime(nextEnd)
        seekPreviewTo(Math.max(0, nextEnd - 0.06))
        setOutroNotice(`Cortinilla blanca detectada: corte sugerido en ${nextEnd.toFixed(2)}s ✓`)
      } else {
        setOutroNotice('No se detectó cortinilla blanca al final. Ajusta el punto de corte manualmente.')
      }
    } catch (err) {
      setOutroNotice(err?.message || 'No se pudo analizar la cortinilla.')
    } finally {
      setDetectingOutro(false)
    }
  }

  const handlePickReplacementFile = async (e) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return

    setLoadingSource(true)
    setLoadError(null)
    setOutroNotice(null)
    try {
      const registered = await registerLocalVideoBlob(file, file.name)
      registeredIdsRef.current.push(registered.video_id)
      setSourceVideo(registered)
      setReplacedWithNewFile(true)
      setStartTime(0)
      const fullDur = Number((registered.video_info?.duration || 0).toFixed(2))
      setEndTime(fullDur)

      // Auto-detect white outro on newly picked replacement clip!
      try {
        const analysis = await analyzeOutroInBrowser(registered.video_id)
        if (analysis.detected && analysis.suggested_cut_time > 0.5) {
          const suggested = Number(analysis.suggested_cut_time.toFixed(2))
          setEndTime(suggested)
          setOutroNotice(
            `Nuevo video cargado · cortinilla blanca detectada y recortada a ${suggested.toFixed(2)}s ✓`
          )
        } else {
          setOutroNotice(`Nuevo video "${file.name}" cargado (${fullDur.toFixed(2)}s).`)
        }
      } catch {
        setOutroNotice(`Nuevo video "${file.name}" cargado (${fullDur.toFixed(2)}s).`)
      }
    } catch (err) {
      setLoadError(err?.message || 'No se pudo abrir el nuevo video.')
    } finally {
      setLoadingSource(false)
    }
  }

  const hasTrimChange =
    duration > 0 && (startTime > 0.05 || endTime < duration - 0.05)
  const canApply = Boolean(sourceVideo) && (hasTrimChange || replacedWithNewFile)
  const newDuration = Math.max(0, Number((endTime - startTime).toFixed(2)))
  const removedTotal = Math.max(0, Number((duration - newDuration).toFixed(2)))

  const handleApplyAndSave = async () => {
    if (!sourceVideo || !canApply) return
    setSaving(true)
    try {
      setSaveStepText(
        hasTrimChange
          ? 'Recortando video en tu dispositivo con FFmpeg…'
          : 'Preparando nuevo archivo de video…'
      )
      const trimRes = await api.trimVideoRange(
        sourceVideo.video_id,
        startTime,
        endTime,
        'auto'
      )
      registeredIdsRef.current.push(trimRes.trimmed_video_id)

      setSaveStepText(
        project.source === 'pending_cache'
          ? 'Actualizando video en tu Repositorio local…'
          : 'Reemplazando video_editado.mp4 en Google Drive…'
      )
      const updatedProject = await api.replaceProjectVideo(project.id, trimRes.trimmed_video_id, {
        cut_timestamp: trimRes.cut_time,
        original_duration: replacedWithNewFile
          ? trimRes.original_info.duration
          : project.original_duration || trimRes.original_info.duration,
        trimmed_duration: trimRes.trimmed_info.duration,
        original_filename: replacedWithNewFile
          ? trimRes.original_filename
          : project.original_filename || trimRes.original_filename,
        encoding_mode: trimRes.encoding_mode,
        resolution: `${trimRes.trimmed_info.width}x${trimRes.trimmed_info.height}`,
        fps: trimRes.trimmed_info.fps,
      })

      onNotify?.(
        project.source === 'pending_cache'
          ? `Video actualizado (${trimRes.trimmed_info.duration.toFixed(2)}s) en caché local ✓`
          : `Video recortado y actualizado en Drive (${trimRes.trimmed_info.duration.toFixed(2)}s) ✓`,
        'success'
      )
      onUpdated?.(updatedProject)
      onClose?.()
    } catch (err) {
      onNotify?.(err?.message || 'No se pudo actualizar el video.', 'error')
    } finally {
      setSaving(false)
      setSaveStepText('')
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/85 p-0 backdrop-blur-sm sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Editar video guardado"
    >
      <div className="flex max-h-[94dvh] w-full max-w-xl flex-col overflow-hidden rounded-t-3xl border border-white/10 bg-[#121216] shadow-2xl sm:rounded-3xl">
        {/* Header */}
        <div className="flex items-center justify-between gap-2 border-b border-white/[0.08] px-4 py-3.5">
          <div className="flex min-w-0 items-center gap-2">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-400">
              <Scissors className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <h2 className="truncate text-sm font-bold text-[#F4F4F6]">Editar video del Repositorio</h2>
              <p className="truncate text-[11px] text-zinc-400">
                Recorta inicio/final o reemplaza el .mp4 sin perder tus textos
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            aria-label="Cerrar editor"
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-white/10 bg-[#1C1C22] text-zinc-300 hover:text-white disabled:opacity-50"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 space-y-4 overflow-y-auto p-4">
          {/* Replace File Option */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-white/[0.08] bg-[#18181F] px-3.5 py-2.5">
            <span className="text-xs text-zinc-300">
              {replacedWithNewFile
                ? `Reemplazo listo: ${sourceVideo?.original_filename}`
                : '¿Prefieres subir otro .mp4 (ej. el original sin cortar)?'}
            </span>
            <input
              ref={fileInputRef}
              type="file"
              accept="video/mp4,video/quicktime,.mp4,.mov"
              className="hidden"
              onChange={handlePickReplacementFile}
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={loadingSource || saving}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-emerald-500/35 bg-emerald-500/12 px-3 text-xs font-semibold text-emerald-300 hover:bg-emerald-500/20 disabled:opacity-50"
            >
              <Upload className="h-3.5 w-3.5" />
              Cambiar video
            </button>
          </div>

          {loadingSource ? (
            <div className="flex flex-col items-center justify-center gap-3 rounded-2xl border border-white/[0.08] bg-[#0B0B0D] py-14 text-center">
              <Loader2 className="h-7 w-7 animate-spin text-emerald-400" />
              <p className="text-xs font-medium text-zinc-300">Cargando video para editar…</p>
            </div>
          ) : loadError && !sourceVideo ? (
            <div className="rounded-2xl border border-red-500/35 bg-red-500/10 p-4 text-xs text-red-200">
              {loadError}
            </div>
          ) : sourceVideo ? (
            <>
              {/* Video Player */}
              <div className="relative mx-auto flex max-h-[320px] w-full items-center justify-center overflow-hidden rounded-2xl border border-white/10 bg-black">
                <video
                  ref={videoRef}
                  src={sourceVideo.stream_url}
                  playsInline
                  preload="auto"
                  onTimeUpdate={handleTimeUpdate}
                  onPause={() => setIsPlaying(false)}
                  onPlay={() => setIsPlaying(true)}
                  onClick={togglePlay}
                  className="max-h-[320px] w-full cursor-pointer object-contain"
                />
                <div className="pointer-events-none absolute bottom-2.5 left-2.5 rounded-lg bg-black/75 px-2.5 py-1 font-mono-code text-[11px] font-semibold text-white">
                  {formatTimePrecise(currentTime)} / {formatTimePrecise(duration)}
                </div>
                <button
                  type="button"
                  onClick={togglePlay}
                  aria-label={isPlaying ? 'Pausar' : 'Reproducir'}
                  className="absolute bottom-2.5 right-2.5 inline-flex h-10 w-10 items-center justify-center rounded-full bg-emerald-500 text-[#04140D] shadow-lg transition hover:bg-emerald-400"
                >
                  {isPlaying ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4 ml-0.5" />}
                </button>
              </div>

              {/* Quick Actions Row */}
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={handlePreviewLastTwoSeconds}
                  disabled={saving}
                  className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-white/12 bg-[#1A1A22] px-3 text-xs font-semibold text-zinc-100 hover:bg-[#23232E] disabled:opacity-50"
                >
                  <Play className="h-3.5 w-3.5 text-emerald-400" />
                  Probar últimos 2s
                </button>

                <button
                  type="button"
                  onClick={handleDetectWhiteOutro}
                  disabled={detectingOutro || saving}
                  className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-emerald-500/35 bg-emerald-500/12 px-3 text-xs font-semibold text-emerald-300 hover:bg-emerald-500/20 disabled:opacity-50"
                >
                  {detectingOutro ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="h-3.5 w-3.5" />
                  )}
                  Detectar sábana blanca
                </button>
              </div>

              {outroNotice && (
                <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-200">
                  {outroNotice}
                </div>
              )}

              {/* End Cut Controls (Primary use case: fix ending cut) */}
              <div className="space-y-2.5 rounded-2xl border border-white/[0.08] bg-[#16161C] p-3.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
                    Corte FINAL (Hasta)
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        const t = Number(Math.max(startTime + 0.5, Math.min(duration, currentTime)).toFixed(2))
                        setEndTime(t)
                      }}
                      className="rounded-lg border border-white/12 bg-[#23232D] px-2 py-1 text-[11px] font-medium text-zinc-200 hover:text-white"
                    >
                      Usar aquí ({currentTime.toFixed(1)}s)
                    </button>
                    <span className="font-mono-code text-sm font-bold text-emerald-400">
                      {endTime.toFixed(2)}s
                    </span>
                  </div>
                </div>

                <input
                  type="range"
                  min={Number(Math.min(duration, startTime + 0.5).toFixed(2))}
                  max={Number(duration.toFixed(2))}
                  step={0.05}
                  value={endTime}
                  onChange={(e) => {
                    const next = Number(e.target.value)
                    setEndTime(next)
                    seekPreviewTo(Math.max(0, next - 0.05))
                  }}
                  className="h-2 w-full cursor-pointer accent-emerald-500"
                />

                <div className="grid grid-cols-5 gap-1.5">
                  {[-0.5, -0.1, 0.1, 0.5].map((delta) => (
                    <button
                      key={`end_${delta}`}
                      type="button"
                      onClick={() => nudgeEnd(delta)}
                      className="min-h-[42px] rounded-xl border border-white/10 bg-[#0F0F13] font-mono-code text-xs font-semibold text-zinc-200 hover:border-emerald-500/40 hover:text-white active:scale-[0.97]"
                    >
                      {delta > 0 ? `+${delta}s` : `${delta}s`}
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={() => {
                      setEndTime(Number(duration.toFixed(2)))
                      seekPreviewTo(duration)
                    }}
                    className="min-h-[42px] rounded-xl border border-white/10 bg-[#0F0F13] text-[11px] font-medium text-zinc-400 hover:text-white"
                    title="Restaurar hasta el final"
                  >
                    <RotateCcw className="mx-auto h-3.5 w-3.5" />
                  </button>
                </div>
              </div>

              {/* Start Cut Controls (Trim beginning pause / intro if needed) */}
              <div className="space-y-2.5 rounded-2xl border border-white/[0.08] bg-[#16161C] p-3.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
                    Corte INICIO (Desde)
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        const t = Number(Math.max(0, Math.min(endTime - 0.5, currentTime)).toFixed(2))
                        setStartTime(t)
                      }}
                      className="rounded-lg border border-white/12 bg-[#23232D] px-2 py-1 text-[11px] font-medium text-zinc-200 hover:text-white"
                    >
                      Usar aquí ({currentTime.toFixed(1)}s)
                    </button>
                    <span className="font-mono-code text-sm font-bold text-sky-400">
                      {startTime.toFixed(2)}s
                    </span>
                  </div>
                </div>

                <input
                  type="range"
                  min={0}
                  max={Number(Math.max(0, endTime - 0.5).toFixed(2))}
                  step={0.05}
                  value={startTime}
                  onChange={(e) => {
                    const next = Number(e.target.value)
                    setStartTime(next)
                    seekPreviewTo(next)
                  }}
                  className="h-2 w-full cursor-pointer accent-sky-400"
                />

                <div className="grid grid-cols-5 gap-1.5">
                  {[-0.5, -0.1, 0.1, 0.5].map((delta) => (
                    <button
                      key={`start_${delta}`}
                      type="button"
                      onClick={() => nudgeStart(delta)}
                      className="min-h-[42px] rounded-xl border border-white/10 bg-[#0F0F13] font-mono-code text-xs font-semibold text-zinc-200 hover:border-sky-400/40 hover:text-white active:scale-[0.97]"
                    >
                      {delta > 0 ? `+${delta}s` : `${delta}s`}
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={() => {
                      setStartTime(0)
                      seekPreviewTo(0)
                    }}
                    className="min-h-[42px] rounded-xl border border-white/10 bg-[#0F0F13] text-[11px] font-medium text-zinc-400 hover:text-white"
                    title="Volver a 0.00s"
                  >
                    0s
                  </button>
                </div>
              </div>

              {/* Technical Summary Bar */}
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-white/[0.08] bg-[#0F0F13] px-3.5 py-2.5 text-xs">
                <span className="text-zinc-400">
                  Original: <strong className="font-mono-code text-zinc-200">{duration.toFixed(2)}s</strong>
                </span>
                <span className="text-emerald-300">
                  Nuevo: <strong className="font-mono-code">{newDuration.toFixed(2)}s</strong>
                  {removedTotal > 0.04 ? ` (-${removedTotal.toFixed(2)}s)` : ''}
                </span>
              </div>
            </>
          ) : null}
        </div>

        {/* Sticky Footer Action */}
        <div className="border-t border-white/[0.08] bg-[#121216] p-4">
          <button
            type="button"
            id="apply-edit-saved-video-btn"
            onClick={handleApplyAndSave}
            disabled={!canApply || saving || loadingSource}
            className="inline-flex min-h-[52px] w-full items-center justify-center gap-2 rounded-xl bg-emerald-500 px-4 text-sm font-bold text-[#04140D] transition hover:bg-emerald-400 active:scale-[0.99] disabled:opacity-50"
          >
            {saving ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                {saveStepText || 'Guardando video editado…'}
              </>
            ) : (
              <>
                <Check className="h-4 w-4 stroke-[2.5]" />
                {!canApply
                  ? 'Ajusta el corte o cambia el archivo para guardar'
                  : project.source === 'pending_cache'
                    ? 'Aplicar recorte y actualizar video'
                    : 'Aplicar recorte y actualizar en Drive'}
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  )
}
