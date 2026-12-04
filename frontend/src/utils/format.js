export function formatTimecode(seconds) {
  if (seconds == null || Number.isNaN(Number(seconds))) return '00:00.00'
  const safe = Math.max(0, Number(seconds))
  const mins = Math.floor(safe / 60)
  const secs = safe - mins * 60
  return `${String(mins).padStart(2, '0')}:${secs.toFixed(2).padStart(5, '0')}`
}

export function formatBytes(bytes) {
  if (!bytes || bytes <= 0) return '—'
  const units = ['B', 'KB', 'MB', 'GB']
  let val = Number(bytes)
  let idx = 0
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024
    idx += 1
  }
  return `${val.toFixed(val >= 100 || idx === 0 ? 0 : 1)} ${units[idx]}`
}

export function formatShortDate(iso) {
  if (!iso) return 'Sin fecha'
  try {
    const d = new Date(iso)
    return new Intl.DateTimeFormat('es-ES', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    }).format(d)
  } catch {
    return String(iso).slice(0, 10)
  }
}

export function formatPlannedDate(yyyyMmDd) {
  if (!yyyyMmDd) return null
  try {
    const [y, m, d] = String(yyyyMmDd).slice(0, 10).split('-').map(Number)
    if (!y || !m || !d) return yyyyMmDd
    const date = new Date(y, m - 1, d)
    return new Intl.DateTimeFormat('es-ES', {
      day: '2-digit',
      month: 'short',
    }).format(date)
  } catch {
    return yyyyMmDd
  }
}

export function isPlannedDueOrToday(yyyyMmDd) {
  if (!yyyyMmDd) return false
  const today = new Date()
  const localToday = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(
    today.getDate()
  ).padStart(2, '0')}`
  return String(yyyyMmDd).slice(0, 10) <= localToday
}

export function formatDateTime(iso) {
  if (!iso) return null
  try {
    const d = new Date(iso)
    return new Intl.DateTimeFormat('es-ES', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(d)
  } catch {
    return String(iso)
  }
}

export function getCompletenessInfo(project) {
  const hasTitle = Boolean(project?.title?.trim())
  const hasDesc = Boolean(project?.description?.trim())
  const hasPinned = Boolean(project?.pinned_message?.trim())
  const count = [hasTitle, hasDesc, hasPinned].filter(Boolean).length

  if (count === 3) {
    return { count: 3, total: 3, label: '3/3 textos listos', complete: true }
  }
  if (count === 2) {
    if (!hasPinned) return { count: 2, total: 3, label: 'Falta mensaje fijado', complete: false }
    if (!hasDesc) return { count: 2, total: 3, label: 'Falta descripción', complete: false }
    return { count: 2, total: 3, label: 'Falta título', complete: false }
  }
  return { count, total: 3, label: `${count}/3 textos listos`, complete: false }
}

export async function copyTextToClipboard(text) {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text)
    return true
  }
  const ta = document.createElement('textarea')
  ta.value = text
  ta.setAttribute('readonly', '')
  ta.style.position = 'fixed'
  ta.style.opacity = '0'
  document.body.appendChild(ta)
  ta.select()
  document.execCommand('copy')
  document.body.removeChild(ta)
  return true
}

export function downloadTextFile(filename, content) {
  const blob = new Blob([content], { type: 'text/plain;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export function buildCombinedMetadataText({
  title,
  description,
  pinnedMessage,
  status,
  fechaPlaneada,
  notasInternas,
}) {
  const lines = [
    'CLIPVAULT STUDIO — METADATOS',
    `Estado: ${status || 'Borrador'}`,
    `Fecha planeada: ${fechaPlaneada || 'Sin asignar'}`,
    '',
    '=== TÍTULO ===',
    title || '',
    '',
    '=== DESCRIPCIÓN ===',
    description || '',
    '',
    '=== MENSAJE FIJADO ===',
    pinnedMessage || '',
    '',
  ]
  if (notasInternas?.trim()) {
    lines.push('=== NOTAS INTERNAS ===', notasInternas, '')
  }
  return lines.join('\n')
}
