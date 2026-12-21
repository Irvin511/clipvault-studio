import { useCallback, useEffect, useRef, useState } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  BookMarked,
  Calendar,
  Check,
  CheckCircle2,
  CloudUpload,
  Download,
  ExternalLink,
  Loader2,
  Maximize2,
  Play,
  RefreshCw,
  RotateCcw,
  Save,
  Scissors,
  Share2,
  Smartphone,
  StickyNote,
  Trash2,
  X,
} from 'lucide-react'
import { api, IS_STANDALONE, resolveApiUrl } from '../api/client'
import { deleteDraft, getDraft, putDraft } from '../engine/localVaultDb'
import { getActiveVideoRecord } from '../engine/localVideoEngine'
import {
  buildCombinedMetadataText,
  downloadTextFile,
  formatDateTime,
} from '../utils/format'
import { EditSavedVideoModal } from './EditSavedVideoModal'
import { MetadataCard } from './MetadataCard'
import { CHANNEL_OPTIONS, ChannelBadge, STATUS_OPTIONS, StatusBadge } from './StatusBadge'
import { TemplatesModal } from './TemplatesModal'

const SINGLE_CREATE_DRAFT_ID = 'single_create_draft'

function editDraftKey(projectId) {
  return `clipvault_edit_draft_${projectId}`
}

function readEditDraft(projectId) {
  if (!projectId) return null
  try {
    const raw = localStorage.getItem(editDraftKey(projectId))
    return raw ? JSON.parse(raw) : null
  } catch {
    return null
  }
}

function clearEditDraft(projectId) {
  if (!projectId) return
  try {
    localStorage.removeItem(editDraftKey(projectId))
  } catch {
    // ignore
  }
}

const PLATFORMS = [
  { key: 'tiktok', label: 'TikTok' },
  { key: 'shorts', label: 'Shorts' },
  { key: 'reels', label: 'Reels' },
]

function normalizePlatforms(raw) {
  const obj = raw || {}
  return {
    tiktok: Boolean(obj.tiktok),
    shorts: Boolean(obj.shorts),
    reels: Boolean(obj.reels),
  }
}

function defaultTitleFromFilename(filename) {
  if (!filename) return 'Nuevo Video Vertical'
  return filename.replace(/\.[^/.]+$/, '').replace(/[_-]+/g, ' ').trim() || 'Nuevo Video Vertical'
}

