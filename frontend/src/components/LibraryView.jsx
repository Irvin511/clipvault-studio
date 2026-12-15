import { useMemo, useState } from 'react'
import {
  ArrowUpDown,
  CalendarClock,
  Check,
  CheckCircle2,
  CloudOff,
  CloudUpload,
  Film,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react'
import { api, resolveApiUrl } from '../api/client'
import {
  formatBytes,
  formatDateTime,
  formatPlannedDate,
  formatShortDate,
  getCompletenessInfo,
  isPlannedDueOrToday,
} from '../utils/format'
import { CHANNEL_OPTIONS, ChannelBadge, StatusBadge } from './StatusBadge'

const REPOSITORY_FILTERS = [
  { id: 'Todos', label: 'Todos' },
  { id: 'Listo para publicar', label: 'Listos para publicar' },
  { id: 'Borrador', label: 'Borradores' },
  { id: 'Publicado', label: 'Publicados' },
]

const SORT_OPTIONS = [
  { id: 'newest', label: 'Más recientes' },
  { id: 'oldest', label: 'Más antiguos' },
  { id: 'upcoming', label: 'Próximos a publicar' },
]

function SkeletonCards() {
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2" aria-label="Cargando videos">
      {[1, 2, 3, 4].map((idx) => (
        <div key={idx} className="studio-card flex gap-3.5 p-3.5 animate-pulse">
          <div className="h-28 w-16 shrink-0 rounded-xl bg-white/[0.08]" />
          <div className="flex flex-1 flex-col justify-between py-0.5">
            <div className="space-y-2">
              <div className="h-5 w-24 rounded-full bg-white/[0.08]" />
              <div className="h-4 w-4/5 rounded bg-white/[0.10]" />
              <div className="h-3.5 w-3/5 rounded bg-white/[0.06]" />
            </div>
            <div className="flex justify-between pt-2">
              <div className="h-3 w-20 rounded bg-white/[0.06]" />
              <div className="h-3 w-24 rounded bg-white/[0.08]" />
            </div>
          </div>
        </div>
      ))}
    </div>
  )
}

