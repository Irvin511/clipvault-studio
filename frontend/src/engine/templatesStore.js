const TEMPLATES_KEY = 'clipvault_text_templates_v1'

const DEFAULT_TEMPLATES = [
  {
    id: 'tpl_desc_cta',
    name: 'CTA + Hashtags IA',
    target: 'description',
    content: '✨ Guarda este video para verlo después y sígueme para más tips.\n\n#IA #NotebookLM #Productividad #Shorts',
  },
  {
    id: 'tpl_pinned_link',
    name: 'Mensaje fijado con recurso',
    target: 'pinned_message',
    content: '👇 Comenta "GUÍA" o entra aquí para ver el recurso completo: https://',
  },
]

export function loadTemplates() {
  try {
    const raw = localStorage.getItem(TEMPLATES_KEY)
    if (!raw) return DEFAULT_TEMPLATES
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed : DEFAULT_TEMPLATES
  } catch {
    return DEFAULT_TEMPLATES
  }
}

export function saveTemplatesList(list) {
  localStorage.setItem(TEMPLATES_KEY, JSON.stringify(list))
  return list
}

export function addTemplate({ name, target, content }) {
  const current = loadTemplates()
  const item = {
    id: `tpl_${Math.random().toString(36).slice(2, 9)}`,
    name: (name || 'Plantilla').trim(),
    target: target === 'pinned_message' ? 'pinned_message' : 'description',
    content: content || '',
  }
  const updated = [item, ...current]
  saveTemplatesList(updated)
  return updated
}

export function deleteTemplate(id) {
  const updated = loadTemplates().filter((t) => t.id !== id)
  saveTemplatesList(updated)
  return updated
}
