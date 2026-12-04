import { CloudOff } from 'lucide-react'

export const STATUS_OPTIONS = ['Borrador', 'Listo para publicar', 'Publicado']

export const CHANNEL_OPTIONS = [
  {
    id: 'Psicología',
    label: 'Psicología',
    badgeClass: 'bg-sky-500/15 text-sky-300 border-sky-500/35',
    activeBtnClass: 'border-sky-400 bg-sky-500/20 text-sky-200',
  },
  {
    id: 'Ciencia Perruna',
    label: 'Ciencia Perruna',
    badgeClass: 'bg-teal-500/15 text-teal-300 border-teal-500/35',
    activeBtnClass: 'border-teal-400 bg-teal-500/20 text-teal-200',
  },
  {
    id: 'Snack Paw',
    label: 'Snack Paw',
    badgeClass: 'bg-orange-500/15 text-orange-300 border-orange-500/35',
    activeBtnClass: 'border-orange-400 bg-orange-500/20 text-orange-200',
  },
]

const CHANNEL_MAP = Object.fromEntries(CHANNEL_OPTIONS.map((c) => [c.id, c]))

// Semantic badges: Gray = Borrador, Amber = Listo para publicar, Emerald = Publicado
const STATUS_STYLE_MAP = {
  Borrador: 'bg-zinc-500/15 text-zinc-300 border-zinc-500/30',
  'Listo para publicar': 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  Publicado: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
}

export function ChannelBadge({ canal, compact = false }) {
  if (!canal) return null
  const cfg = CHANNEL_MAP[canal]
  const cls = cfg ? cfg.badgeClass : 'bg-white/10 text-zinc-200 border-white/20'
  return (
    <span
      className={`inline-flex items-center rounded-full border font-semibold tracking-tight ${cls} ${
        compact ? 'px-2.5 py-0.5 text-[11px]' : 'px-3 py-1 text-xs'
      }`}
    >
      {canal}
    </span>
  )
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
