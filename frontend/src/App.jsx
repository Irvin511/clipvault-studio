import { useCallback, useEffect, useRef, useState } from 'react'
import { CheckCircle2, Download, FolderKanban, Plus } from 'lucide-react'
import { api } from './api/client'
import { BatchAiStudioView } from './components/BatchAiStudioView'
import { DriveBrowserModal } from './components/DriveBrowserModal'
import { DriveSettingsSheet } from './components/DriveSettingsSheet'
import { LibraryView } from './components/LibraryView'
import { ProjectDetailView } from './components/ProjectDetailView'
import { Toast } from './components/Toast'
import { VideoTrimmerView } from './components/VideoTrimmerView'
import { deleteDraft, getDraft } from './engine/localVaultDb'
import { registerPrecomputedVideoBlob } from './engine/localVideoEngine'

const ACTIVE_SESSION_KEY = 'clipvault_active_session_v1'

function readSavedSession() {
  try {
    const raw = localStorage.getItem(ACTIVE_SESSION_KEY)
    return raw ? JSON.parse(raw) : null
  } catch {
    return null
  }
}

function saveActiveSession(session) {
  try {
    if (!session) {
      localStorage.removeItem(ACTIVE_SESSION_KEY)
    } else {
      localStorage.setItem(ACTIVE_SESSION_KEY, JSON.stringify({ ...session, ts: Date.now() }))
    }
  } catch {
    // ignore storage errors
  }
}

