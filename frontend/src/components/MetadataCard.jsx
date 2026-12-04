import { useState } from 'react'
import { Check, CheckCircle2, Copy, Download, Pencil } from 'lucide-react'
import { copyTextToClipboard, downloadTextFile } from '../utils/format'

export function MetadataCard({
  id,
  label,
  value,
  onChange,
  placeholder,
  multiline = false,
  rows = 5,
  downloadFilename,
  helperText,
  onCopied,
  copiedInSession = false,
  onMarkSessionCopied,
  defaultEditing = true,
}) {
  const [justCopied, setJustCopied] = useState(false)
  const [justDownloaded, setJustDownloaded] = useState(false)
  const [isEditing, setIsEditing] = useState(defaultEditing)

  const handleCopy = async () => {
    try {
      await copyTextToClipboard(value || '')
      setJustCopied(true)
      onMarkSessionCopied?.()
      onCopied?.('Copiado ✓')
      setTimeout(() => setJustCopied(false), 1800)
    } catch {
      onCopied?.('No se pudo copiar al portapapeles', 'error')
    }
  }

  const handleDownload = () => {
    downloadTextFile(downloadFilename, value || '')
    setJustDownloaded(true)
    onCopied?.(`Descargado ${downloadFilename}`, 'info')
    setTimeout(() => setJustDownloaded(false), 1600)
  }

  const hasContent = Boolean((value || '').trim())

  return (
    <section
      aria-labelledby={`${id}-label`}
      className={`studio-card rounded-2xl p-4 sm:p-5 transition-colors ${
        copiedInSession
          ? 'border-emerald-500/35'
          : 'focus-within:border-white/20'
      }`}
    >
      <div className="mb-3 flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <label
              id={`${id}-label`}
              htmlFor={id}
              className="text-sm font-semibold tracking-tight text-[#F4F4F6]"
            >
              {label}
            </label>
            {copiedInSession && (
              <span
                data-testid={`${id}-session-copied`}
                className="inline-flex items-center gap-1 whitespace-nowrap rounded-full border border-emerald-500/30 bg-emerald-500/12 px-2 py-0.5 text-[11px] font-medium text-emerald-300"
              >
                <CheckCircle2 className="h-3 w-3 shrink-0" />
                Copiado en esta sesión ✓
              </span>
            )}
          </div>
          {helperText && <p className="mt-0.5 text-xs text-zinc-400">{helperText}</p>}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {!defaultEditing && (
            <button
              type="button"
              id={`${id}-edit-btn`}
              onClick={() => setIsEditing((prev) => !prev)}
              title={isEditing ? `Terminar edición de ${label}` : `Editar ${label}`}
              aria-label={isEditing ? `Terminar edición de ${label}` : `Editar ${label}`}
              className={`inline-flex min-h-[44px] min-w-[44px] items-center justify-center gap-1.5 rounded-xl border px-2.5 text-xs font-medium transition active:scale-[0.98] ${
                isEditing
                  ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                  : 'border-white/10 bg-[#1F1F25] text-zinc-300 hover:bg-[#27272F] hover:text-white'
              }`}
            >
              <Pencil className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">{isEditing ? 'Listo' : 'Editar'}</span>
            </button>
          )}

          <button
            type="button"
            id={`${id}-copy-btn`}
            onClick={handleCopy}
            title={`Copiar ${label}`}
            aria-label={`Copiar ${label}`}
            className={`inline-flex min-h-[44px] min-w-[44px] items-center justify-center gap-1.5 rounded-xl border px-3 text-xs font-semibold transition active:scale-[0.98] ${
              justCopied
                ? 'border-emerald-500/45 bg-emerald-500/20 text-emerald-200'
                : 'border-white/10 bg-[#1F1F25] text-[#F4F4F6] hover:border-white/20 hover:bg-[#282830]'
            }`}
          >
            {justCopied ? (
              <>
                <Check className="h-4 w-4 text-emerald-400" />
                <span className="hidden sm:inline">Copiado</span>
              </>
            ) : (
              <>
                <Copy className="h-4 w-4 text-zinc-300" />
                <span className="hidden sm:inline">Copiar</span>
              </>
            )}
          </button>

          <button
            type="button"
            id={`${id}-download-btn`}
            onClick={handleDownload}
            title={`Descargar ${downloadFilename}`}
            aria-label={`Descargar ${label} en texto`}
            className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center gap-1.5 rounded-xl border border-white/10 bg-[#1F1F25] px-3 text-xs font-medium text-zinc-200 transition hover:border-white/20 hover:bg-[#282830] active:scale-[0.98]"
          >
            {justDownloaded ? (
              <Check className="h-4 w-4 text-emerald-400" />
            ) : (
              <Download className="h-4 w-4 text-zinc-300" />
            )}
            <span className="hidden sm:inline">.txt</span>
          </button>
        </div>
      </div>

      {isEditing ? (
        multiline ? (
          <textarea
            id={id}
            rows={rows}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            placeholder={placeholder}
            className="w-full resize-y rounded-xl border border-white/10 bg-[#0F0F13] px-3.5 py-3 text-[15px] leading-relaxed text-[#F4F4F6] placeholder-zinc-600 transition focus:border-emerald-500/50 focus:outline-none"
          />
        ) : (
          <input
            id={id}
            type="text"
            value={value}
            onChange={(e) => onChange(e.target.value)}
            placeholder={placeholder}
            className="min-h-[48px] w-full rounded-xl border border-white/10 bg-[#0F0F13] px-3.5 py-2.5 text-[15px] font-medium text-[#F4F4F6] placeholder-zinc-600 transition focus:border-emerald-500/50 focus:outline-none"
          />
        )
      ) : (
        <div
          id={id}
          onClick={() => setIsEditing(true)}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault()
              setIsEditing(true)
            }
          }}
          className="min-h-[48px] w-full cursor-text rounded-xl border border-white/[0.06] bg-[#0F0F13] px-3.5 py-3 text-[15px] leading-relaxed text-[#F4F4F6] transition hover:border-white/15"
        >
          {hasContent ? (
            <p className="whitespace-pre-wrap break-words">{value}</p>
          ) : (
            <p className="italic text-zinc-500">Sin contenido — toca aquí o pulsa Editar para completar</p>
          )}
        </div>
      )}

      <div className="mt-2 flex items-center justify-between text-[11px] text-zinc-500">
        <span>
          {isEditing
            ? multiline
              ? 'Preserva saltos de línea, emojis y enlaces'
              : 'Usado para nombrar la carpeta en Drive'
            : 'Toca el texto para editar en línea'}
        </span>
        <span className="font-mono-code">{(value || '').length} caracteres</span>
      </div>
    </section>
  )
}
