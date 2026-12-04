import { useEffect, useState } from 'react'
import { ArrowLeft, Film, Folder, HardDrive, Loader2, X } from 'lucide-react'
import { api } from '../api/client'
import { formatBytes, formatShortDate } from '../utils/format'

export function DriveBrowserModal({ open, onClose, onSelectVideo, driveStatus, onOpenSettings }) {
  const [breadcrumbs, setBreadcrumbs] = useState([{ id: 'root', name: 'Mi unidad' }])
  const [items, setItems] = useState([])
  const [loading, setLoading] = useState(false)
  const [importingId, setImportingId] = useState(null)
  const [error, setError] = useState(null)

  const currentFolder = breadcrumbs[breadcrumbs.length - 1]

  useEffect(() => {
    if (!open || !driveStatus?.connected) return
    let active = true
    setLoading(true)
    setError(null)
    api
      .browseDriveFolder(currentFolder.id)
      .then((res) => {
        if (active) setItems(res.items || [])
      })
      .catch((err) => {
        if (active) setError(err.message)
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [open, currentFolder.id, driveStatus?.connected])

  if (!open) return null

  const handleEnterFolder = (folder) => {
    setBreadcrumbs((prev) => [...prev, { id: folder.id, name: folder.name }])
  }

  const handleBack = () => {
    if (breadcrumbs.length > 1) {
      setBreadcrumbs((prev) => prev.slice(0, -1))
    }
  }

  const handleImport = async (file) => {
    setImportingId(file.id)
    setError(null)
    try {
      const uploaded = await api.importFromDrive(file.id, file.name)
      onSelectVideo(uploaded)
      onClose()
    } catch (err) {
      setError(err.message)
    } finally {
      setImportingId(null)
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/75 p-0 backdrop-blur-sm sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Explorar Google Drive"
    >
      <div className="flex max-h-[88vh] w-full max-w-lg flex-col rounded-t-3xl border border-white/10 bg-[#16161A] shadow-2xl sm:rounded-3xl">
        <div className="flex items-center justify-between border-b border-white/[0.08] px-5 py-4">
          <div className="flex items-center gap-2.5">
            <HardDrive className="h-5 w-5 text-emerald-400" />
            <h2 className="text-base font-semibold text-[#F4F4F6]">Importar desde Google Drive</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar selector de Drive"
            className="flex h-11 w-11 items-center justify-center rounded-xl text-zinc-400 hover:bg-white/10 hover:text-white"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {!driveStatus?.connected ? (
          <div className="space-y-4 p-6">
            <p className="text-sm leading-relaxed text-zinc-300">
              {driveStatus?.configured
                ? 'Conecta tu cuenta de Google Drive para explorar carpetas y seleccionar videos existentes.'
                : 'Las credenciales OAuth 2.0 de Google Drive aún no están configuradas en el backend (.env).'}
            </p>
            <button
              type="button"
              onClick={() => {
                onClose()
                onOpenSettings()
              }}
              className="min-h-[48px] w-full rounded-xl bg-emerald-500 px-4 text-sm font-bold text-[#04140D] transition hover:bg-emerald-400"
            >
              Configurar / Conectar Google Drive
            </button>
          </div>
        ) : (
          <>
            <div className="flex items-center gap-2 border-b border-white/[0.06] px-4 py-2.5">
              <button
                type="button"
                onClick={handleBack}
                disabled={breadcrumbs.length <= 1}
                aria-label="Volver a la carpeta anterior"
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-white/10 bg-[#1E1E24] text-zinc-200 disabled:opacity-40"
              >
                <ArrowLeft className="h-4 w-4" />
              </button>
              <div className="min-w-0 flex-1 truncate text-sm font-medium text-zinc-300">
                {breadcrumbs.map((b) => b.name).join(' / ')}
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-3">
              {error && (
                <div className="mb-3 rounded-xl border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-200">
                  {error}
                </div>
              )}

              {loading ? (
                <div className="space-y-2 py-2" aria-label="Cargando archivos de Google Drive">
                  {[1, 2, 3, 4].map((n) => (
                    <div
                      key={n}
                      className="flex items-center gap-3 rounded-2xl border border-white/[0.06] bg-[#1C1C22] p-3 animate-pulse"
                    >
                      <div className="h-10 w-10 rounded-xl bg-white/10" />
                      <div className="flex-1 space-y-2">
                        <div className="h-3.5 w-3/5 rounded bg-white/10" />
                        <div className="h-2.5 w-2/5 rounded bg-white/[0.06]" />
                      </div>
                    </div>
                  ))}
                </div>
              ) : items.length === 0 ? (
                <div className="py-12 text-center text-sm text-zinc-500">
                  No se encontraron carpetas ni videos (.mp4 / .mov) aquí.
                </div>
              ) : (
                <ul className="space-y-1.5">
                  {items.map((item) => (
                    <li key={item.id}>
                      <button
                        type="button"
                        disabled={importingId !== null}
                        onClick={() => (item.is_folder ? handleEnterFolder(item) : handleImport(item))}
                        className="flex min-h-[56px] w-full items-center gap-3 rounded-2xl border border-transparent bg-[#1B1B21] px-3.5 py-2.5 text-left transition hover:border-white/10 hover:bg-[#23232B] disabled:opacity-60"
                      >
                        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#24242D] text-zinc-200">
                          {importingId === item.id ? (
                            <Loader2 className="h-5 w-5 animate-spin text-emerald-400" />
                          ) : item.is_folder ? (
                            <Folder className="h-5 w-5 text-amber-300" />
                          ) : (
                            <Film className="h-5 w-5 text-emerald-400" />
                          )}
                        </div>
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm font-medium text-[#F4F4F6]">{item.name}</p>
                          <p className="text-xs text-zinc-400">
                            {item.is_folder
                              ? 'Carpeta'
                              : `${formatBytes(item.size_bytes)} · ${formatShortDate(item.modified_time)}`}
                          </p>
                        </div>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  )
}