export default function App() {
  const initialSessionRef = useRef(readSavedSession())
  const restoredSessionRef = useRef(false)

  const [activeTab, setActiveTab] = useState(() =>
    initialSessionRef.current?.view === 'batch_ai' ? 'batch_ai' : 'repository'
  ) // repository | studio | batch_ai | published | settings
  const [detailState, setDetailState] = useState(null) // { mode: 'create', trimResult } | { mode: 'edit', project }
  const [driveStatus, setDriveStatus] = useState(null)
  const [projects, setProjects] = useState([])
  const [loadingProjects, setLoadingProjects] = useState(true)
  const [refreshingProjects, setRefreshingProjects] = useState(false)
  const [statusFilter, setStatusFilter] = useState('Todos')
  const [driveBrowserOpen, setDriveBrowserOpen] = useState(false)
  const [driveImportedVideo, setDriveImportedVideo] = useState(null)
  const [batchQueue, setBatchQueue] = useState([])
  const [batchTotal, setBatchTotal] = useState(0)
  const [pendingBatchFile, setPendingBatchFile] = useState(null)
  const [toast, setToast] = useState(null)
  const [installPrompt, setInstallPrompt] = useState(null)

  const showToast = useCallback((message, type = 'success') => {
    setToast({ message, type, id: Date.now() })
  }, [])

  useEffect(() => {
    if (!toast) return
    const timer = setTimeout(() => setToast(null), 3200)
    return () => clearTimeout(timer)
  }, [toast])

  // Persist active editing screen so switching apps on Android/Huawei restores exact view
  useEffect(() => {
    if (detailState?.mode === 'edit' && detailState.project?.id) {
      saveActiveSession({ view: 'edit', projectId: detailState.project.id })
    } else if (detailState?.mode === 'create') {
      saveActiveSession({ view: 'create' })
    } else if (activeTab === 'batch_ai') {
      saveActiveSession({ view: 'batch_ai' })
    } else if (restoredSessionRef.current) {
      saveActiveSession(null)
    }
  }, [activeTab, detailState])

  // Restore unfinished single-clip create screen from IndexedDB if Chrome reloaded while switching apps
  useEffect(() => {
    const sess = initialSessionRef.current
    if (!sess) {
      restoredSessionRef.current = true
      return
    }
    if (sess.view === 'batch_ai') {
      restoredSessionRef.current = true
      return
    }
    if (sess.view === 'create') {
      getDraft('single_create_draft')
        .then((draft) => {
          if (draft?.videoBlob && draft?.trimResultMeta) {
            const reg = registerPrecomputedVideoBlob(
              draft.videoBlob,
              draft.originalFilename || draft.trimResultMeta.original_filename,
              draft.trimResultMeta.trimmed_info,
              draft.thumbnailUrl
            )
            setDetailState({
              mode: 'create',
              trimResult: {
                ...draft.trimResultMeta,
                trimmed_video_id: reg.video_id,
                source_video_id: reg.video_id,
                stream_url: reg.stream_url,
                thumbnail_url: reg.thumbnail_url,
              },
            })
          } else {
            saveActiveSession(null)
          }
        })
        .catch(() => saveActiveSession(null))
        .finally(() => {
          restoredSessionRef.current = true
        })
    }
  }, [])

  // Restore open project in Modo Publicar once cached/loaded projects arrive
  useEffect(() => {
    const sess = initialSessionRef.current
    if (restoredSessionRef.current || sess?.view !== 'edit' || !sess.projectId) return
    if (projects.length === 0) {
      if (!loadingProjects) {
        restoredSessionRef.current = true
        saveActiveSession(null)
      }
      return
    }
    const found = projects.find((p) => p.id === sess.projectId)
    if (found) {
      setDetailState({ mode: 'edit', project: found })
    } else if (!loadingProjects) {
      saveActiveSession(null)
    }
    restoredSessionRef.current = true
  }, [projects, loadingProjects])

  const loadDriveStatus = useCallback(async () => {
    try {
      const status = await api.getDriveStatus()
      setDriveStatus(status)
    } catch {
      // Backend might be starting up
    }
  }, [])

  const loadProjects = useCallback(
    async ({ silent = false } = {}) => {
      if (silent) {
        setRefreshingProjects(true)
      } else {
        setLoadingProjects(true)
      }
      try {
        const list = await api.listProjects()
        setProjects(list)
      } catch (err) {
        showToast(err.message, 'error')
      } finally {
        setLoadingProjects(false)
        setRefreshingProjects(false)
      }
    },
    [showToast]
  )

  const upsertProjectInState = useCallback((project, replaceId = null) => {
    if (!project?.id) return
    setProjects((prev) => {
      const next = prev.filter((p) => p.id !== project.id && (!replaceId || p.id !== replaceId))
      next.unshift(project)
      next.sort((a, b) =>
        (b.updated_at || b.created_at || '').localeCompare(a.updated_at || a.created_at || '')
      )
      return next
    })
  }, [])

  const removeProjectsFromState = useCallback((ids) => {
    const idSet = new Set(Array.isArray(ids) ? ids : [ids])
    setProjects((prev) => prev.filter((p) => !idSet.has(p.id)))
  }, [])

  useEffect(() => {
    let active = true
    loadDriveStatus()
    ;(async () => {
      try {
        const cached = await api.getCachedProjects?.()
        if (active && cached?.length > 0) {
          setProjects(cached)
          setLoadingProjects(false)
          await loadProjects({ silent: true })
          return
        }
      } catch {
        // Fall through to normal load
      }
      if (active) {
        await loadProjects({ silent: false })
      }
    })()
    return () => {
      active = false
    }
  }, [loadDriveStatus, loadProjects])

  // Detect OAuth redirect feedback in URL query parameters
  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    if (params.get('drive') === 'connected') {
      showToast('Google Drive conectado correctamente ✓', 'success')
      loadDriveStatus()
      loadProjects({ silent: projects.length > 0 })
      window.history.replaceState({}, '', window.location.pathname)
    } else if (params.get('drive_error')) {
      showToast(`Error de conexión con Drive: ${params.get('drive_error')}`, 'error')
      window.history.replaceState({}, '', window.location.pathname)
    }
  }, [loadDriveStatus, loadProjects, showToast])

  // PWA install prompt support
  useEffect(() => {
    const handler = (e) => {
      e.preventDefault()
      setInstallPrompt(e)
    }
    window.addEventListener('beforeinstallprompt', handler)
    return () => window.removeEventListener('beforeinstallprompt', handler)
  }, [])

  const handleInstallPwa = async () => {
    if (!installPrompt) return
    installPrompt.prompt()
    await installPrompt.userChoice
    setInstallPrompt(null)
  }

  const switchTab = (tab) => {
    if (detailState?.mode === 'create') {
      deleteDraft('single_create_draft')
    }
    setDetailState(null)
    setActiveTab(tab)
    if (tab !== 'batch_ai') {
      saveActiveSession(null)
    }
  }

  const handleDriveVideoSelected = (uploaded) => {
    setDetailState(null)
    setActiveTab('studio')
    setDriveImportedVideo(uploaded)
  }

  const handleStartBatch = (remainingFiles, totalCount) => {
    setBatchQueue(remainingFiles)
    setBatchTotal(totalCount)
  }

  const handleCancelBatch = () => {
    setBatchQueue([])
    setBatchTotal(0)
    setPendingBatchFile(null)
  }

  const handleContinueBatch = (savedProject = null) => {
    if (savedProject) {
      upsertProjectInState(savedProject)
    } else {
      loadProjects({ silent: true })
    }
    if (batchQueue.length > 0) {
      const [next, ...rest] = batchQueue
      setBatchQueue(rest)
      setPendingBatchFile(next)
      setDetailState(null)
      setActiveTab('studio')
    } else {
      setBatchTotal(0)
      setDetailState(null)
      setActiveTab('repository')
    }
  }

  const batchProgress =
    batchTotal > 1
      ? {
          total: batchTotal,
          remaining: batchQueue.length,
          current: Math.min(batchTotal, batchTotal - batchQueue.length),
        }
      : null

  const publishedCount = projects.filter((p) => p.status === 'Publicado').length

  return (
    <div className="min-h-screen bg-[#0B0B0D] text-[#F4F4F6] flex flex-col">
      {/* Sticky Minimal Top Header */}
      <header className="sticky top-0 z-30 border-b border-white/[0.07] bg-[#0B0B0D]/90 backdrop-blur-md">
        <div className="mx-auto flex h-16 max-w-2xl items-center justify-between px-4 md:max-w-4xl lg:max-w-5xl">
          <button
            type="button"
            onClick={() => switchTab('repository')}
            className="flex items-center gap-2.5 text-left"
          >
            <img
              src="./icons/icon-192.png"
              alt="ClipVault Studio"
              className="h-8 w-8 rounded-lg border border-white/10"
            />
            <div>
              <span className="font-display block text-sm font-bold tracking-tight text-[#F4F4F6]">
                ClipVault Studio
              </span>
              <span className="block text-[11px] text-zinc-500">Repositorio 9:16</span>
            </div>
          </button>

          <div className="flex items-center gap-2">
            {installPrompt && (
              <button
                type="button"
                onClick={handleInstallPwa}
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-white/10 bg-[#16161A] px-3 text-xs font-medium text-zinc-200 hover:bg-[#202028]"
              >
                <Download className="h-3.5 w-3.5" />
                Instalar
              </button>
            )}

            <button
              type="button"
              id="header-drive-btn"
              onClick={() => switchTab('settings')}
              className={`inline-flex min-h-[42px] items-center gap-2 rounded-xl border px-3 text-xs font-semibold transition ${
                activeTab === 'settings' && !detailState
                  ? 'border-emerald-500/40 bg-emerald-500/12 text-emerald-300'
                  : 'border-white/10 bg-[#16161A] text-zinc-200 hover:border-white/20'
              }`}
            >
              <span
                className={`h-2 w-2 rounded-full ${
                  driveStatus?.connected
                    ? 'bg-emerald-400'
                    : driveStatus?.configured
                      ? 'bg-amber-400'
                      : 'bg-zinc-500'
                }`}
              />
              <span>{driveStatus?.connected ? 'Drive OK' : 'Drive'}</span>
            </button>
          </div>
        </div>
      </header>

      {/* Main Responsive Content Container */}
      <main className="mx-auto w-full max-w-2xl flex-1 px-4 pb-28 pt-5 md:max-w-4xl lg:max-w-5xl">
        {detailState ? (
          <ProjectDetailView
            mode={detailState.mode}
            trimResult={detailState.trimResult}
            project={detailState.project}
            driveStatus={driveStatus}
            batchRemainingCount={detailState.mode === 'create' ? batchQueue.length : 0}
            onBack={(shouldRefresh) => {
              if (detailState?.mode === 'create') {
                deleteDraft('single_create_draft')
              }
              saveActiveSession(null)
              setDetailState(null)
              if (shouldRefresh) loadProjects({ silent: projects.length > 0 })
            }}
            onSaved={(savedProject, replacedId = null) => {
              if (savedProject) {
                upsertProjectInState(savedProject, replacedId)
              } else {
                loadProjects({ silent: true })
              }
              setBatchTotal(0)
              setDetailState({ mode: 'edit', project: savedProject })
            }}
            onContinueBatch={handleContinueBatch}
            onPublished={(updatedProject) => {
              if (updatedProject) {
                upsertProjectInState(updatedProject)
              } else {
                loadProjects({ silent: true })
              }
              setDetailState(null)
              setActiveTab('published')
            }}
            onDeleted={(deletedId) => {
              if (deletedId) {
                removeProjectsFromState(deletedId)
              } else {
                loadProjects({ silent: true })
              }
              setDetailState(null)
            }}
            onNotify={showToast}
          />
        ) : activeTab === 'repository' ? (
          <LibraryView
            viewMode="repository"
            projects={projects}
            loading={loadingProjects}
            refreshing={refreshingProjects}
            statusFilter={statusFilter}
            onStatusFilterChange={setStatusFilter}
            onSelectProject={(project) => setDetailState({ mode: 'edit', project })}
            onStartNewClip={() => switchTab('studio')}
            onRefresh={() => loadProjects({ silent: projects.length > 0 })}
            onProjectDeleted={removeProjectsFromState}
            onProjectSynced={(oldJobId, syncedProject) => upsertProjectInState(syncedProject, oldJobId)}
            onNotify={showToast}
          />
        ) : activeTab === 'published' ? (
          <LibraryView
            viewMode="published"
            projects={projects}
            loading={loadingProjects}
            refreshing={refreshingProjects}
            statusFilter="Publicado"
            onStatusFilterChange={setStatusFilter}
            onSelectProject={(project) => setDetailState({ mode: 'edit', project })}
            onStartNewClip={() => switchTab('studio')}
            onRefresh={() => loadProjects({ silent: projects.length > 0 })}
            onProjectDeleted={removeProjectsFromState}
            onProjectSynced={(oldJobId, syncedProject) => upsertProjectInState(syncedProject, oldJobId)}
            onNotify={showToast}
          />
        ) : activeTab === 'studio' ? (
          <VideoTrimmerView
            onOpenDriveBrowser={() => setDriveBrowserOpen(true)}
            onOpenBatchAi={() => switchTab('batch_ai')}
            externalVideo={driveImportedVideo}
            onClearExternalVideo={() => setDriveImportedVideo(null)}
            pendingBatchFile={pendingBatchFile}
            onClearPendingBatchFile={() => setPendingBatchFile(null)}
            batchProgress={batchProgress}
            onStartBatch={handleStartBatch}
            onCancelBatch={handleCancelBatch}
            onProceedToMetadata={(trimResult) => setDetailState({ mode: 'create', trimResult })}
            onNotify={showToast}
          />
        ) : activeTab === 'batch_ai' ? (
          <BatchAiStudioView
            driveStatus={driveStatus}
            onBack={() => switchTab('studio')}
            onProjectCreated={(savedProject) => upsertProjectInState(savedProject)}
            onDoneGoRepository={() => switchTab('repository')}
            onNotify={showToast}
          />
        ) : (
          <DriveSettingsSheet
            driveStatus={driveStatus}
            onRefreshStatus={async () => {
              await loadDriveStatus()
              await loadProjects({ silent: projects.length > 0 })
            }}
            onNotify={showToast}
          />
        )}
      </main>

      {/* Mobile-First Fixed 3-Tab Bottom Navigation Bar: Repositorio | + Nuevo | Publicados */}
      <nav
        aria-label="Navegación principal"
        className="pb-safe fixed inset-x-0 bottom-0 z-30 border-t border-white/[0.08] bg-[#101014]/95 backdrop-blur-md"
      >
        <div className="mx-auto grid max-w-2xl grid-cols-3 items-center px-3 pt-1.5 md:max-w-4xl lg:max-w-5xl">
          {/* Tab 1: Repositorio */}
          <button
            type="button"
            id="nav-repository"
            onClick={() => switchTab('repository')}
            className={`flex min-h-[54px] flex-col items-center justify-center gap-1 rounded-2xl transition ${
              !detailState && activeTab === 'repository'
                ? 'text-emerald-400'
                : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <FolderKanban
              className={`h-5 w-5 ${!detailState && activeTab === 'repository' ? 'stroke-[2.3]' : 'stroke-[1.8]'}`}
            />
            <span className="text-[11px] font-semibold">Repositorio</span>
          </button>

          {/* Tab 2: Highlighted Central + Nuevo */}
          <div className="flex justify-center">
            <button
              type="button"
              id="nav-studio"
              onClick={() => switchTab('studio')}
              className={`inline-flex min-h-[46px] min-w-[116px] items-center justify-center gap-1.5 rounded-2xl px-4 text-xs font-bold transition active:scale-[0.97] ${
                !detailState && activeTab === 'studio'
                  ? 'bg-emerald-400 text-[#04140D] shadow-lg shadow-emerald-950/60'
                  : 'bg-emerald-500 text-[#04140D] shadow-md shadow-emerald-950/50 hover:bg-emerald-400'
              }`}
            >
              <Plus className="h-4 w-4 stroke-[2.6]" />
              <span>Nuevo</span>
            </button>
          </div>

          {/* Tab 3: Publicados */}
          <button
            type="button"
            id="nav-published"
            onClick={() => switchTab('published')}
            className={`relative flex min-h-[54px] flex-col items-center justify-center gap-1 rounded-2xl transition ${
              !detailState && activeTab === 'published'
                ? 'text-emerald-400'
                : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <div className="relative">
              <CheckCircle2
                className={`h-5 w-5 ${!detailState && activeTab === 'published' ? 'stroke-[2.3]' : 'stroke-[1.8]'}`}
              />
              {publishedCount > 0 && (
                <span className="font-mono-code absolute -right-3 -top-1.5 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-emerald-500/20 px-1 text-[10px] font-bold text-emerald-300">
                  {publishedCount}
                </span>
              )}
            </div>
            <span className="text-[11px] font-semibold">Publicados</span>
          </button>
        </div>
      </nav>

      {/* Google Drive Folder / Video Browser Modal */}
      <DriveBrowserModal
        open={driveBrowserOpen}
        onClose={() => setDriveBrowserOpen(false)}
        onSelectVideo={handleDriveVideoSelected}
        driveStatus={driveStatus}
        onOpenSettings={() => switchTab('settings')}
      />

      {/* Toast Feedback */}
      <Toast toast={toast} onDismiss={() => setToast(null)} />
    </div>
  )
}
