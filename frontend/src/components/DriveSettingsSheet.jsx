import { useEffect, useState } from 'react'
import {
  Check,
  CheckCircle2,
  Copy,
  Database,
  ExternalLink,
  FolderCog,
  HardDrive,
  KeyRound,
  Link2,
  Loader2,
  LogOut,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Terminal,
} from 'lucide-react'
import { api, IS_STANDALONE } from '../api/client'
import {
  getStoredGeminiApiKey,
  setStoredGeminiApiKey,
  verifyGeminiApiKey,
} from '../engine/geminiBatchMatcher'
import { copyTextToClipboard, formatBytes } from '../utils/format'

export function DriveSettingsSheet({ driveStatus, onRefreshStatus, onNotify }) {
  const [rootFolder, setRootFolder] = useState(driveStatus?.root_folder_name || 'ClipVault_Videos')
  const [clientIdInput, setClientIdInput] = useState(driveStatus?.client_id || '')
  const [geminiKeyInput, setGeminiKeyInput] = useState(() => getStoredGeminiApiKey())
  const [geminiKeySaved, setGeminiKeySaved] = useState(() => Boolean(getStoredGeminiApiKey()))
  const [geminiKeyError, setGeminiKeyError] = useState('')
  const [savingGeminiKey, setSavingGeminiKey] = useState(false)
  const [savingFolder, setSavingFolder] = useState(false)
  const [savingClientId, setSavingClientId] = useState(false)
  const [connecting, setConnecting] = useState(false)
  const [copiedOrigin, setCopiedOrigin] = useState(false)
  const [localStorageInfo, setLocalStorageInfo] = useState({ count: 0, totalBytes: 0 })

  useEffect(() => {
    api
      .getLocalStorageSummary()
      .then((info) => setLocalStorageInfo(info))
      .catch(() => {})
  }, [driveStatus])

  useEffect(() => {
    if (driveStatus?.root_folder_name) {
      setRootFolder(driveStatus.root_folder_name)
    }
    if (driveStatus?.client_id !== undefined) {
      setClientIdInput(driveStatus.client_id || '')
    }
  }, [driveStatus?.root_folder_name, driveStatus?.client_id])

  const handleSaveClientId = async (e) => {
    e.preventDefault()
    const clean = clientIdInput.trim()
    if (!clean) {
      onNotify?.('Pega tu Google OAuth Client ID (.apps.googleusercontent.com).', 'error')
      return
    }
    setSavingClientId(true)
    try {
      const res = await api.saveGoogleClientId(clean)
      onNotify?.(res.message || 'Client ID guardado ✓', 'success')
      await onRefreshStatus()
    } catch (err) {
      onNotify?.(err.message, 'error')
    } finally {
      setSavingClientId(false)
    }
  }

  const handleCopyOrigin = async () => {
    const origin = driveStatus?.origin || window.location.origin
    try {
      await copyTextToClipboard(origin)
      setCopiedOrigin(true)
      onNotify?.('Origen copiado ✓', 'success')
      setTimeout(() => setCopiedOrigin(false), 1800)
    } catch {
      onNotify?.('No se pudo copiar el origen.', 'error')
    }
  }

  const handleSaveRootFolder = async (e) => {
    e.preventDefault()
    if (!rootFolder.trim()) return
    setSavingFolder(true)
    try {
      const res = await api.updateRootFolder(rootFolder.trim())
      onNotify?.(res.message, 'success')
      await onRefreshStatus()
    } catch (err) {
      onNotify?.(err.message, 'error')
    } finally {
      setSavingFolder(false)
    }
  }

  const handleConnect = async () => {
    setConnecting(true)
    try {
      if (IS_STANDALONE || driveStatus?.standalone_mode) {
        const res = await api.connectDriveDirect()
        onNotify?.(
          res.user_email
            ? `Google Drive conectado como ${res.user_email} ✓`
            : 'Google Drive conectado ✓',
          'success'
        )
        await onRefreshStatus()
        setConnecting(false)
      } else {
        const { auth_url } = await api.getDriveAuthUrl()
        window.location.href = auth_url
      }
    } catch (err) {
      onNotify?.(err.message, 'error')
      setConnecting(false)
    }
  }

  const handleDisconnect = async () => {
    try {
      await api.disconnectDrive()
      onNotify?.('Cuenta de Google Drive desconectada.', 'info')
      await onRefreshStatus()
    } catch (err) {
      onNotify?.(err.message, 'error')
    }
  }

  const isStandalone = IS_STANDALONE || driveStatus?.standalone_mode
  const currentOrigin = driveStatus?.origin || (typeof window !== 'undefined' ? window.location.origin : '')

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-[#F4F4F6]">Google Drive y Entorno</h1>
          <p className="mt-0.5 text-sm text-zinc-400">
            {isStandalone
              ? 'Conexión directa desde tu celular — sin servidor ni Client Secret.'
              : 'Autenticación OAuth 2.0, carpeta raíz y verificación de FFmpeg.'}
          </p>
        </div>
        <button
          type="button"
          onClick={onRefreshStatus}
          aria-label="Actualizar estado"
          className="flex h-11 w-11 items-center justify-center rounded-xl border border-white/10 bg-[#16161A] text-zinc-300 hover:bg-[#202028]"
        >
          <RefreshCw className="h-4 w-4" />
        </button>
      </div>

      {/* Google Drive OAuth status */}
      <section className="studio-card space-y-4 p-5">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-white/[0.06]">
              <HardDrive className="h-5 w-5 text-emerald-400" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-[#F4F4F6]">Google Drive API v3 (OAuth 2.0)</h2>
              <p className="text-xs text-zinc-400">
                {driveStatus?.connected
                  ? `Conectado como ${driveStatus.user_email || 'cuenta autorizada'}`
                  : driveStatus?.configured
                    ? 'Client ID guardado — listo para conectar con 1 toque'
                    : isStandalone
                      ? 'Pega solo tu Client ID abajo para activar Drive'
                      : 'No configurado — faltan credenciales en .env'}
              </p>
            </div>
          </div>

          {driveStatus?.connected ? (
            <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/12 px-2.5 py-1 text-xs font-medium text-emerald-300">
              <CheckCircle2 className="h-3.5 w-3.5" />
              Activo
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/30 bg-amber-500/12 px-2.5 py-1 text-xs font-medium text-amber-300">
              <ShieldAlert className="h-3.5 w-3.5" />
              {driveStatus?.configured ? 'Sin sesión' : 'Pendiente'}
            </span>
          )}
        </div>

        {/* Standalone Mode: Direct 1-field Client ID input right inside the phone PWA */}
        {isStandalone && (
          <div className="space-y-3 rounded-xl border border-white/[0.08] bg-[#0F0F13] p-4">
            <div className="space-y-1.5">
              <p className="text-xs font-semibold text-emerald-300">
                Paso 1 — Agrega este origen en Google Cloud (Orígenes autorizados de JavaScript):
              </p>
              <div className="flex items-center gap-2">
                <code className="font-mono-code flex-1 truncate rounded-lg border border-white/10 bg-[#16161A] px-3 py-2 text-xs text-zinc-200">
                  {currentOrigin}
                </code>
                <button
                  type="button"
                  onClick={handleCopyOrigin}
                  className="inline-flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-xl border border-white/10 bg-[#1F1F26] px-3 text-xs font-semibold text-zinc-200 hover:bg-[#2A2A34]"
                >
                  {copiedOrigin ? <Check className="h-4 w-4 text-emerald-400" /> : <Copy className="h-4 w-4" />}
                  {copiedOrigin ? 'Copiado' : 'Copiar'}
                </button>
              </div>
            </div>

            <form onSubmit={handleSaveClientId} className="space-y-2 pt-1">
              <label
                htmlFor="standalone-client-id-input"
                className="flex items-center gap-1.5 text-xs font-semibold text-zinc-200"
              >
                <KeyRound className="h-3.5 w-3.5 text-emerald-400" />
                Paso 2 — Pega tu Google OAuth Client ID (no necesitas Secret):
              </label>
              <div className="flex flex-col gap-2 sm:flex-row">
                <input
                  id="standalone-client-id-input"
                  type="text"
                  value={clientIdInput}
                  onChange={(e) => setClientIdInput(e.target.value)}
                  placeholder="286975973599-xxxx.apps.googleusercontent.com"
                  className="font-mono-code min-h-[46px] flex-1 rounded-xl border border-white/10 bg-[#16161A] px-3 text-xs text-[#F4F4F6] placeholder-zinc-600 focus:border-emerald-500/50 focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={savingClientId}
                  className="min-h-[46px] rounded-xl border border-white/15 bg-[#22222A] px-4 text-xs font-bold text-[#F4F4F6] hover:bg-[#2C2C36] disabled:opacity-50"
                >
                  {savingClientId ? 'Guardando…' : 'Guardar ID'}
                </button>
              </div>
            </form>
          </div>
        )}

        {driveStatus?.configured ? (
          <div className="flex flex-col gap-2.5 sm:flex-row">
            {!driveStatus.connected ? (
              <button
                type="button"
                id="connect-drive-btn"
                onClick={handleConnect}
                disabled={connecting}
                className="inline-flex min-h-[50px] flex-1 items-center justify-center gap-2 rounded-xl bg-emerald-500 px-4 text-sm font-bold text-[#04140D] transition hover:bg-emerald-400 disabled:opacity-60"
              >
                <Link2 className="h-4 w-4" />
                {connecting ? 'Abriendo acceso de Google…' : 'Conectar Google Drive'}
              </button>
            ) : (
              <button
                type="button"
                onClick={handleDisconnect}
                className="inline-flex min-h-[48px] flex-1 items-center justify-center gap-2 rounded-xl border border-red-500/30 bg-red-500/10 px-4 text-sm font-medium text-red-200 transition hover:bg-red-500/20"
              >
                <LogOut className="h-4 w-4" />
                Desconectar cuenta
              </button>
            )}
          </div>
        ) : !isStandalone ? (
          <div className="rounded-xl border border-white/[0.08] bg-[#0F0F13] p-4 space-y-2.5">
            <p className="text-xs font-semibold text-amber-300">
              Configuración requerida (sin simulación):
            </p>
            <ol className="space-y-1.5 text-xs leading-relaxed text-zinc-300">
              {(driveStatus?.setup_instructions || []).map((step, i) => (
                <li key={i}>{step}</li>
              ))}
            </ol>
          </div>
        ) : null}
      </section>

      {/* Gemini IA (Modo Lote Inteligente) API Key Card */}
      <section className="studio-card space-y-3.5 p-5">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-emerald-500/12">
              <Sparkles className="h-5 w-5 text-emerald-400" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-[#F4F4F6]">Gemini IA (Modo Lote Inteligente)</h2>
              <p className="text-xs text-zinc-400">
                Empareja automáticamente tus videos (por voz e imágenes) con sus títulos y descripciones.
              </p>
            </div>
          </div>
          <span
            className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-medium ${
              geminiKeySaved
                ? 'border-emerald-500/30 bg-emerald-500/12 text-emerald-300'
                : 'border-white/10 bg-white/[0.05] text-zinc-400'
            }`}
          >
            {geminiKeySaved ? 'Activa' : 'Opcional'}
          </span>
        </div>

        <p className="text-xs leading-relaxed text-zinc-400">
          Crea tu clave gratuita en 30 segundos en{' '}
          <a
            href="https://aistudio.google.com/apikey"
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 font-semibold text-emerald-400 underline"
          >
            aistudio.google.com/apikey
            <ExternalLink className="h-3 w-3" />
          </a>{' '}
          y pégala aquí (se guarda solo en tu dispositivo):
        </p>

        <form
          onSubmit={async (e) => {
            e.preventDefault()
            setGeminiKeyError('')
            const clean = geminiKeyInput.replace(/\s+/g, '')
            setGeminiKeyInput(clean)
            if (!clean) {
              setStoredGeminiApiKey('')
              setGeminiKeySaved(false)
              onNotify?.('API Key de Gemini eliminada de este dispositivo.', 'info')
              return
            }
            setSavingGeminiKey(true)
            try {
              await verifyGeminiApiKey(clean)
              setStoredGeminiApiKey(clean)
              setGeminiKeySaved(true)
              setGeminiKeyError('')
              onNotify?.('Gemini API Key verificada y guardada ✓', 'success')
            } catch (err) {
              const msg = err?.message || 'No se pudo verificar la API Key.'
              setGeminiKeyError(msg)
              onNotify?.(msg, 'error')
            } finally {
              setSavingGeminiKey(false)
            }
          }}
          className="space-y-2.5"
        >
          <div className="flex flex-col gap-2.5 sm:flex-row">
            <input
              type="text"
              value={geminiKeyInput}
              onChange={(e) => {
                setGeminiKeyInput(e.target.value)
                if (geminiKeyError) setGeminiKeyError('')
              }}
              placeholder="AQ.... o AIzaSy..."
              autoComplete="off"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              aria-label="Gemini API Key"
              className="font-mono-code min-h-[48px] flex-1 rounded-xl border border-white/10 bg-[#0F0F13] px-3.5 text-xs text-[#F4F4F6] placeholder-zinc-600 focus:border-emerald-500/50 focus:outline-none"
            />
            <button
              type="submit"
              disabled={savingGeminiKey}
              className="inline-flex min-h-[48px] items-center justify-center gap-1.5 rounded-xl bg-emerald-500 px-4 text-xs font-bold text-[#04140D] transition hover:bg-emerald-400 disabled:opacity-50"
            >
              {savingGeminiKey ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
              {savingGeminiKey ? 'Verificando…' : 'Guardar API Key'}
            </button>
          </div>

          {geminiKeyError && (
            <div className="space-y-2 rounded-xl border border-red-500/35 bg-red-500/10 p-3 text-xs text-red-200">
              <p className="leading-relaxed">{geminiKeyError}</p>
              {geminiKeyInput.replace(/\s+/g, '').length >= 16 &&
                !geminiKeyInput.includes('.apps.googleusercontent.com') && (
                  <button
                    type="button"
                    onClick={() => {
                      const clean = geminiKeyInput.replace(/\s+/g, '')
                      setStoredGeminiApiKey(clean)
                      setGeminiKeySaved(true)
                      setGeminiKeyError('')
                      onNotify?.('API Key guardada localmente ✓', 'info')
                    }}
                    className="inline-flex min-h-[38px] items-center rounded-lg border border-white/15 bg-white/10 px-3 text-[11px] font-semibold text-white hover:bg-white/20"
                  >
                    Guardar de todos modos sin verificar
                  </button>
                )}
            </div>
          )}
        </form>
      </section>

      {/* Root folder configuration */}
      <section className="studio-card p-5">
        <form onSubmit={handleSaveRootFolder} className="space-y-3">
          <div className="flex items-center gap-2.5">
            <FolderCog className="h-5 w-5 text-zinc-300" />
            <h2 className="text-sm font-semibold text-[#F4F4F6]">Carpeta raíz en Google Drive</h2>
          </div>
          <p className="text-xs text-zinc-400">
            Cada video guardado creará una subcarpeta{' '}
            <code className="inline-block whitespace-nowrap rounded bg-white/[0.08] px-1.5 py-0.5 text-zinc-200">
              YYYY-MM-DD_Nombre-del-Video/
            </code>{' '}
            con <code className="text-zinc-300">video_editado.mp4</code>,{' '}
            <code className="text-zinc-300">metadatos.json</code> y{' '}
            <code className="text-zinc-300">metadatos.txt</code>.
          </p>
          <div className="flex flex-col gap-2.5 sm:flex-row">
            <input
              type="text"
              value={rootFolder}
              onChange={(e) => setRootFolder(e.target.value)}
              placeholder="ClipVault_Videos"
              aria-label="Nombre de la carpeta raíz en Google Drive"
              className="min-h-[48px] flex-1 rounded-xl border border-white/10 bg-[#0F0F13] px-3.5 text-sm text-[#F4F4F6] focus:border-emerald-500/50 focus:outline-none"
            />
            <button
              type="submit"
              disabled={savingFolder}
              className="min-h-[48px] rounded-xl border border-white/15 bg-[#22222A] px-5 text-sm font-medium text-[#F4F4F6] transition hover:bg-[#2C2C36] disabled:opacity-50"
            >
              {savingFolder ? 'Guardando…' : 'Guardar carpeta'}
            </button>
          </div>
        </form>
      </section>

      {/* Local Storage Usage Card */}
      {isStandalone && (
        <section className="studio-card space-y-2 p-5">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2.5">
              <Database className="h-5 w-5 text-zinc-300" />
              <h2 className="text-sm font-semibold text-[#F4F4F6]">Espacio local en este dispositivo</h2>
            </div>
            <span className="font-mono-code rounded-full border border-white/10 bg-white/[0.06] px-2.5 py-0.5 text-xs font-semibold text-zinc-200">
              {localStorageInfo.totalBytes > 0 ? formatBytes(localStorageInfo.totalBytes) : '0 B'}
            </span>
          </div>
          <p className="text-xs text-zinc-400">
            {localStorageInfo.count === 0
              ? 'Sin videos pendientes en caché local. Todo está limpio.'
              : `${localStorageInfo.count} ${
                  localStorageInfo.count === 1 ? 'video guardado' : 'videos guardados'
                } en IndexedDB. Al sincronizarlos a Drive se libera este espacio automáticamente.`}
          </p>
        </section>
      )}

      {/* Local FFmpeg Engine Verification */}
      <section className="studio-card space-y-2.5 p-5">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <Terminal className="h-5 w-5 text-zinc-300" />
            <h2 className="text-sm font-semibold text-[#F4F4F6]">Motor de video</h2>
          </div>
          <span
            className={`rounded-full border px-2.5 py-0.5 text-xs font-medium ${
              driveStatus?.ffmpeg_available
                ? 'border-emerald-500/30 bg-emerald-500/12 text-emerald-300'
                : 'border-red-500/30 bg-red-500/12 text-red-300'
            }`}
          >
            {driveStatus?.ffmpeg_available ? 'Operativo' : 'No detectado'}
          </span>
        </div>
        <p className="font-mono-code text-xs text-zinc-400 break-all">
          {driveStatus?.ffmpeg_version || 'Instala FFmpeg en el servidor backend para recortar videos.'}
        </p>
      </section>

      {/* PWA Version & 1-Tap Cache Refresh for Mobile */}
      <div className="flex items-center justify-between gap-2 px-1 pt-1 text-[11px] text-zinc-500">
        <span className="font-mono-code">ClipVault Studio · v19</span>
        <button
          type="button"
          onClick={async () => {
            try {
              if ('caches' in window) {
                const keys = await caches.keys()
                await Promise.all(
                  keys.filter((k) => !k.includes('ffmpeg')).map((k) => caches.delete(k))
                )
              }
              if ('serviceWorker' in navigator) {
                const regs = await navigator.serviceWorker.getRegistrations()
                await Promise.all(regs.map((r) => r.update()))
              }
            } catch {
              // ignore
            }
            window.location.reload()
          }}
          className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-white/10 bg-[#16161A] px-3 text-[11px] font-medium text-zinc-300 hover:bg-[#1F1F26]"
        >
          <RefreshCw className="h-3 w-3" />
          Actualizar app
        </button>
      </div>
    </div>
  )
}
