import { useState } from 'react'
import { BookMarked, Plus, Trash2, X } from 'lucide-react'
import { addTemplate, deleteTemplate, loadTemplates } from '../engine/templatesStore'

export function TemplatesModal({ open, onClose, onApplyTemplate, onNotify }) {
  const [templates, setTemplates] = useState(() => loadTemplates())
  const [creating, setCreating] = useState(false)
  const [name, setName] = useState('')
  const [target, setTarget] = useState('description')
  const [content, setContent] = useState('')

  if (!open) return null

  const handleCreate = (e) => {
    e.preventDefault()
    if (!name.trim() || !content.trim()) {
      onNotify?.('Completa el nombre y el texto de la plantilla.', 'error')
      return
    }
    const updated = addTemplate({ name, target, content })
    setTemplates(updated)
    setName('')
    setContent('')
    setCreating(false)
    onNotify?.('Plantilla guardada ✓', 'success')
  }

  const handleDelete = (id) => {
    const updated = deleteTemplate(id)
    setTemplates(updated)
    onNotify?.('Plantilla eliminada.', 'info')
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/75 p-0 backdrop-blur-sm sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Plantillas de texto"
    >
      <div className="flex max-h-[86vh] w-full max-w-lg flex-col rounded-t-3xl border border-white/10 bg-[#16161A] shadow-2xl sm:rounded-3xl">
        <div className="flex items-center justify-between border-b border-white/[0.08] px-5 py-4">
          <div className="flex items-center gap-2.5">
            <BookMarked className="h-5 w-5 text-emerald-400" />
            <h2 className="text-base font-bold text-[#F4F4F6]">Plantillas rápidas</h2>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setCreating((v) => !v)}
              className="inline-flex min-h-[40px] items-center gap-1 rounded-xl border border-emerald-500/35 bg-emerald-500/12 px-3 text-xs font-semibold text-emerald-300 hover:bg-emerald-500/20"
            >
              <Plus className="h-3.5 w-3.5" />
              Nueva
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Cerrar plantillas"
              className="flex h-10 w-10 items-center justify-center rounded-xl text-zinc-400 hover:bg-white/10 hover:text-white"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        <div className="flex-1 space-y-3 overflow-y-auto p-4">
          {creating && (
            <form
              onSubmit={handleCreate}
              className="space-y-3 rounded-2xl border border-emerald-500/30 bg-[#0F0F13] p-4"
            >
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Nombre (ej. Hashtags Tecnología)"
                className="min-h-[44px] w-full rounded-xl border border-white/10 bg-[#16161A] px-3 text-sm text-[#F4F4F6] placeholder-zinc-500 focus:border-emerald-500/50 focus:outline-none"
              />
              <div className="grid grid-cols-2 gap-2">
                {[
                  { id: 'description', label: 'Para Descripción' },
                  { id: 'pinned_message', label: 'Para Mensaje fijado' },
                ].map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setTarget(opt.id)}
                    className={`min-h-[42px] rounded-xl border text-xs font-semibold ${
                      target === opt.id
                        ? 'border-emerald-500 bg-emerald-500 text-[#04140D]'
                        : 'border-white/10 bg-[#16161A] text-zinc-300'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
              <textarea
                rows={3}
                value={content}
                onChange={(e) => setContent(e.target.value)}
                placeholder={'Escribe tu bloque reutilizable aquí…\nPreserva emojis y #hashtags'}
                className="w-full rounded-xl border border-white/10 bg-[#16161A] px-3 py-2.5 text-sm text-[#F4F4F6] placeholder-zinc-500 focus:border-emerald-500/50 focus:outline-none"
              />
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setCreating(false)}
                  className="min-h-[42px] rounded-xl border border-white/10 px-4 text-xs font-semibold text-zinc-300"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  className="min-h-[42px] rounded-xl bg-emerald-500 px-4 text-xs font-bold text-[#04140D]"
                >
                  Guardar plantilla
                </button>
              </div>
            </form>
          )}

          {templates.length === 0 ? (
            <p className="py-10 text-center text-sm text-zinc-500">
              No tienes plantillas guardadas todavía. Pulsa "+ Nueva" para crear la primera.
            </p>
          ) : (
            templates.map((tpl) => (
              <div
                key={tpl.id}
                className="rounded-2xl border border-white/[0.08] bg-[#111116] p-3.5 space-y-2.5"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="text-sm font-semibold text-[#F4F4F6]">{tpl.name}</p>
                    <span className="mt-0.5 inline-block rounded-md bg-white/[0.06] px-2 py-0.5 text-[10px] font-medium text-zinc-400">
                      {tpl.target === 'pinned_message' ? 'Mensaje fijado' : 'Descripción'}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleDelete(tpl.id)}
                    aria-label={`Eliminar plantilla ${tpl.name}`}
                    className="flex h-9 w-9 items-center justify-center rounded-lg text-zinc-500 hover:bg-red-500/15 hover:text-red-300"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>

                <p className="whitespace-pre-wrap break-words rounded-xl bg-[#0B0B0D] px-3 py-2 text-xs leading-relaxed text-zinc-300">
                  {tpl.content}
                </p>

                <button
                  type="button"
                  onClick={() => {
                    onApplyTemplate(tpl)
                    onClose()
                  }}
                  className="min-h-[44px] w-full rounded-xl bg-emerald-500/15 border border-emerald-500/35 text-xs font-bold text-emerald-300 transition hover:bg-emerald-500/25"
                >
                  Insertar en {tpl.target === 'pinned_message' ? 'Mensaje fijado' : 'Descripción'}
                </button>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  )
}
