import { CheckCircle2, AlertCircle, Info, X } from 'lucide-react'

export function Toast({ toast, onDismiss }) {
  if (!toast) return null

  const styles = {
    success: 'bg-[#16161A]/95 border-emerald-500/35 text-emerald-50',
    error: 'bg-[#16161A]/95 border-red-500/35 text-red-50',
    info: 'bg-[#16161A]/95 border-white/15 text-[#F4F4F6]',
  }

  const Icon = toast.type === 'error' ? AlertCircle : toast.type === 'info' ? Info : CheckCircle2
  const iconColor =
    toast.type === 'error'
      ? 'text-red-400'
      : toast.type === 'info'
        ? 'text-sky-400'
        : 'text-emerald-400'

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed bottom-24 left-1/2 z-50 w-[calc(100%-2rem)] max-w-md -translate-x-1/2 sm:bottom-8"
    >
      <div
        className={`flex items-center gap-3 rounded-2xl border px-4 py-3 shadow-2xl backdrop-blur-md transition-all ${styles[toast.type || 'success']}`}
      >
        <Icon className={`h-5 w-5 shrink-0 ${iconColor}`} />
        <p className="flex-1 text-sm font-medium leading-snug">{toast.message}</p>
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Cerrar notificación"
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-zinc-400 hover:bg-white/10 hover:text-white"
        >
          <X className="h-4 w-4" />
        </button>
      </div>
    </div>
  )
}