export function ProjectDetailView({
  mode, // 'create' | 'edit'
  trimResult,
  project,
  driveStatus,
  batchRemainingCount = 0,
  onBack,
  onSaved,
  onPublished,
  onDeleted,
  onContinueBatch,
  onNotify,
}) {
  const isNew = mode === 'create'
  const isPending = !isNew && project?.source === 'pending_cache'
  const initialEditDraft = !isNew && project?.id ? readEditDraft(project.id) : null

  const [title, setTitle] = useState(
    initialEditDraft?.title ??
      (isNew ? defaultTitleFromFilename(trimResult?.original_filename) : project?.title || '')
  )
  const [description, setDescription] = useState(
    initialEditDraft?.description ?? (isNew ? '' : project?.description || '')
  )
  const [pinnedMessage, setPinnedMessage] = useState(
    initialEditDraft?.pinnedMessage ?? (isNew ? '' : project?.pinned_message || '')
  )
  const [status, setStatus] = useState(
    initialEditDraft?.status ?? (isNew ? 'Listo para publicar' : project?.status || 'Borrador')
  )
  const [fechaPlaneada, setFechaPlaneada] = useState(
    initialEditDraft?.fechaPlaneada ?? (isNew ? '' : project?.fecha_planeada || '')
  )
  const [notasInternas, setNotasInternas] = useState(
    initialEditDraft?.notasInternas ?? (isNew ? '' : project?.notas_internas || '')
  )
  const [canal, setCanal] = useState(initialEditDraft?.canal ?? (isNew ? '' : project?.canal || ''))
  const [plataformas, setPlataformas] = useState(() =>
    initialEditDraft?.plataformas
      ? normalizePlatforms(initialEditDraft.plataformas)
      : isNew
        ? { tiktok: false, shorts: false, reels: false }
        : normalizePlatforms(project?.plataformas)
  )
  const [restoredDraft, setRestoredDraft] = useState(Boolean(initialEditDraft))

  const [saving, setSaving] = useState(false)
  const [publishing, setPublishing] = useState(false)
  const [retrying, setRetrying] = useState(false)
  const [sharing, setSharing] = useState(false)
  const [downloadingVideo, setDownloadingVideo] = useState(false)
  const [loadingVideo, setLoadingVideo] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [templatesOpen, setTemplatesOpen] = useState(false)
  const [videoLightboxOpen, setVideoLightboxOpen] = useState(false)
  const [editVideoOpen, setEditVideoOpen] = useState(false)
  const [downloadedVideo, setDownloadedVideo] = useState(false)
  const [resolvedStandaloneUrl, setResolvedStandaloneUrl] = useState(null)
  const resolvedBlobUrlRef = useRef(null)

  // Session copy tracking for "Modo Publicar" (1-minute workflow) — also survives app switches!
  const [sessionCopied, setSessionCopied] = useState(
    initialEditDraft?.sessionCopied || {
      title: false,
      description: false,
      pinned: false,
    }
  )

  // Restore saved create-mode texts from IndexedDB if user returned after Android killed Chrome
  useEffect(() => {
    if (!isNew) return undefined
    let active = true
    getDraft(SINGLE_CREATE_DRAFT_ID)
      .then((draft) => {
        if (!active || !draft?.fields) return
        if (draft.originalFilename && draft.originalFilename !== trimResult?.original_filename) return
        const f = draft.fields
        if (f.title !== undefined) setTitle(f.title)
        if (f.description !== undefined) setDescription(f.description)
        if (f.pinnedMessage !== undefined) setPinnedMessage(f.pinnedMessage)
        if (f.status !== undefined) setStatus(f.status)
        if (f.fechaPlaneada !== undefined) setFechaPlaneada(f.fechaPlaneada)
        if (f.notasInternas !== undefined) setNotasInternas(f.notasInternas)
        if (f.canal !== undefined) setCanal(f.canal)
        if (f.plataformas) setPlataformas(normalizePlatforms(f.plataformas))
        setRestoredDraft(true)
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [isNew, trimResult?.original_filename])

  const origPlat = normalizePlatforms(project?.plataformas)
  const copiedCount = Object.values(sessionCopied).filter(Boolean).length
  const hasUnsavedChanges =
    !isNew &&
    (title !== (project?.title || '') ||
      description !== (project?.description || '') ||
      pinnedMessage !== (project?.pinned_message || '') ||
      status !== (project?.status || 'Borrador') ||
      (fechaPlaneada || '') !== (project?.fecha_planeada || '') ||
      (notasInternas || '') !== (project?.notas_internas || '') ||
      (canal || '') !== (project?.canal || '') ||
      plataformas.tiktok !== origPlat.tiktok ||
      plataformas.shorts !== origPlat.shorts ||
      plataformas.reels !== origPlat.reels)

  // Auto-save edits continuously + on visibilitychange/pagehide so switching apps never loses text
  const draftSnapRef = useRef(null)
  draftSnapRef.current = {
    isNew,
    projectId: project?.id || null,
    trimResult,
    isEditDirty: hasUnsavedChanges || copiedCount > 0,
    fields: {
      title,
      description,
      pinnedMessage,
      status,
      fechaPlaneada,
      notasInternas,
      canal,
      plataformas,
      sessionCopied,
    },
  }

  const flushDetailDraftNow = useCallback(() => {
    const snap = draftSnapRef.current
    if (!snap) return
    if (snap.isNew && snap.trimResult) {
      const rec = getActiveVideoRecord(snap.trimResult.trimmed_video_id)
      putDraft(SINGLE_CREATE_DRAFT_ID, {
        originalFilename: snap.trimResult.original_filename || '',
        trimResultMeta: {
          ...snap.trimResult,
          stream_url: null,
        },
        videoBlob: rec?.blob || null,
        thumbnailUrl: rec?.thumbnailUrl || snap.trimResult.thumbnail_url || null,
        fields: snap.fields,
      })
      return
    }
    if (!snap.isNew && snap.projectId) {
      if (!snap.isEditDirty) {
        clearEditDraft(snap.projectId)
        return
      }
      try {
        localStorage.setItem(editDraftKey(snap.projectId), JSON.stringify(snap.fields))
      } catch {
        // ignore quota errors
      }
    }
  }, [])

  useEffect(() => {
    const timer = setTimeout(flushDetailDraftNow, 300)
    return () => clearTimeout(timer)
  }, [
    flushDetailDraftNow,
    title,
    description,
    pinnedMessage,
    status,
    fechaPlaneada,
    notasInternas,
    canal,
    plataformas,
    sessionCopied,
  ])

  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === 'hidden') flushDetailDraftNow()
    }
    document.addEventListener('visibilitychange', onHide)
    window.addEventListener('pagehide', flushDetailDraftNow)
    return () => {
      document.removeEventListener('visibilitychange', onHide)
      window.removeEventListener('pagehide', flushDetailDraftNow)
    }
  }, [flushDetailDraftNow])

  // Auto-resolve ONLY instant local IndexedDB videos; Drive videos load lazily on demand
  // so opening a card to copy texts or mark as published is instantaneous and saves bandwidth!
  useEffect(() => {
    setResolvedStandaloneUrl(null)
    if (resolvedBlobUrlRef.current?.startsWith('blob:')) {
      URL.revokeObjectURL(resolvedBlobUrlRef.current)
      resolvedBlobUrlRef.current = null
    }

    if (isNew || !IS_STANDALONE || !project || project.source !== 'pending_cache') {
      return undefined
    }

    let active = true
    api
      .getProjectVideoUrl(project)
      .then((url) => {
        if (!active) {
          if (url?.startsWith('blob:')) URL.revokeObjectURL(url)
          return
        }
        resolvedBlobUrlRef.current = url
        setResolvedStandaloneUrl(url)
      })
      .catch(() => {
        if (active) setResolvedStandaloneUrl(null)
      })

    return () => {
      active = false
      if (resolvedBlobUrlRef.current?.startsWith('blob:')) {
        URL.revokeObjectURL(resolvedBlobUrlRef.current)
        resolvedBlobUrlRef.current = null
      }
    }
  }, [isNew, project?.id, project?.source, project?.updated_at])

  const ensureStandaloneVideoLoaded = useCallback(async () => {
    if (resolvedStandaloneUrl) return resolvedStandaloneUrl
    if (!project) return null
    setLoadingVideo(true)
    try {
      const url = await api.getProjectVideoUrl(project)
      if (url) {
        if (resolvedBlobUrlRef.current?.startsWith('blob:') && resolvedBlobUrlRef.current !== url) {
          URL.revokeObjectURL(resolvedBlobUrlRef.current)
        }
        resolvedBlobUrlRef.current = url
        setResolvedStandaloneUrl(url)
      }
      return url
    } finally {
      setLoadingVideo(false)
    }
  }, [project, resolvedStandaloneUrl])

  const videoStreamUrl = isNew
    ? resolveApiUrl(trimResult?.stream_url)
    : IS_STANDALONE
      ? resolvedStandaloneUrl || ''
      : resolveApiUrl(project?.video_stream_url || (isPending ? `/api/drive/projects/${project.id}/video` : ''))

  const videoDownloadUrl = isNew
    ? resolveApiUrl(trimResult?.stream_url)
    : IS_STANDALONE
      ? resolvedStandaloneUrl || ''
      : resolveApiUrl(
          project?.video_download_url ||
            (project?.id ? `/api/drive/projects/${project.id}/video?download=1` : '')
        )

  const handleOpenVideoLightbox = async () => {
    if (videoStreamUrl) {
      setVideoLightboxOpen(true)
      return
    }
    if (IS_STANDALONE && project) {
      try {
        const url = await ensureStandaloneVideoLoaded()
        if (url) {
          setVideoLightboxOpen(true)
        } else {
          onNotify?.('No hay video disponible para reproducir.', 'error')
        }
      } catch (err) {
        onNotify?.(err.message || 'No se pudo cargar el video desde Drive.', 'error')
      }
    }
  }

  const handleDownloadVideoToPhone = async () => {
    let targetUrl = videoDownloadUrl
    if (!targetUrl && IS_STANDALONE && project) {
      setDownloadingVideo(true)
      try {
        targetUrl = await ensureStandaloneVideoLoaded()
      } catch (err) {
        onNotify?.(err.message || 'No se pudo preparar el video para descargar.', 'error')
        return
      } finally {
        setDownloadingVideo(false)
      }
    }
    if (!targetUrl) {
      onNotify?.('No hay video disponible para descargar.', 'error')
      return
    }
    const safeSlug = (title || 'video_editado').replace(/[^a-zA-Z0-9_-]+/g, '-').slice(0, 48)
    const link = document.createElement('a')
    link.href = targetUrl
    link.download = `${safeSlug}.mp4`
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)

    setDownloadedVideo(true)
    onNotify?.('Descargando video_editado.mp4 al dispositivo ✓', 'success')
    setTimeout(() => setDownloadedVideo(false), 2600)
  }

  const handleNativeShareVideo = async () => {
    if (!project) return
    if (typeof navigator === 'undefined' || !navigator.share) {
      onNotify?.('Tu navegador no soporta compartir archivos directos. Usa "Descargar .mp4".', 'info')
      return
    }
    setSharing(true)
    try {
      const blob = await api.getProjectVideoBlob(project)
      if (!blob) throw new Error('No se pudo leer el video para compartir.')
      const safeSlug = (title || 'video_editado').replace(/[^a-zA-Z0-9_-]+/g, '-').slice(0, 48)
      const videoFile = new File([blob], `${safeSlug}.mp4`, { type: 'video/mp4' })

      if (navigator.canShare && !navigator.canShare({ files: [videoFile] })) {
        onNotify?.('Este navegador no permite compartir archivos .mp4 directamente. Usa "Descargar .mp4".', 'info')
        return
      }

      await navigator.share({
        files: [videoFile],
        title: title || 'ClipVault Studio',
        text: description || title || '',
      })
      onNotify?.('Video enviado a compartir ✓', 'success')
    } catch (err) {
      if (err?.name !== 'AbortError') {
        onNotify?.(err?.message || 'No se pudo compartir el video.', 'error')
      }
    } finally {
      setSharing(false)
    }
  }

  const handleApplyTemplate = (tpl) => {
    if (tpl.target === 'pinned_message') {
      setPinnedMessage((prev) => (prev.trim() ? `${prev.trim()}\n\n${tpl.content}` : tpl.content))
      onNotify?.(`Plantilla "${tpl.name}" insertada en Mensaje fijado ✓`, 'success')
    } else {
      setDescription((prev) => (prev.trim() ? `${prev.trim()}\n\n${tpl.content}` : tpl.content))
      onNotify?.(`Plantilla "${tpl.name}" insertada en Descripción ✓`, 'success')
    }
  }

  const togglePlatform = (key) => {
    setPlataformas((prev) => ({ ...prev, [key]: !prev[key] }))
  }

  const handleExportAllTxt = () => {
    const content = buildCombinedMetadataText({
      title,
      description,
      pinnedMessage,
      status,
      fechaPlaneada: fechaPlaneada || null,
      notasInternas: notasInternas || null,
    })
    const safeName = (title || 'metadatos').replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 40)
    downloadTextFile(`${safeName}_metadatos.txt`, content)
    onNotify?.('Los 3 bloques exportados en metadatos.txt', 'info')
  }

  const persistMetadata = async (nextStatus = status) => {
    const cleanTitle = title.trim()
    if (!cleanTitle) {
      onNotify?.('Agrega un Título antes de guardar.', 'error')
      return null
    }
    if (isNew && trimResult) {
      const res = await api.saveProject({
        trimmed_video_id: trimResult.trimmed_video_id,
        source_video_id: trimResult.source_video_id,
        original_filename: trimResult.original_filename,
        title: cleanTitle,
        description,
        pinned_message: pinnedMessage,
        status: nextStatus,
        fecha_planeada: fechaPlaneada || null,
        notas_internas: notasInternas.trim() || null,
        canal: canal || null,
        plataformas,
        cut_timestamp: trimResult.cut_time,
        original_duration: trimResult.original_info.duration,
        trimmed_duration: trimResult.trimmed_info.duration,
        encoding_mode: trimResult.encoding_mode,
        resolution: `${trimResult.trimmed_info.width}x${trimResult.trimmed_info.height}`,
        fps: trimResult.trimmed_info.fps,
        root_folder_name: driveStatus?.root_folder_name,
      })
      onNotify?.(res.message, res.synced ? 'success' : 'info')
      return res.project
    }
    if (project) {
      const updated = await api.updateProjectMetadata(project.id, {
        title: cleanTitle,
        description,
        pinned_message: pinnedMessage,
        status: nextStatus,
        fecha_planeada: fechaPlaneada || null,
        notas_internas: notasInternas.trim() || null,
        canal: canal || null,
        plataformas,
      })
      return updated
    }
    return null
  }

  const clearCurrentDraft = useCallback(() => {
    if (isNew) {
      deleteDraft(SINGLE_CREATE_DRAFT_ID)
    } else if (project?.id) {
      clearEditDraft(project.id)
    }
    setRestoredDraft(false)
  }, [isNew, project?.id])

  const handleDiscardDraft = () => {
    clearCurrentDraft()
    if (isNew) {
      setTitle(defaultTitleFromFilename(trimResult?.original_filename))
      setDescription('')
      setPinnedMessage('')
      setStatus('Listo para publicar')
      setFechaPlaneada('')
      setNotasInternas('')
      setCanal('')
      setPlataformas({ tiktok: false, shorts: false, reels: false })
    } else if (project) {
      setTitle(project.title || '')
      setDescription(project.description || '')
      setPinnedMessage(project.pinned_message || '')
      setStatus(project.status || 'Borrador')
      setFechaPlaneada(project.fecha_planeada || '')
      setNotasInternas(project.notas_internas || '')
      setCanal(project.canal || '')
      setPlataformas(normalizePlatforms(project.plataformas))
      setSessionCopied({ title: false, description: false, pinned: false })
    }
    onNotify?.('Borrador descartado', 'info')
  }

  const handleSave = async () => {
    setSaving(true)
    try {
      const saved = await persistMetadata(status)
      if (saved) {
        clearCurrentDraft()
        if (!isNew) {
          onNotify?.(
            isPending
              ? 'Cambios guardados en caché local ✓'
              : 'metadatos.json y metadatos.txt actualizados en Drive ✓',
            'success'
          )
        }
        if (isNew && batchRemainingCount > 0 && onContinueBatch) {
          onContinueBatch(saved)
        } else {
          onSaved?.(saved)
        }
      }
    } catch (err) {
      onNotify?.(err.message, 'error')
    } finally {
      setSaving(false)
    }
  }

  const handleTogglePublish = async () => {
    const targetStatus = status === 'Publicado' ? 'Listo para publicar' : 'Publicado'
    setPublishing(true)
    try {
      const updated = await persistMetadata(targetStatus)
      if (updated) {
        clearCurrentDraft()
        setStatus(updated.status)
        if (targetStatus === 'Publicado') {
          onNotify?.('Video marcado como Publicado ✓ Movido a Publicados.', 'success')
          onPublished?.(updated)
        } else {
          onNotify?.('Revertido a "Listo para publicar" ✓', 'info')
          onSaved?.(updated)
        }
      }
    } catch (err) {
      onNotify?.(err.message, 'error')
    } finally {
      setPublishing(false)
    }
  }

  const handleRetrySync = async () => {
    if (!project?.pending_job_id) return
    setRetrying(true)
    try {
      await api.updateProjectMetadata(project.id, {
        title: title.trim() || project.title,
        description,
        pinned_message: pinnedMessage,
        status,
        fecha_planeada: fechaPlaneada || null,
        notas_internas: notasInternas.trim() || null,
        canal: canal || null,
        plataformas,
      })
      const res = await api.retryPendingSync(project.pending_job_id)
      onNotify?.(res.message, res.synced ? 'success' : 'error')
      if (res.synced) {
        clearCurrentDraft()
        onSaved?.(res.project, project.pending_job_id)
      }
    } catch (err) {
      onNotify?.(err.message, 'error')
    } finally {
      setRetrying(false)
    }
  }

  const handleDeletePending = async () => {
    if (!project?.pending_job_id) return
    try {
      await api.deletePendingJob(project.pending_job_id)
      clearCurrentDraft()
      onNotify?.('Borrador temporal eliminado.', 'info')
      if (onDeleted) {
        onDeleted(project.id)
      } else {
        onBack?.(true)
      }
    } catch (err) {
      onNotify?.(err.message, 'error')
    }
  }

  const trimmedDur = isNew ? trimResult?.trimmed_info?.duration : project?.trimmed_duration
  const origDur = isNew ? trimResult?.original_info?.duration : project?.original_duration
  const resolution = isNew
    ? `${trimResult?.trimmed_info?.width}×${trimResult?.trimmed_info?.height}`
    : project?.resolution
  const fps = isNew ? trimResult?.trimmed_info?.fps : project?.fps
  const projectThumb = !isNew ? resolveApiUrl(project?.thumbnail_url) : null
  const canLoadVideo = Boolean(videoStreamUrl || (IS_STANDALONE && project?.video_file_id))

  return (
    <div className="space-y-4">
      {/* Top Action Header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => onBack?.(false)}
          className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-white/10 bg-[#16161A] px-3.5 text-sm font-medium text-zinc-200 transition hover:bg-[#1F1F26]"
        >
          <ArrowLeft className="h-4 w-4" />
          Volver
        </button>

        <div className="flex items-center gap-2">
          <button
            type="button"
            id="open-templates-btn"
            onClick={() => setTemplatesOpen(true)}
            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 text-xs font-semibold text-emerald-300 transition hover:bg-emerald-500/20"
          >
            <BookMarked className="h-4 w-4" />
            <span>Plantillas</span>
          </button>

          <button
            type="button"
            id="export-all-txt-btn"
            onClick={handleExportAllTxt}
            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-white/10 bg-[#16161A] px-3 text-xs font-medium text-zinc-200 transition hover:bg-[#1F1F26]"
          >
            <Download className="h-4 w-4 text-zinc-400" />
            <span>.txt</span>
          </button>
        </div>
      </div>

      {/* Auto-Saved Draft Restored Notice */}
      {restoredDraft && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2.5 text-xs text-emerald-200">
          <span className="font-medium">✓ Borrador recuperado automáticamente (no perdiste tus cambios)</span>
          <button
            type="button"
            onClick={handleDiscardDraft}
            className="rounded-lg border border-white/15 bg-white/10 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-white/20"
          >
            Descartar
          </button>
        </div>
      )}

      {/* Batch Queue Notice */}
      {isNew && batchRemainingCount > 0 && (
        <div className="rounded-2xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-xs font-medium text-emerald-200">
          Cola por lotes activa: al guardar este video pasarás automáticamente al siguiente ({batchRemainingCount}{' '}
          {batchRemainingCount === 1 ? 'video restante' : 'videos restantes'}).
        </div>
      )}

      {/* Pending Sync Retry Alert */}
      {isPending && (
        <div className="rounded-2xl border border-orange-500/35 bg-orange-500/10 p-4 space-y-3">
          <div className="space-y-1">
            <p className="text-sm font-semibold text-orange-100">
              Guardado en caché temporal (pendiente de subir a Google Drive)
            </p>
            {project?.sync_error && (
              <p className="text-xs leading-relaxed text-orange-200/80">{project.sync_error}</p>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              id="retry-sync-btn"
              onClick={handleRetrySync}
              disabled={retrying}
              className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-2 rounded-xl bg-emerald-500 px-4 text-xs font-bold text-[#04140D] transition hover:bg-emerald-400 disabled:opacity-60"
            >
              {retrying ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
              Reintentar sincronización
            </button>
            <button
              type="button"
              onClick={handleDeletePending}
              aria-label="Eliminar borrador local"
              className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl border border-red-500/30 bg-red-500/10 px-3 text-red-200 hover:bg-red-500/20"
            >
              <Trash2 className="h-4 w-4" />
            </button>
          </div>
        </div>
      )}

      {/* STEP 1 OF MODO PUBLICAR: Compact Player + Native Share & Download CTAs */}
      <section className="studio-card space-y-4 p-4">
        <div className="flex items-start gap-3.5">
          <div className="w-[104px] shrink-0 space-y-1.5">
            <div className="relative overflow-hidden rounded-xl border border-white/10 bg-black">
              {videoStreamUrl ? (
                <video
                  src={videoStreamUrl}
                  controls
                  playsInline
                  preload="metadata"
                  className="aspect-[9/16] w-full bg-black object-contain"
                />
              ) : canLoadVideo ? (
                <button
                  type="button"
                  onClick={handleOpenVideoLightbox}
                  disabled={loadingVideo}
                  aria-label="Reproducir video"
                  className="group relative flex aspect-[9/16] w-full items-center justify-center overflow-hidden bg-[#0E0E12]"
                >
                  {projectThumb && (
                    <img
                      src={projectThumb}
                      alt={title || 'Vista previa'}
                      className="h-full w-full object-cover opacity-80 transition group-hover:opacity-95"
                    />
                  )}
                  <span className="absolute flex h-11 w-11 items-center justify-center rounded-full border border-white/25 bg-black/65 text-white backdrop-blur-sm transition group-hover:scale-105 group-hover:bg-emerald-500 group-hover:text-[#04140D]">
                    {loadingVideo ? (
                      <Loader2 className="h-5 w-5 animate-spin" />
                    ) : (
                      <Play className="ml-0.5 h-5 w-5 fill-current" />
                    )}
                  </span>
                </button>
              ) : (
                <div className="flex aspect-[9/16] w-full items-center justify-center text-xs text-zinc-500">
                  9:16
                </div>
              )}
            </div>
            {canLoadVideo && (
              <button
                type="button"
                id="expand-video-btn"
                onClick={handleOpenVideoLightbox}
                disabled={loadingVideo}
                className="inline-flex min-h-[34px] w-full items-center justify-center gap-1 rounded-lg border border-white/10 bg-[#1F1F26] px-2 text-[11px] font-medium text-zinc-200 hover:bg-[#2A2A34] disabled:opacity-60"
              >
                {loadingVideo ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <Maximize2 className="h-3 w-3" />
                )}
                {loadingVideo ? 'Cargando…' : 'Ver grande'}
              </button>
            )}
          </div>

          <div className="min-w-0 flex-1 space-y-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <StatusBadge status={status} pending={isPending} compact />
              <ChannelBadge canal={canal} compact />
            </div>

            <h1 className="line-clamp-2 text-base font-bold leading-snug text-[#F4F4F6]">
              {title || 'Sin título'}
            </h1>

            <p className="font-mono-code text-xs text-zinc-400">
              {trimmedDur != null ? `${Number(trimmedDur).toFixed(2)}s` : '—'}
              {origDur != null ? ` (de ${Number(origDur).toFixed(2)}s)` : ''}
              {resolution ? ` · ${resolution}` : ''}
              {fps ? ` · ${fps} fps` : ''}
            </p>

            {!isNew && project?.created_at && (
              <p className="text-[11px] text-zinc-400">
                Guardado: {formatDateTime(project.created_at)}
                {project?.updated_at &&
                Math.abs(new Date(project.updated_at).getTime() - new Date(project.created_at).getTime()) > 60000
                  ? ` · Editado: ${formatDateTime(project.updated_at)}`
                  : ''}
              </p>
            )}

            {project?.folder_web_view_link && (
              <a
                href={project.folder_web_view_link}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-xs font-medium text-emerald-400 hover:underline"
              >
                Ver carpeta en Drive
                <ExternalLink className="h-3 w-3" />
              </a>
            )}
          </div>
        </div>

        {/* Prominent 1-Tap Share to TikTok/Shorts/Reels + Download to Phone + Edit/Re-trim Video */}
        {!isNew && (
          <div className="space-y-2">
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <button
                type="button"
                id="share-video-native-btn"
                onClick={handleNativeShareVideo}
                disabled={sharing || downloadingVideo}
                className="inline-flex min-h-[50px] w-full items-center justify-center gap-2 rounded-xl bg-emerald-500 px-4 text-sm font-bold text-[#04140D] transition hover:bg-emerald-400 active:scale-[0.99] disabled:opacity-60"
              >
                {sharing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Share2 className="h-4 w-4" />}
                {sharing ? 'Preparando video…' : 'Compartir a redes'}
              </button>

              <button
                type="button"
                id="download-video-mobile-btn"
                onClick={handleDownloadVideoToPhone}
                disabled={downloadingVideo || sharing}
                className="inline-flex min-h-[50px] w-full items-center justify-center gap-2 rounded-xl border border-white/15 bg-[#1F1F26] px-4 text-sm font-semibold text-[#F4F4F6] transition hover:bg-[#2A2A34] active:scale-[0.99] disabled:opacity-60"
              >
                {downloadingVideo ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin text-emerald-400" />
                    Descargando de Drive…
                  </>
                ) : downloadedVideo ? (
                  <>
                    <Check className="h-4 w-4 text-emerald-400 stroke-[2.5]" />
                    Descargando .mp4 ✓
                  </>
                ) : (
                  <>
                    <Smartphone className="h-4 w-4 text-zinc-300" />
                    Descargar al celular (.mp4)
                  </>
                )}
              </button>
            </div>

            {IS_STANDALONE && (
              <button
                type="button"
                id="edit-existing-video-btn"
                onClick={() => setEditVideoOpen(true)}
                disabled={downloadingVideo || sharing}
                className="inline-flex min-h-[46px] w-full items-center justify-center gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 text-xs font-semibold text-emerald-200 transition hover:bg-emerald-500/18 active:scale-[0.99] disabled:opacity-60"
              >
                <Scissors className="h-4 w-4 text-emerald-400" />
                Recortar o cambiar video (sin perder tus textos)
              </button>
            )}
          </div>
        )}
      </section>

      {/* Channel / Brand Selector (Psicología · Ciencia Perruna · Snack Paw) */}
      <section className="studio-card space-y-2.5 p-4">
        <div className="flex items-center justify-between">
          <span className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
            ¿De qué canal es este video?
          </span>
          {canal && (
            <button
              type="button"
              onClick={() => setCanal('')}
              className="text-[11px] font-medium text-zinc-500 hover:text-zinc-300"
            >
              Quitar
            </button>
          )}
        </div>
        <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label="Seleccionar canal">
          {CHANNEL_OPTIONS.map((opt) => {
            const active = canal === opt.id
            return (
              <button
                key={opt.id}
                type="button"
                role="radio"
                aria-checked={active}
                id={`channel-btn-${opt.id.toLowerCase().replace(/\s+/g, '-')}`}
                onClick={() => setCanal(active ? '' : opt.id)}
                className={`inline-flex min-h-[48px] items-center justify-center gap-1 rounded-xl border px-2 py-1.5 text-center text-xs font-semibold leading-tight transition active:scale-[0.97] ${
                  active
                    ? opt.activeBtnClass
                    : 'border-white/10 bg-[#0F0F13] text-zinc-400 hover:border-white/20 hover:text-zinc-200'
                }`}
              >
                {active && <Check className="h-3.5 w-3.5 shrink-0 stroke-[2.5]" />}
                <span>{opt.label}</span>
              </button>
            )
          })}
        </div>
      </section>

      {/* Platform Checklist (TikTok / Shorts / Reels) */}
      <section className="studio-card space-y-2.5 p-4">
        <div className="flex items-center justify-between">
          <span className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
            Redes donde ya se publicó
          </span>
          <span className="font-mono-code text-[11px] text-zinc-400">
            {Object.values(plataformas).filter(Boolean).length}/3 redes
          </span>
        </div>
        <div className="grid grid-cols-3 gap-2">
          {PLATFORMS.map((p) => {
            const active = Boolean(plataformas[p.key])
            return (
              <button
                key={p.key}
                type="button"
                id={`platform-${p.key}-btn`}
                aria-pressed={active}
                onClick={() => togglePlatform(p.key)}
                className={`inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border px-2 text-xs font-semibold transition active:scale-[0.97] ${
                  active
                    ? 'border-emerald-500/50 bg-emerald-500/18 text-emerald-200'
                    : 'border-white/10 bg-[#0F0F13] text-zinc-400 hover:border-white/20 hover:text-zinc-200'
                }`}
              >
                {active && <Check className="h-3.5 w-3.5 text-emerald-400 stroke-[2.5]" />}
                <span>{p.label}</span>
              </button>
            )
          })}
        </div>
      </section>

      {/* Session Copy Progress Bar (Modo Publicar) */}
      {!isNew && (
        <div className="studio-card flex items-center justify-between gap-3 px-4 py-3">
          <div className="min-w-0">
            <p className="text-xs font-semibold text-[#F4F4F6]">Modo Publicar · Rutina rápida</p>
            <p className="text-[11px] text-zinc-400">
              {copiedCount === 3
                ? '¡Listo! Ya copiaste los 3 textos en esta sesión.'
                : `${copiedCount}/3 textos copiados en esta sesión`}
            </p>
          </div>
          <div className="flex items-center gap-1.5">
            {['title', 'description', 'pinned'].map((key) => (
              <span
                key={key}
                className={`h-2.5 w-7 rounded-full transition-colors ${
                  sessionCopied[key] ? 'bg-emerald-400' : 'bg-white/10'
                }`}
              />
            ))}
          </div>
        </div>
      )}

      {/* STEP 2 OF MODO PUBLICAR: The 3 Dark Mode Cards */}
      <MetadataCard
        id="card-title"
        label="Título"
        value={title}
        onChange={setTitle}
        placeholder="Ej. El secreto de Gemini Notebook en 45 segundos"
        downloadFilename="titulo.txt"
        onCopied={onNotify}
        copiedInSession={sessionCopied.title}
        onMarkSessionCopied={() => setSessionCopied((prev) => ({ ...prev, title: true }))}
        defaultEditing={isNew}
      />

      <MetadataCard
        id="card-description"
        label="Descripción"
        value={description}
        onChange={setDescription}
        multiline
        rows={5}
        placeholder={'Escribe tu descripción aquí…\n\nPreserva saltos de línea, emojis ✨ y #hashtags'}
        downloadFilename="descripcion.txt"
        onCopied={onNotify}
        copiedInSession={sessionCopied.description}
        onMarkSessionCopied={() => setSessionCopied((prev) => ({ ...prev, description: true }))}
        defaultEditing={isNew}
      />

      <MetadataCard
        id="card-pinned"
        label="Mensaje fijado"
        value={pinnedMessage}
        onChange={setPinnedMessage}
        multiline
        rows={3}
        placeholder="Ej. 👇 Descarga la guía completa aquí: https://…"
        downloadFilename="mensaje_fijado.txt"
        onCopied={onNotify}
        copiedInSession={sessionCopied.pinned}
        onMarkSessionCopied={() => setSessionCopied((prev) => ({ ...prev, pinned: true }))}
        defaultEditing={isNew}
      />

      {/* Planning Date, Status & Internal Notes */}
      <section className="studio-card space-y-4 p-4 sm:p-5">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label
              htmlFor="planned-date-input"
              className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-zinc-400"
            >
              <Calendar className="h-3.5 w-3.5 text-emerald-400" />
              Fecha planeada (opcional)
            </label>
            <div className="mt-2 flex items-center gap-2">
              <input
                id="planned-date-input"
                type="date"
                value={fechaPlaneada}
                onChange={(e) => setFechaPlaneada(e.target.value)}
                className="min-h-[46px] flex-1 rounded-xl border border-white/10 bg-[#0F0F13] px-3 text-sm text-[#F4F4F6] focus:border-emerald-500/50 focus:outline-none"
              />
              {fechaPlaneada && (
                <button
                  type="button"
                  onClick={() => setFechaPlaneada('')}
                  className="min-h-[46px] rounded-xl border border-white/10 bg-[#1F1F25] px-3 text-xs text-zinc-300 hover:text-white"
                >
                  Limpiar
                </button>
              )}
            </div>
          </div>

          <div>
            <span className="block text-xs font-semibold uppercase tracking-wider text-zinc-400">
              Estado
            </span>
            <div className="mt-2 grid grid-cols-3 gap-1.5" role="radiogroup" aria-label="Estado de publicación">
              {STATUS_OPTIONS.map((opt) => {
                const active = status === opt
                return (
                  <button
                    key={opt}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    onClick={() => setStatus(opt)}
                    className={`min-h-[46px] rounded-xl border px-1.5 py-1.5 text-[11px] font-semibold leading-tight transition ${
                      active
                        ? 'border-emerald-500 bg-emerald-500 text-[#04140D]'
                        : 'border-white/10 bg-[#0F0F13] text-zinc-300 hover:border-white/20 hover:text-white'
                    }`}
                  >
                    {opt === 'Listo para publicar' ? 'Listo' : opt}
                  </button>
                )
              })}
            </div>
          </div>
        </div>

        <div>
          <label
            htmlFor="internal-notes-input"
            className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-zinc-400"
          >
            <StickyNote className="h-3.5 w-3.5 text-zinc-400" />
            Notas internas (opcional)
          </label>
          <textarea
            id="internal-notes-input"
            rows={2}
            value={notasInternas}
            onChange={(e) => setNotasInternas(e.target.value)}
            placeholder="Ej. Subir a las 19:00 en Reels y Shorts con audio tendencia…"
            className="mt-2 w-full resize-y rounded-xl border border-white/10 bg-[#0F0F13] px-3.5 py-2.5 text-sm text-[#F4F4F6] placeholder-zinc-600 focus:border-emerald-500/50 focus:outline-none"
          />
        </div>

        {/* Save Metadata / New Project Button */}
        {(isNew || hasUnsavedChanges) && (
          <button
            type="button"
            id="save-project-btn"
            onClick={handleSave}
            disabled={saving}
            className="inline-flex min-h-[52px] w-full items-center justify-center gap-2 rounded-xl bg-[#F4F4F6] px-5 text-sm font-bold text-[#0B0B0D] transition hover:bg-white active:scale-[0.99] disabled:opacity-60"
          >
            {saving ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                {isNew ? 'Guardando video y metadatos…' : 'Sincronizando cambios…'}
              </>
            ) : isNew && batchRemainingCount > 0 ? (
              <>
                <ArrowRight className="h-4 w-4" />
                Guardar y seguir al próximo ({batchRemainingCount} restantes)
              </>
            ) : isNew ? (
              <>
                <CloudUpload className="h-4 w-4" />
                {driveStatus?.connected
                  ? `Guardar en Repositorio Drive (${driveStatus.root_folder_name}/)`
                  : 'Guardar en Repositorio (caché local)'}
              </>
            ) : (
              <>
                <Save className="h-4 w-4" />
                {isPending ? 'Guardar cambios en caché' : 'Guardar cambios en Drive (sin resubir video)'}
              </>
            )}
          </button>
        )}
      </section>

      {/* STEP 3 OF MODO PUBLICAR: Closing Action ("Marcar como Publicado" / Revert / Delete) */}
      {!isNew && (
        <section className="studio-card space-y-3 p-4 sm:p-5">
          {status === 'Publicado' ? (
            <>
              <div className="flex items-center gap-2.5 text-emerald-300">
                <CheckCircle2 className="h-5 w-5 shrink-0" />
                <div>
                  <p className="text-sm font-semibold">Publicado y archivado</p>
                  <p className="text-xs text-zinc-400">
                    {project?.fecha_publicacion
                      ? `Registrado el ${formatDateTime(project.fecha_publicacion)}`
                      : 'Archivado en la pestaña Publicados'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                id="revert-publish-btn"
                onClick={handleTogglePublish}
                disabled={publishing || deleting}
                className="inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl border border-white/15 bg-[#1F1F26] px-4 text-xs font-semibold text-zinc-200 transition hover:bg-[#282832] disabled:opacity-60"
              >
                {publishing ? <Loader2 className="h-4 w-4 animate-spin" /> : <RotateCcw className="h-4 w-4" />}
                Revertir a "Listo para publicar"
              </button>

              {!confirmDelete ? (
                <button
                  type="button"
                  id="delete-published-btn"
                  onClick={() => setConfirmDelete(true)}
                  disabled={publishing || deleting}
                  className="inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl border border-red-500/30 bg-red-500/10 px-4 text-xs font-semibold text-red-300 transition hover:bg-red-500/20 disabled:opacity-60"
                >
                  <Trash2 className="h-4 w-4" />
                  Eliminar video publicado
                </button>
              ) : (
                <div className="rounded-xl border border-red-500/35 bg-red-500/10 p-3.5 space-y-2.5">
                  <p className="text-xs leading-relaxed text-red-100">
                    {isPending
                      ? '¿Eliminar este video publicado de tu dispositivo? Esta acción liberará espacio y no se puede deshacer.'
                      : '¿Mover este video publicado (carpeta + textos) a la papelera de Google Drive?'}
                  </p>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setConfirmDelete(false)}
                      disabled={deleting}
                      className="min-h-[44px] rounded-xl border border-white/15 bg-[#1F1F26] text-xs font-semibold text-zinc-200 hover:bg-[#2A2A34]"
                    >
                      Cancelar
                    </button>
                    <button
                      type="button"
                      id="confirm-delete-published-btn"
                      disabled={deleting}
                      onClick={async () => {
                        if (!project?.id) return
                        setDeleting(true)
                        try {
                          const res = await api.deleteProject(project.id)
                          clearCurrentDraft()
                          onNotify?.(res.message || 'Video publicado eliminado ✓', 'success')
                          if (onDeleted) {
                            onDeleted(project.id)
                          } else {
                            onBack?.(true)
                          }
                        } catch (err) {
                          onNotify?.(err.message, 'error')
                          setDeleting(false)
                        }
                      }}
                      className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl bg-red-500 text-xs font-bold text-white hover:bg-red-400 disabled:opacity-60"
                    >
                      {deleting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
                      Sí, eliminar
                    </button>
                  </div>
                </div>
              )}
            </>
          ) : (
            <button
              type="button"
              id="mark-published-btn"
              onClick={handleTogglePublish}
              disabled={publishing}
              className="inline-flex min-h-[54px] w-full items-center justify-center gap-2 rounded-xl bg-emerald-500 px-5 text-sm font-bold text-[#04140D] shadow-lg shadow-emerald-950/40 transition hover:bg-emerald-400 active:scale-[0.99] disabled:opacity-60"
            >
              {publishing ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Actualizando estado…
                </>
              ) : (
                <>
                  <CheckCircle2 className="h-5 w-5" />
                  Marcar como Publicado
                </>
              )}
            </button>
          )}
        </section>
      )}

      {/* Templates Modal */}
      <TemplatesModal
        open={templatesOpen}
        onClose={() => setTemplatesOpen(false)}
        onApplyTemplate={handleApplyTemplate}
        onNotify={onNotify}
      />

      {/* Edit / Re-Trim Saved Repository Video Modal */}
      {editVideoOpen && !isNew && project && (
        <EditSavedVideoModal
          project={project}
          onClose={() => setEditVideoOpen(false)}
          onNotify={onNotify}
          onUpdated={(updatedProject) => {
            if (resolvedBlobUrlRef.current?.startsWith('blob:')) {
              URL.revokeObjectURL(resolvedBlobUrlRef.current)
              resolvedBlobUrlRef.current = null
            }
            setResolvedStandaloneUrl(null)
            onSaved?.(updatedProject)
          }}
        />
      )}

      {/* Fullscreen Video Lightbox Modal */}
      {videoLightboxOpen && videoStreamUrl && (
        <div
          className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-black/95 p-4 backdrop-blur-md"
          role="dialog"
          aria-modal="true"
          aria-label="Reproductor en pantalla completa"
        >
          <div className="mb-3 flex w-full max-w-sm items-center justify-between gap-2">
            <p className="truncate text-sm font-semibold text-white">{title || 'Vista previa'}</p>
            <button
              type="button"
              onClick={() => setVideoLightboxOpen(false)}
              aria-label="Cerrar reproductor"
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-white/15 bg-white/10 text-white hover:bg-white/20"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
          <div className="w-full max-w-sm overflow-hidden rounded-2xl border border-white/15 bg-black shadow-2xl">
            <video
              src={videoStreamUrl}
              controls
              autoPlay
              playsInline
              className="aspect-[9/16] max-h-[80vh] w-full bg-black object-contain"
            />
          </div>
        </div>
      )}
    </div>
  )
}
