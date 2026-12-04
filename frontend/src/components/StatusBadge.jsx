import { CloudOff } from 'lucide-react'

export const STATUS_OPTIONS = ['Borrador', 'Listo para publicar', 'Publicado']

// Semantic badges: Gray = Borrador, Amber = Listo para publicar, Emerald = Publicado
const STATUS_STYLE_MAP = {
  Borrador: 'bg-zinc-500/15 text-zinc-300 border-zinc-500/30',
  'Listo para publicar': 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  Publicado: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
}

export function StatusBadge({ status, pending = false, compact = false }) {
  const cls = STATUS_STYLE_MAP[status] || STATUS_STYLE_MAP.Borrador
  return (
    <div className="inline-flex flex-wrap items-center gap-1.5">
      <span
        className={`inline-flex items-center rounded-full border font-semibold tracking-tight ${cls} ${
          compact ? 'px-2.5 py-0.5 text-[11px]' : 'px-3 py-1 text-xs'
        }`}
      >
        {status}
      </span>
      {pending && (
        <span
          className={`inline-flex items-center gap-1 rounded-full border border-orange-500/30 bg-orange-500/12 font-medium text-orange-300 ${
            compact ? 'px-2 py-0.5 text-[11px]' : 'px-2.5 py-1 text-xs'
          }`}
          title="Guardado en caché temporal pendiente de sincronizar con Google Drive"
        >
          <CloudOff className="h-3 w-3" />
          Pendiente Drive
        </span>
      )}
    </div>
  )
}