export function LibraryView({
  viewMode = 'repository', // 'repository' | 'published'
  projects,
  loading,
  refreshing = false,
  statusFilter,
  onStatusFilterChange,
  onSelectProject,
  onStartNewClip,
  onRefresh,
  onProjectDeleted,
  onProjectSynced,
  onNotify,
}) {
  const [searchQuery, setSearchQuery] = useState('')
  const [channelFilter, setChannelFilter] = useState('Todos')
  const [sortBy, setSortBy] = useState('newest')
  const [retryingId, setRetryingId] = useState(null)
  const [syncAllProgress, setSyncAllProgress] = useState(null) // null | { current, total }
  const [deleteTarget, setDeleteTarget] = useState(null) // null | { mode: 'single', item } | { mode: 'all', items }
  const [deleting, setDeleting] = useState(false)

  const isPublishedView = viewMode === 'published'
  const pendingProjects = projects.filter((p) => p.source === 'pending_cache')
  const pendingLocalBytes = pendingProjects.reduce((sum, p) => sum + (p.local_size_bytes || 0), 0)

  const displayedProjects = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()

    const filtered = projects.filter((item) => {
      if (isPublishedView) {
        if (item.status !== 'Publicado') return false
      } else if (statusFilter !== 'Todos' && item.status !== statusFilter) {
        return false
      }

      if (channelFilter !== 'Todos' && item.canal !== channelFilter) {
        return false
      }

      if (!q) return true
      const haystack = [
        item.title,
        item.description,
        item.pinned_message,
        item.notas_internas,
        item.canal,
        item.fecha_planeada,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
      return haystack.includes(q)
    })

    return [...filtered].sort((a, b) => {
      if (isPublishedView) {
        const da = a.fecha_publicacion || a.updated_at || a.created_at || ''
        const db = b.fecha_publicacion || b.updated_at || b.created_at || ''
        return db.localeCompare(da)
      }
      if (sortBy === 'oldest') {
        const da = a.created_at || a.updated_at || ''
        const db = b.created_at || b.updated_at || ''
        return da.localeCompare(db)
      }
      if (sortBy === 'upcoming') {
        // Items with a planned date come first sorted ascending (closest upcoming first)
        if (a.fecha_planeada && b.fecha_planeada) {
          return a.fecha_planeada.localeCompare(b.fecha_planeada)
        }
        if (a.fecha_planeada && !b.fecha_planeada) return -1
        if (!a.fecha_planeada && b.fecha_planeada) return 1
        return (b.updated_at || '').localeCompare(a.updated_at || '')
      }
      const da = a.updated_at || a.created_at || ''
      const db = b.updated_at || b.created_at || ''
      return db.localeCompare(da)
    })
  }, [projects, isPublishedView, statusFilter, channelFilter, searchQuery, sortBy])

  const handleQuickRetry = async (e, jobId) => {
    e.stopPropagation()
    setRetryingId(jobId)
    try {
      const res = await api.retryPendingSync(jobId)
      onNotify?.(res.message, res.synced ? 'success' : 'error')
      if (res.synced && res.project && onProjectSynced) {
        onProjectSynced(jobId, res.project)
      } else if (!res.synced && res.project && onProjectSynced) {
        onProjectSynced(jobId, res.project)
      } else {
        await onRefresh?.()
      }
    } catch (err) {
      onNotify?.(err.message, 'error')
    } finally {
      setRetryingId(null)
    }
  }

  const handleSyncAllPending = async () => {
    if (pendingProjects.length === 0 || syncAllProgress) return
    const total = pendingProjects.length
    let syncedCount = 0
    let lastError = null

    for (let i = 0; i < total; i += 1) {
      const item = pendingProjects[i]
      setSyncAllProgress({ current: i + 1, total })
      try {
        const res = await api.retryPendingSync(item.pending_job_id)
        if (res.synced) {
          syncedCount += 1
          if (res.project && onProjectSynced) {
            onProjectSynced(item.pending_job_id, res.project)
          }
        } else {
          lastError = res.error || res.message
        }
      } catch (err) {
        lastError = err.message
      }
    }

    setSyncAllProgress(null)
    if (!onProjectSynced) {
      await onRefresh?.()
    }
    if (syncedCount === total) {
      onNotify?.(`${syncedCount}/${total} videos sincronizados a Google Drive y espacio liberado ✓`, 'success')
    } else if (syncedCount > 0) {
      onNotify?.(`Se sincronizaron ${syncedCount}/${total} videos. Error pendiente: ${lastError}`, 'info')
    } else {
      onNotify?.(lastError || 'No se pudo sincronizar con Google Drive. Conecta Drive primero.', 'error')
    }
  }

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return
    setDeleting(true)
    try {
      const deletedIds = []
      if (deleteTarget.mode === 'single') {
        const res = await api.deleteProject(deleteTarget.item.id)
        deletedIds.push(deleteTarget.item.id)
        onNotify?.(res.message || 'Video publicado eliminado ✓', 'success')
      } else if (deleteTarget.mode === 'all') {
        // Delete in parallel batches of 5 for snappy cleanup
        const items = deleteTarget.items
        for (let i = 0; i < items.length; i += 5) {
          const chunk = items.slice(i, i + 5)
          await Promise.all(
            chunk.map(async (item) => {
              await api.deleteProject(item.id)
              deletedIds.push(item.id)
            })
          )
        }
        onNotify?.(
          `${deletedIds.length} ${deletedIds.length === 1 ? 'video publicado eliminado' : 'videos publicados eliminados'} ✓`,
          'success'
        )
      }
      setDeleteTarget(null)
      if (onProjectDeleted) {
        onProjectDeleted(deletedIds)
      } else {
        await onRefresh?.()
      }
    } catch (err) {
      onNotify?.(err.message, 'error')
    } finally {
      setDeleting(false)
    }
  }

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex items-center justify-between gap-2">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-[#F4F4F6]">
            {isPublishedView ? 'Publicados' : 'Repositorio'}
          </h1>
          <p className="text-xs text-zinc-400">
            {displayedProjects.length}{' '}
            {displayedProjects.length === 1
              ? isPublishedView
                ? 'video publicado'
                : 'video en cola'
              : isPublishedView
                ? 'videos publicados'
                : 'videos en cola'}
          </p>
        </div>

        <div className="flex items-center gap-2">
          {isPublishedView && displayedProjects.length > 0 && (
            <button
              type="button"
              id="clear-all-published-btn"
              onClick={() => setDeleteTarget({ mode: 'all', items: displayedProjects })}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-red-500/30 bg-red-500/10 px-3 text-xs font-semibold text-red-300 transition hover:bg-red-500/20 active:scale-[0.97]"
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>Vaciar</span>
            </button>
          )}

          <button
            type="button"
            onClick={onRefresh}
            aria-label="Actualizar repositorio"
            className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl border border-white/10 bg-[#16161A] text-zinc-300 transition hover:border-white/20 hover:text-white active:scale-[0.97]"
          >
            <RefreshCw className={`h-4 w-4 ${loading || refreshing ? 'animate-spin text-emerald-400' : ''}`} />
          </button>
        </div>
      </div>

      {/* Pending Sync Retry Banner + Storage Meter + Sync All */}
      {!isPublishedView && pendingProjects.length > 0 && (
        <div className="rounded-2xl border border-orange-500/30 bg-orange-500/10 p-4 space-y-3">
          <div className="flex items-start gap-2.5">
            <CloudOff className="mt-0.5 h-5 w-5 shrink-0 text-orange-300" />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold text-orange-100">
                {pendingProjects.length}{' '}
                {pendingProjects.length === 1
                  ? 'video local pendiente de subir a Drive'
                  : 'videos locales pendientes de subir a Drive'}
              </p>
              <p className="text-xs text-orange-200/75">
                {pendingLocalBytes > 0
                  ? `Espacio en dispositivo: ${formatBytes(pendingLocalBytes)} · Se libera al sincronizar.`
                  : 'Protegidos en caché temporal hasta sincronizar con Google Drive.'}
              </p>
            </div>
          </div>

          <button
            type="button"
            id="sync-all-pending-btn"
            onClick={handleSyncAllPending}
            disabled={syncAllProgress !== null || retryingId !== null}
            className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl bg-emerald-500 px-4 text-xs font-bold text-[#04140D] transition hover:bg-emerald-400 disabled:opacity-60"
          >
            {syncAllProgress ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                Sincronizando {syncAllProgress.current} de {syncAllProgress.total} a Drive…
              </>
            ) : (
              <>
                <CloudUpload className="h-4 w-4" />
                {pendingProjects.length === 1
                  ? 'Sincronizar pendiente a Drive'
                  : `Sincronizar todos (${pendingProjects.length}) a Drive`}
              </>
            )}
          </button>
        </div>
      )}

      {/* Search + Sort Controls */}
      <div className="flex flex-col gap-2.5 sm:flex-row">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-500" />
          <input
            id="repository-search-input"
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={
              isPublishedView
                ? 'Buscar en historial publicado…'
                : 'Buscar por título o descripción…'
            }
            aria-label="Buscar videos por título o descripción"
            className="min-h-[46px] w-full rounded-xl border border-white/10 bg-[#16161A] pl-10 pr-10 text-sm text-[#F4F4F6] placeholder-zinc-500 transition focus:border-emerald-500/50 focus:outline-none"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              aria-label="Limpiar búsqueda"
              className="absolute right-1.5 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-lg text-zinc-400 hover:bg-white/10 hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>

        {!isPublishedView && (
          <div className="relative sm:w-48">
            <ArrowUpDown className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-400" />
            <select
              id="repository-sort-select"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value)}
              aria-label="Ordenar repositorio"
              className="min-h-[46px] w-full appearance-none rounded-xl border border-white/10 bg-[#16161A] pl-9 pr-4 text-xs font-medium text-[#F4F4F6] focus:border-emerald-500/50 focus:outline-none"
            >
              {SORT_OPTIONS.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>
        )}
      </div>

      {/* 3 Channel Quick Filter Buttons (Psicología · Ciencia Perruna · Snack Paw) */}
      <div className="flex flex-wrap gap-2" role="tablist" aria-label="Filtrar por canal">
        <button
          type="button"
          role="tab"
          aria-selected={channelFilter === 'Todos'}
          onClick={() => setChannelFilter('Todos')}
          className={`min-h-[42px] rounded-xl border px-3 text-xs font-semibold transition active:scale-[0.98] ${
            channelFilter === 'Todos'
              ? 'border-white/30 bg-white/15 text-white'
              : 'border-white/[0.08] bg-[#16161A] text-zinc-400 hover:border-white/20 hover:text-zinc-200'
          }`}
        >
          Todos los canales
        </button>
        {CHANNEL_OPTIONS.map((ch) => {
          const active = channelFilter === ch.id
          return (
            <button
              key={ch.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setChannelFilter(active ? 'Todos' : ch.id)}
              className={`min-h-[42px] rounded-xl border px-3 text-xs font-semibold transition active:scale-[0.98] ${
                active
                  ? ch.activeBtnClass
                  : 'border-white/[0.08] bg-[#16161A] text-zinc-300 hover:border-white/20 hover:text-white'
              }`}
            >
              {ch.label}
            </button>
          )
        })}
      </div>

      {/* Quick Status Filter Chips (Repositorio) */}
      {!isPublishedView && (
        <div className="flex flex-wrap gap-2" role="tablist" aria-label="Filtrar por estado">
          {REPOSITORY_FILTERS.map((tab) => {
            const active = statusFilter === tab.id
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => onStatusFilterChange(tab.id)}
                className={`min-h-[44px] rounded-xl border px-3 text-xs font-semibold transition active:scale-[0.98] ${
                  active
                    ? 'border-emerald-500 bg-emerald-500 text-[#04140D]'
                    : 'border-white/[0.08] bg-[#16161A] text-zinc-300 hover:border-white/20 hover:text-white'
                }`}
              >
                {tab.label}
              </button>
            )
          })}
        </div>
      )}

      {/* Repository / Published List */}
      {loading && projects.length === 0 ? (
        <SkeletonCards />
      ) : displayedProjects.length === 0 ? (
        <div className="studio-card flex flex-col items-center justify-center gap-4 px-6 py-14 text-center">
          <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-white/[0.06] text-zinc-400">
            {isPublishedView ? <CheckCircle2 className="h-6 w-6 text-emerald-400" /> : <Film className="h-6 w-6" />}
          </div>
          <div className="space-y-1">
            <h2 className="text-base font-semibold text-[#F4F4F6]">
              {searchQuery
                ? `Sin coincidencias para "${searchQuery}"`
                : channelFilter !== 'Todos'
                  ? `Sin videos en "${channelFilter}"`
                  : isPublishedView
                    ? 'Todavía no has marcado videos como publicados'
                    : statusFilter === 'Todos'
                      ? 'Tu repositorio está listo para tu primer clip'
                      : `Sin videos en "${statusFilter}"`}
            </h2>
            <p className="mx-auto max-w-xs text-xs leading-relaxed text-zinc-400">
              {isPublishedView
                ? 'Cuando abras un video del Repositorio y pulses "Marcar como Publicado", aparecerá archivado aquí.'
                : 'Importa un video vertical de Gemini Notebook, recorta la cortinilla y déjalo preparado para publicar otro día.'}
            </p>
          </div>
          {!isPublishedView && !searchQuery && channelFilter === 'Todos' && (
            <button
              type="button"
              onClick={onStartNewClip}
              className="inline-flex min-h-[48px] items-center gap-2 rounded-xl bg-emerald-500 px-5 text-sm font-bold text-[#04140D] hover:bg-emerald-400"
            >
              <Plus className="h-4 w-4" />
              Nuevo Clip
            </button>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {displayedProjects.map((item) => {
            const isPending = item.source === 'pending_cache'
            const thumb = resolveApiUrl(item.thumbnail_url)
            const completeness = getCompletenessInfo(item)
            const plannedLabel = formatPlannedDate(item.fecha_planeada)
            const dueNow = item.status !== 'Publicado' && isPlannedDueOrToday(item.fecha_planeada)

            return (
              <article
                key={item.id}
                onClick={() => onSelectProject(item)}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault()
                    onSelectProject(item)
                  }
                }}
                className="studio-card group flex cursor-pointer items-stretch gap-3.5 p-3.5 transition hover:border-white/20 hover:bg-[#1B1B21] active:scale-[0.99]"
              >
                {/* Vertical 9:16 Thumbnail */}
                <div className="relative h-28 w-16 shrink-0 overflow-hidden rounded-xl border border-white/10 bg-[#0B0B0D]">
                  {thumb ? (
                    <img
                      src={thumb}
                      alt={item.title}
                      loading="lazy"
                      decoding="async"
                      className="h-full w-full object-cover transition duration-300 group-hover:scale-105"
                    />
                  ) : (
                    <div className="flex h-full w-full items-center justify-center text-zinc-600">
                      <Film className="h-5 w-5" />
                    </div>
                  )}
                  {item.trimmed_duration != null && (
                    <span className="font-mono-code absolute bottom-1 right-1 rounded-md bg-black/80 px-1.5 py-0.5 text-[10px] font-semibold text-white">
                      {Number(item.trimmed_duration).toFixed(1)}s
                    </span>
                  )}
                </div>

                {/* Card Body */}
                <div className="flex min-w-0 flex-1 flex-col justify-between">
                  <div className="space-y-1.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <ChannelBadge canal={item.canal} compact />
                      <StatusBadge status={item.status} pending={isPending} compact />
                    </div>
                    <h3 className="line-clamp-2 text-sm font-semibold leading-snug text-[#F4F4F6]">
                      {item.title}
                    </h3>
                  </div>

                  {/* Completeness & Dates */}
                  <div className="mt-2.5 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span
                        className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-medium ${
                          completeness.complete
                            ? 'bg-emerald-500/12 text-emerald-300'
                            : 'bg-white/[0.06] text-zinc-300'
                        }`}
                      >
                        <Sparkles className="h-3 w-3" />
                        {completeness.label}
                      </span>

                      {plannedLabel && item.status !== 'Publicado' && (
                        <span
                          className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-medium ${
                            dueNow
                              ? 'bg-amber-500/20 text-amber-200'
                              : 'bg-sky-500/12 text-sky-300'
                          }`}
                        >
                          <CalendarClock className="h-3 w-3" />
                          Plan: {plannedLabel}
                        </span>
                      )}

                      {item.plataformas &&
                        (item.plataformas.tiktok || item.plataformas.shorts || item.plataformas.reels) && (
                          <span className="inline-flex items-center gap-1 rounded-md bg-emerald-500/10 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
                            <Check className="h-3 w-3" />
                            {[
                              item.plataformas.tiktok && 'TikTok',
                              item.plataformas.shorts && 'Shorts',
                              item.plataformas.reels && 'Reels',
                            ]
                              .filter(Boolean)
                              .join(' · ')}
                          </span>
                        )}
                    </div>

                    <div className="flex items-center justify-between gap-2 text-[11px] text-zinc-500">
                      <span className="truncate">
                        {isPublishedView && item.fecha_publicacion
                          ? `Publicado: ${formatDateTime(item.fecha_publicacion)}`
                          : `Creado: ${formatShortDate(item.created_at)}`}
                      </span>

                      <div className="flex shrink-0 items-center gap-1.5">
                        {isPending && (
                          <button
                            type="button"
                            onClick={(e) => handleQuickRetry(e, item.pending_job_id)}
                            className="inline-flex min-h-[34px] items-center gap-1 rounded-lg bg-orange-500/20 px-2 font-semibold text-orange-200 hover:bg-orange-500/30"
                          >
                            <RefreshCw className="h-3 w-3" />
                            Sync
                          </button>
                        )}

                        {item.status === 'Publicado' && (
                          <button
                            type="button"
                            aria-label={`Eliminar ${item.title}`}
                            title="Eliminar video publicado"
                            onClick={(e) => {
                              e.stopPropagation()
                              setDeleteTarget({ mode: 'single', item })
                            }}
                            className="inline-flex min-h-[36px] min-w-[36px] items-center justify-center rounded-lg border border-red-500/25 bg-red-500/10 text-red-300 transition hover:bg-red-500/25"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              </article>
            )
          })}
        </div>
      )}

      {/* Delete Published Confirmation Modal */}
      {deleteTarget && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/75 p-0 backdrop-blur-sm sm:items-center sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Confirmar eliminación"
        >
          <div className="w-full max-w-sm rounded-t-3xl border border-white/10 bg-[#16161A] p-5 shadow-2xl sm:rounded-3xl space-y-4">
            <div className="space-y-1.5">
              <h2 className="text-base font-bold text-[#F4F4F6]">
                {deleteTarget.mode === 'all'
                  ? `¿Eliminar ${deleteTarget.items.length} videos publicados?`
                  : '¿Eliminar video publicado?'}
              </h2>
              <p className="text-xs leading-relaxed text-zinc-400">
                {deleteTarget.mode === 'all'
                  ? 'Los videos locales se borrarán para liberar espacio en tu dispositivo y los sincronizados en Drive se moverán a la papelera de Google Drive.'
                  : deleteTarget.item.source === 'pending_cache'
                    ? `"${deleteTarget.item.title}" se borrará permanentemente de tu dispositivo para liberar espacio.`
                    : `"${deleteTarget.item.title}" se moverá a la papelera de Google Drive.`}
              </p>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                disabled={deleting}
                onClick={() => setDeleteTarget(null)}
                className="min-h-[48px] rounded-xl border border-white/15 bg-[#1F1F26] text-xs font-semibold text-zinc-200 hover:bg-[#2A2A34]"
              >
                Cancelar
              </button>
              <button
                type="button"
                id="modal-confirm-delete-btn"
                disabled={deleting}
                onClick={handleConfirmDelete}
                className="inline-flex min-h-[48px] items-center justify-center gap-1.5 rounded-xl bg-red-500 text-xs font-bold text-white hover:bg-red-400 disabled:opacity-60"
              >
                {deleting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
                {deleting ? 'Eliminando…' : 'Sí, eliminar'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
