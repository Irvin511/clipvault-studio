const GEMINI_KEY_STORAGE = 'clipvault_gemini_api_key_v1'
const FALLBACK_GEMINI_MODELS = [
  'gemini-flash-latest',
  'gemini-2.5-flash',
  'gemini-3.0-flash',
  'gemini-2.5-flash-lite',
]
const VALID_CHANNELS = ['Psicología', 'Ciencia Perruna', 'Snack Paw']

let cachedDiscovery = { apiKey: null, models: null, workingModel: null }

export function getStoredGeminiApiKey() {
  try {
    return (localStorage.getItem(GEMINI_KEY_STORAGE) || '').replace(/\s+/g, '')
  } catch {
    return ''
  }
}

export function setStoredGeminiApiKey(apiKey) {
  const clean = String(apiKey || '').replace(/\s+/g, '')
  cachedDiscovery = { apiKey: null, models: null, workingModel: null }
  try {
    if (clean) {
      localStorage.setItem(GEMINI_KEY_STORAGE, clean)
    } else {
      localStorage.removeItem(GEMINI_KEY_STORAGE)
    }
  } catch {
    // ignore storage errors
  }
  return clean
}

export function hasGeminiApiKey() {
  return Boolean(getStoredGeminiApiKey())
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 15000) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    return await fetch(url, { ...options, signal: controller.signal })
  } catch (err) {
    if (err?.name === 'AbortError') {
      throw new Error(
        'Tiempo agotado al conectar con Google Gemini. Revisa tu conexión a internet o desactiva VPN/bloqueadores.'
      )
    }
    throw new Error(
      'No se pudo conectar con Google Gemini desde este dispositivo. Verifica tu conexión a internet.'
    )
  } finally {
    clearTimeout(timer)
  }
}

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer)
  let binary = ''
  const chunkSize = 0x8000
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize)
    binary += String.fromCharCode.apply(null, chunk)
  }
  return btoa(binary)
}

function encodeMonoWav(samples, sampleRate) {
  const numSamples = samples.length
  const buffer = new ArrayBuffer(44 + numSamples * 2)
  const view = new DataView(buffer)

  const writeStr = (offset, str) => {
    for (let i = 0; i < str.length; i += 1) {
      view.setUint8(offset + i, str.charCodeAt(i))
    }
  }

  writeStr(0, 'RIFF')
  view.setUint32(4, 36 + numSamples * 2, true)
  writeStr(8, 'WAVE')
  writeStr(12, 'fmt ')
  view.setUint32(16, 16, true) // PCM chunk size
  view.setUint16(20, 1, true) // PCM format
  view.setUint16(22, 1, true) // mono
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  writeStr(36, 'data')
  view.setUint32(40, numSamples * 2, true)

  let offset = 44
  for (let i = 0; i < numSamples; i += 1) {
    const s = Math.max(-1, Math.min(1, samples[i]))
    view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true)
    offset += 2
  }
  return buffer
}

/**
 * Extracts a compact 8 kHz mono WAV clip of the first N seconds of speech directly in browser RAM.
 * Falls back gracefully to null if the video has no audio track or unsupported codec.
 */
async function extractCompactAudioBase64(blob, maxSeconds = 14) {
  if (!blob) return null
  const AudioCtx = window.AudioContext || window.webkitAudioContext
  const OfflineCtx = window.OfflineAudioContext || window.webkitOfflineAudioContext
  if (!AudioCtx || !OfflineCtx) return null

  let ctx = null
  try {
    const rawBuffer = await blob.arrayBuffer()
    ctx = new AudioCtx()
    const decoded = await ctx.decodeAudioData(rawBuffer)
    const clipSec = Math.min(maxSeconds, decoded.duration || 0)
    if (clipSec < 0.4) return null

    const targetRate = 8000
    const targetLength = Math.max(1, Math.floor(clipSec * targetRate))
    const offline = new OfflineCtx(1, targetLength, targetRate)
    const src = offline.createBufferSource()
    src.buffer = decoded
    src.connect(offline.destination)
    src.start(0, 0, clipSec)

    const rendered = await offline.startRendering()
    const monoSamples = rendered.getChannelData(0)

    // Skip completely silent tracks
    let energy = 0
    for (let i = 0; i < monoSamples.length; i += 16) {
      energy += Math.abs(monoSamples[i])
    }
    if (energy < 0.01) return null

    const wavBuffer = encodeMonoWav(monoSamples, targetRate)
    return arrayBufferToBase64(wavBuffer)
  } catch {
    return null
  } finally {
    if (ctx && typeof ctx.close === 'function') {
      ctx.close().catch(() => {})
    }
  }
}

function seekVideoElement(video, timeSeconds) {
  return new Promise((resolve) => {
    const clamped = Math.max(0, Math.min(Math.max(0, (video.duration || 0) - 0.02), timeSeconds))
    const timer = setTimeout(() => {
      cleanup()
      resolve()
    }, 2500)
    const onDone = () => {
      cleanup()
      resolve()
    }
    const cleanup = () => {
      clearTimeout(timer)
      video.removeEventListener('seeked', onDone)
      video.removeEventListener('error', onDone)
    }
    if (Math.abs((video.currentTime || 0) - clamped) < 0.02 && video.readyState >= 2) {
      cleanup()
      resolve()
      return
    }
    video.addEventListener('seeked', onDone, { once: true })
    video.addEventListener('error', onDone, { once: true })
    video.currentTime = clamped
  })
}

function disposeOffscreenVideo(video) {
  if (!video) return
  try {
    video.pause()
    video.removeAttribute('src')
    video.load()
  } catch {
    // ignore
  }
}

function loadOffscreenVideoOnce(url) {
  return new Promise((resolve, reject) => {
    const video = document.createElement('video')
    video.muted = true
    video.playsInline = true
    video.preload = 'auto'
    video.src = url

    const timer = setTimeout(() => {
      cleanup()
      disposeOffscreenVideo(video)
      reject(new Error('Tiempo agotado al leer el video.'))
    }, 15000)
    const onLoaded = () => {
      cleanup()
      resolve(video)
    }
    const onError = () => {
      cleanup()
      disposeOffscreenVideo(video)
      reject(new Error('No se pudo abrir el video para extraer capturas.'))
    }
    const cleanup = () => {
      clearTimeout(timer)
      video.removeEventListener('loadeddata', onLoaded)
      video.removeEventListener('canplay', onLoaded)
      video.removeEventListener('error', onError)
    }
    video.addEventListener('loadeddata', onLoaded, { once: true })
    video.addEventListener('canplay', onLoaded, { once: true })
    video.addEventListener('error', onError, { once: true })
    video.load()
  })
}

async function loadOffscreenVideo(url) {
  try {
    return await loadOffscreenVideoOnce(url)
  } catch (err) {
    await new Promise((r) => setTimeout(r, 220))
    return loadOffscreenVideoOnce(url).catch(() => {
      throw err
    })
  }
}

function drawVideoToJpegDataUrl(video, maxHeight = 360, quality = 0.65) {
  const vw = video.videoWidth || 360
  const vh = video.videoHeight || 640
  const scale = Math.min(1, maxHeight / Math.max(vh, 1))
  const cw = Math.max(1, Math.round(vw * scale))
  const ch = Math.max(1, Math.round(vh * scale))
  const canvas = document.createElement('canvas')
  canvas.width = cw
  canvas.height = ch
  const ctx = canvas.getContext('2d')
  ctx.drawImage(video, 0, 0, cw, ch)
  return canvas.toDataURL('image/jpeg', quality)
}

/**
 * Captures a single JPEG preview frame at a specific timestamp (used to visually verify
 * the exact final frame right before the cut so no white outro flash remains).
 */
export async function capturePreviewFrameAtTime(objectUrl, timeSeconds) {
  if (!objectUrl) return null
  const video = await loadOffscreenVideo(objectUrl)
  try {
    const target = Math.max(0.05, Math.min(Math.max(0.05, (video.duration || 1) - 0.05), timeSeconds))
    await seekVideoElement(video, target)
    return drawVideoToJpegDataUrl(video, 320, 0.72)
  } finally {
    disposeOffscreenVideo(video)
  }
}

/**
 * Extracts a single compact 8kHz mono WAV voice clip on demand (used for voice-rescue of doubtful videos).
 */
export async function extractSingleVideoAudioBase64(blob, maxSeconds = 8) {
  return extractCompactAudioBase64(blob, maxSeconds)
}

/**
 * Extracts visual keyframes (slides/photos/on-screen text), the exact final cut-frame preview,
 * AND optionally a compact 8kHz mono WAV voice sample for Gemini multimodal matching.
 */
export async function extractVideoMultimodalEvidence(blob, objectUrl, cutTime, duration, options = {}) {
  const includeAudio = options.includeAudio ?? true
  const maxAudioSeconds = options.maxAudioSeconds ?? 8
  const frameCount = options.frameCount ?? 3
  const effectiveDur = Math.max(0.5, Math.min(cutTime || duration || 1, duration || 1))

  const [audioBase64, visual] = await Promise.all([
    includeAudio ? extractCompactAudioBase64(blob, maxAudioSeconds) : Promise.resolve(null),
    (async () => {
      const video = await loadOffscreenVideo(objectUrl)
      try {
        const fractions =
          frameCount <= 2
            ? [0.24, 0.72]
            : frameCount === 3
              ? [0.14, 0.48, 0.8]
              : [0.12, 0.36, 0.62, 0.84]
        const framesBase64 = []
        for (const frac of fractions) {
          const t = Math.max(0.1, Math.min(effectiveDur - 0.1, effectiveDur * frac))
          await seekVideoElement(video, t)
          const dataUrl = drawVideoToJpegDataUrl(video, 260, 0.55)
          framesBase64.push(dataUrl.split(',')[1])
        }
        // Also capture the exact final frame just before cutTime to verify zero white flash
        const lastFrameTime = Math.max(0.05, effectiveDur - 0.06)
        await seekVideoElement(video, lastFrameTime)
        const cutFrameDataUrl = drawVideoToJpegDataUrl(video, 320, 0.72)
        return { framesBase64, cutFrameDataUrl }
      } finally {
        disposeOffscreenVideo(video)
      }
    })(),
  ])

  return {
    framesBase64: visual.framesBase64,
    cutFrameDataUrl: visual.cutFrameDataUrl,
    audioBase64,
  }
}

function parseJsonResponseText(text) {
  const cleaned = (text || '')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim()
  try {
    return JSON.parse(cleaned)
  } catch {
    // Extract the outermost JSON object or array if the model added prose around it
    const firstBrace = cleaned.indexOf('{')
    const lastBrace = cleaned.lastIndexOf('}')
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      return JSON.parse(cleaned.slice(firstBrace, lastBrace + 1))
    }
    const firstBracket = cleaned.indexOf('[')
    const lastBracket = cleaned.lastIndexOf(']')
    if (firstBracket !== -1 && lastBracket > firstBracket) {
      return JSON.parse(cleaned.slice(firstBracket, lastBracket + 1))
    }
    throw new Error('Gemini devolvió un formato inesperado. Intenta de nuevo.')
  }
}

function sanitizeGeminiParts(parts) {
  const clean = []
  for (const part of Array.isArray(parts) ? parts : []) {
    if (!part || typeof part !== 'object') continue
    if (typeof part.text === 'string') {
      if (part.text.length > 0) clean.push({ text: part.text })
    } else if (part.inlineData && typeof part.inlineData === 'object') {
      const mime = String(part.inlineData.mimeType || '').trim()
      const data = String(part.inlineData.data || '').replace(/\s+/g, '')
      // Guard against empty/corrupted canvas data URLs ("data:,") which cause 400 INVALID_ARGUMENT
      if (mime && data.length >= 64) {
        clean.push({ inlineData: { mimeType: mime, data } })
      }
    }
  }
  return clean.length > 0 ? clean : [{ text: 'Responde en JSON válido.' }]
}

function scoreGeminiModelId(id) {
  const lower = id.toLowerCase()
  // Exclude non-general or specialized models
  if (
    /embedding|tts|image|imagen|veo|aqa|robotics|computer-use|deep-research|learnlm|gemma|live|native-audio|thinking/.test(
      lower
    )
  ) {
    return -1
  }
  if (!lower.startsWith('gemini-')) return -1

  let score = 0
  if (lower === 'gemini-flash-latest') {
    score += 950
  }
  if (lower.includes('flash')) score += 500
  else if (lower.includes('pro')) score += 200

  // Prefer newest version number (e.g. gemini-3.8-flash > gemini-3.0-flash > gemini-2.5-flash)
  const verMatch = lower.match(/gemini-(\d+)(?:\.(\d+))?/)
  if (verMatch) {
    const major = Number(verMatch[1]) || 0
    const minor = Number(verMatch[2]) || 0
    score += major * 100 + minor * 10
  }

  // Prefer standard flash over lite, and stable over preview/exp/dated snapshots
  if (lower.includes('lite')) score -= 35
  if (lower.includes('preview') || lower.includes('exp')) score -= 18
  if (/-\d{3}$|-\d{2}-\d{4}/.test(lower)) score -= 8

  return score
}

async function discoverAvailableGeminiModels(apiKey) {
  if (cachedDiscovery.apiKey === apiKey && cachedDiscovery.models?.length) {
    if (cachedDiscovery.workingModel) {
      return [
        cachedDiscovery.workingModel,
        ...cachedDiscovery.models.filter((m) => m !== cachedDiscovery.workingModel),
      ]
    }
    return cachedDiscovery.models
  }

  try {
    const res = await fetchWithTimeout(
      `https://generativelanguage.googleapis.com/v1beta/models?pageSize=100&key=${encodeURIComponent(apiKey)}`,
      {},
      25000
    )
    if (!res.ok) {
      let apiMsg = ''
      try {
        const errJson = await res.json()
        apiMsg = errJson?.error?.message || ''
      } catch {
        // ignore
      }
      if (res.status === 400 && /API key/i.test(apiMsg)) {
        throw new Error('Tu Gemini API Key no es válida. Revísala en aistudio.google.com/apikey.')
      }
      if (res.status === 403) {
        throw new Error('Acceso denegado a Gemini API. Verifica que tu API Key esté activa.')
      }
      return FALLBACK_GEMINI_MODELS
    }

    const data = await res.json()
    const ranked = (data.models || [])
      .filter((m) => Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes('generateContent'))
      .map((m) => String(m.name || '').replace(/^models\//, ''))
      .map((id) => ({ id, score: scoreGeminiModelId(id) }))
      .filter((entry) => entry.score > 0)
      .sort((a, b) => b.score - a.score)
      .map((entry) => entry.id)

    const merged = [...new Set([...ranked, ...FALLBACK_GEMINI_MODELS])]
    cachedDiscovery = { apiKey, models: merged, workingModel: null }
    return merged
  } catch (err) {
    if (err instanceof Error && /API Key|Acceso denegado|Tiempo agotado|conectar con Google Gemini/.test(err.message)) {
      throw err
    }
    return FALLBACK_GEMINI_MODELS
  }
}

async function callGeminiJson(parts, apiKeyOverride = null, { onStatus, timeoutMs = 120000 } = {}) {
  const apiKey = String(apiKeyOverride || getStoredGeminiApiKey()).replace(/\s+/g, '')
  if (!apiKey) {
    throw new Error('Primero guarda tu API Key gratuita de Google AI Studio (Gemini).')
  }

  const safeParts = sanitizeGeminiParts(parts)
  const candidateModels = (await discoverAvailableGeminiModels(apiKey)).slice(0, 6)
  let lastError = null

  const readApiErrorMessage = async (res) => {
    try {
      const errJson = await res.json()
      return errJson?.error?.message || ''
    } catch {
      return ''
    }
  }

  // Allow 1 automatic backoff round if every candidate hits 429 RPM limit during huge batches
  for (let round = 0; round < 2; round += 1) {
    let sawRateLimit = false
    for (const model of candidateModels) {
      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
        model
      )}:generateContent?key=${encodeURIComponent(apiKey)}`

      const postRequest = ({ disableThinking = true, jsonMime = true } = {}) => {
        const generationConfig = {
          temperature: 0.1,
        }
        if (jsonMime) {
          generationConfig.responseMimeType = 'application/json'
        }
        if (disableThinking) {
          generationConfig.thinkingConfig = { thinkingBudget: 0 }
        }
        return fetchWithTimeout(
          endpoint,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              contents: [{ role: 'user', parts: safeParts }],
              generationConfig,
            }),
          },
          timeoutMs
        )
      }

      // Ladder: 1) fast no-thinking JSON -> 2) default thinking JSON -> 3) minimal config (fixes 400 INVALID_ARGUMENT on newer/older models!)
      let res = await postRequest({ disableThinking: true, jsonMime: true })
      let apiMsg = ''
      if (!res.ok) {
        apiMsg = await readApiErrorMessage(res)
        if (res.status === 400 && /API key/i.test(apiMsg)) {
          throw new Error('Tu Gemini API Key no es válida. Revísala en aistudio.google.com/apikey.')
        }
        if (res.status === 400) {
          res = await postRequest({ disableThinking: false, jsonMime: true })
          apiMsg = res.ok ? '' : await readApiErrorMessage(res)
        }
        if (!res.ok && res.status === 400 && !/API key/i.test(apiMsg)) {
          res = await postRequest({ disableThinking: false, jsonMime: false })
          apiMsg = res.ok ? '' : await readApiErrorMessage(res)
        }
      }

      if (!res.ok) {
        let msg = `Error de Gemini API (${res.status})`
        if (res.status === 400 && /API key/i.test(apiMsg)) {
          throw new Error('Tu Gemini API Key no es válida. Revísala en aistudio.google.com/apikey.')
        }
        if (res.status === 403) {
          throw new Error('Acceso denegado a Gemini API. Verifica que tu API Key esté activa.')
        }
        if (res.status === 429) {
          sawRateLimit = true
          lastError = new Error(
            'Límite temporal de peticiones de Gemini alcanzado. Espera 30 segundos y reintenta.'
          )
          // Try next available model (e.g. flash-lite) before waiting!
          continue
        }
        if (apiMsg) msg = apiMsg
        lastError = new Error(msg)

        // Try next discovered model on 400 (model-specific invalid argument), 404, 503, or deprecated models
        if (
          res.status === 400 ||
          res.status === 404 ||
          res.status === 503 ||
          /no longer available|not found|not supported|deprecated|invalid argument/i.test(apiMsg)
        ) {
          continue
        }
        throw lastError
      }

      const data = await res.json()
      const rawText = data?.candidates?.[0]?.content?.parts
        ?.map((p) => p.text || '')
        .join('')
        .trim()
      if (!rawText) {
        lastError = new Error('Gemini devolvió una respuesta vacía. Intenta de nuevo.')
        continue
      }
      if (cachedDiscovery.apiKey === apiKey) {
        cachedDiscovery.workingModel = model
      }
      return parseJsonResponseText(rawText)
    }

    if (sawRateLimit && round === 0) {
      onStatus?.('Pausa breve de 10 s por límite por minuto de Gemini (lote grande)…')
      await new Promise((r) => setTimeout(r, 10000))
      continue
    }
    break
  }

  throw lastError || new Error('No se pudo conectar con los modelos de Gemini.')
}

/**
 * Verifies a Gemini API key in a single fast (~250ms) request to /v1beta/models
 * without spending generateContent quota or risking 429 stalls on mobile.
 */
export async function verifyGeminiApiKey(apiKey) {
  const clean = String(apiKey || '').replace(/\s+/g, '')
  if (!clean) {
    throw new Error('Pega tu Gemini API Key primero.')
  }
  if (clean.includes('.apps.googleusercontent.com')) {
    throw new Error(
      'Pegaste el OAuth Client ID de Google Drive. Aquí va tu API Key de Google AI Studio (empieza con "AQ." o "AIza...").'
    )
  }
  if (clean.length < 16) {
    throw new Error(
      'La API Key parece incompleta (es demasiado corta). Cópiala completa desde aistudio.google.com/apikey.'
    )
  }

  const res = await fetchWithTimeout(
    `https://generativelanguage.googleapis.com/v1beta/models?pageSize=50&key=${encodeURIComponent(clean)}`,
    {},
    25000
  )

  if (!res.ok) {
    let apiMsg = ''
    try {
      const errJson = await res.json()
      apiMsg = errJson?.error?.message || ''
    } catch {
      // ignore
    }
    if (res.status === 400 || res.status === 403) {
      throw new Error(
        apiMsg
          ? `Google rechazó la API Key: ${apiMsg}`
          : 'Tu Gemini API Key no es válida o fue revocada. Genera una nueva en aistudio.google.com/apikey.'
      )
    }
    throw new Error(`Error al verificar con Google Gemini (HTTP ${res.status}).`)
  }

  const data = await res.json()
  const ranked = (data.models || [])
    .filter(
      (m) =>
        Array.isArray(m.supportedGenerationMethods) &&
        m.supportedGenerationMethods.includes('generateContent')
    )
    .map((m) => String(m.name || '').replace(/^models\//, ''))
    .map((id) => ({ id, score: scoreGeminiModelId(id) }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score)
    .map((entry) => entry.id)

  if (!ranked.length) {
    throw new Error('La API Key respondió, pero no tiene modelos Gemini activos.')
  }

  cachedDiscovery = {
    apiKey: clean,
    models: [...new Set([...ranked, ...FALLBACK_GEMINI_MODELS])],
    workingModel: ranked[0],
  }
  return true
}

function normalizeChannel(raw) {
  if (!raw || typeof raw !== 'string') return ''
  const norm = raw
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
  if (norm.includes('psicolog')) return 'Psicología'
  if (norm.includes('ciencia') || norm.includes('perrun')) return 'Ciencia Perruna'
  if (norm.includes('snack') || norm.includes('paw')) return 'Snack Paw'
  return VALID_CHANNELS.includes(raw) ? raw : ''
}

/**
 * Step 1: Splits a raw pasted text block (with multiple Title + Description + Pinned Message sets)
 * into clean structured metadata packs while preserving emojis, hashtags, links, and line breaks verbatim.
 */
export async function parseBulkMetadataText(rawText, expectedVideoCount = 0) {
  const trimmed = (rawText || '').trim()
  if (!trimmed) return []

  const prompt = `Eres un asistente que separa bloques de textos de publicación para videos verticales (TikTok / Shorts / Reels).
El usuario pegó textos correspondientes a aproximadamente ${expectedVideoCount || 'varios'} videos. Cada bloque suele traer Título, Descripción y Mensaje fijado (o comentario fijado), aunque a veces puede traer solo algunos campos o venir numerado/separado con guiones o saltos de línea.

REGLAS CRÍTICAS:
1. Separa cada video en un objeto del arreglo "packs".
2. COPIA EL TEXTO EXACTO DEL USUARIO: conserva TODOS los emojis, #hashtags, enlaces, signos y saltos de línea. NO resumas, NO corrijas ni reescribas su contenido. Solo quita etiquetas estructurales como "Título:", "Descripción:", "Mensaje fijado:", "Video 1:".
3. Clasifica "suggested_canal" en UNO de estos valores exactos si es claro, o "" si no aplica:
   - "Psicología" (temas de mente humana, conducta, emociones, hábitos, relaciones)
   - "Ciencia Perruna" (ciencia, comportamiento, salud o curiosidades de perros)
   - "Snack Paw" (premios, snacks, recetas, alimentación o marca Snack Paw para perros)

Devuelve EXCLUSIVAMENTE este JSON:
{
  "packs": [
    {
      "title": "texto exacto del título",
      "description": "texto exacto de la descripción con saltos de línea \\n",
      "pinned_message": "texto exacto del mensaje fijado (o cadena vacía si no venía)",
      "suggested_canal": "Psicología" | "Ciencia Perruna" | "Snack Paw" | ""
    }
  ]
}

TEXTO PEGADO POR EL USUARIO:
"""
${trimmed}
"""`

  const parsed = await callGeminiJson([{ text: prompt }])
  const list = Array.isArray(parsed?.packs) ? parsed.packs : Array.isArray(parsed) ? parsed : []
  return list
    .filter((item) => item && (item.title || item.description || item.pinned_message))
    .map((item, idx) => ({
      pack_index: idx,
      title: String(item.title || '').trim(),
      description: String(item.description || '').trim(),
      pinned_message: String(item.pinned_message || '').trim(),
      suggested_canal: normalizeChannel(item.suggested_canal),
    }))
}

/**
 * Step 2: Matches a batch of videos (using BOTH visual keyframes AND spoken voice audio clips)
 * against the parsed metadata packs with a guaranteed 1-to-1 conflict-free mapping.
 */
export async function matchVideosWithMetadataPacks(videoItems, textPacks, onProgress) {
  if (!videoItems.length) return []

  // Chunks of 5 videos keep each mobile upload under ~1 MB and super fast
  const chunkSize = 5
  const usedPackIndices = new Set()
  const finalMatches = new Map()

  for (let start = 0; start < videoItems.length; start += chunkSize) {
    if (start > 0) {
      // Gentle pause between chunks so large 20-50+ video batches stay well under RPM limits
      await new Promise((r) => setTimeout(r, 1200))
    }
    const chunk = videoItems.slice(start, start + chunkSize)
    const availablePacks = textPacks.filter((p) => !usedPackIndices.has(p.pack_index))

    onProgress?.(
      videoItems.length > chunkSize
        ? `Emparejando bloque ${Math.floor(start / chunkSize) + 1} de ${Math.ceil(
            videoItems.length / chunkSize
          )} con Gemini IA (voz + imágenes)…`
        : 'Analizando voz e imágenes de tus videos con Gemini IA…'
    )

    const packSummaryText = availablePacks
      .map(
        (p) =>
          `[PACK_${p.pack_index}]\nTítulo: ${p.title || '(vacío)'}\nDescripción: ${(p.description || '').slice(
            0,
            260
          )}\nMensaje fijado: ${(p.pinned_message || '').slice(0, 140)}\nCanal sugerido: ${
            p.suggested_canal || 'Sin definir'
          }`
      )
      .join('\n\n')

    const buildChunkParts = (includeAudio) => {
      const parts = [
        {
          text: `Eres un experto en emparejar videos verticales con sus textos de publicación (Título, Descripción y Mensaje fijado).
A continuación recibirás ${chunk.length} videos (identificados como VIDEO_0, VIDEO_1, ...). De cada video te entrego:
- Nombre del archivo y 2 a 3 capturas de pantalla (diapositivas, fotos, texto en pantalla).
${includeAudio ? '- Un clip de audio con la voz narrada del video (cuando está disponible).' : ''}

IMPORTANTE: Analiza el nombre del archivo, las FOTOS/TEXTO EN PANTALLA${includeAudio ? ' y lo que DICE LA VOZ en el audio' : ''} con mucha atención.

Aquí están los paquetes de texto disponibles para asignar:
${packSummaryText || '(No hay paquetes de texto; solo identifica el tema y canal de cada video.)'}

REGLAS:
1. Cada PACK_X solo puede asignarse a UN video (asignación 1 a 1 sin repetir pack_index).
2. Si un video no coincide con ningún paquete disponible, pon "pack_index": null.
3. En "reason" explica en 1 frase corta en español POR QUÉ los emparejaste (ej: "La voz explica por qué los perros rascan el suelo y coincide con el título").
4. En "detected_canal" elige EXACTAMENTE uno: "Psicología", "Ciencia Perruna", "Snack Paw" o "".
5. "confidence" es un número de 0.0 a 1.0 indicando tu seguridad en el emparejamiento.

Devuelve EXCLUSIVAMENTE este JSON:
{
  "matches": [
    {
      "video_index": 0,
      "pack_index": 2,
      "confidence": 0.95,
      "reason": "Frase corta en español explicando la coincidencia",
      "detected_canal": "Ciencia Perruna"
    }
  ]
}`,
        },
      ]

      for (const item of chunk) {
        parts.push({
          text: `\n=== VIDEO_${item.video_index} (archivo: ${item.filename}) ===`,
        })
        for (const frameB64 of item.evidence?.framesBase64 || []) {
          parts.push({
            inlineData: {
              mimeType: 'image/jpeg',
              data: frameB64,
            },
          })
        }
        if (includeAudio && item.evidence?.audioBase64) {
          parts.push({
            inlineData: {
              mimeType: 'audio/wav',
              data: item.evidence.audioBase64,
            },
          })
        }
      }
      return parts
    }

    let resp
    try {
      resp = await callGeminiJson(buildChunkParts(true), null, {
        onStatus: onProgress,
        timeoutMs: 90000,
      })
    } catch (err) {
      const errMsg = err?.message || ''
      const hasAnyAudio = chunk.some((it) => Boolean(it.evidence?.audioBase64))
      if (hasAnyAudio && /Tiempo agotado|conectar con Google Gemini|invalid argument|400/i.test(errMsg)) {
        onProgress?.('Reintentando bloque en modo ligero (imágenes + nombres)…')
        resp = await callGeminiJson(buildChunkParts(false), null, {
          onStatus: onProgress,
          timeoutMs: 60000,
        })
      } else if (/invalid argument|400/i.test(errMsg)) {
        onProgress?.('Reintentando bloque por nombres de archivo y textos…')
        const textOnlyParts = buildChunkParts(false).filter((p) => typeof p.text === 'string')
        resp = await callGeminiJson(textOnlyParts, null, {
          onStatus: onProgress,
          timeoutMs: 60000,
        })
      } else {
        throw err
      }
    }
    const rawMatches = Array.isArray(resp?.matches) ? resp.matches : []

    // Sort by confidence descending so if Gemini accidentally picks the same pack twice,
    // the highest-confidence video keeps it and the other gets flagged cleanly.
    const validPackIds = new Set(availablePacks.map((p) => p.pack_index))
    const sorted = [...rawMatches].sort((a, b) => (Number(b.confidence) || 0) - (Number(a.confidence) || 0))
    const chunkUsed = new Set()

    for (const m of sorted) {
      const vIdx = Number(m.video_index)
      if (!Number.isInteger(vIdx) || finalMatches.has(vIdx)) continue
      let pIdx = m.pack_index === null || m.pack_index === undefined ? null : Number(m.pack_index)
      let conf = Math.max(0, Math.min(1, Number(m.confidence) || 0))
      let reason = String(m.reason || '').trim()

      if (pIdx !== null && (!validPackIds.has(pIdx) || chunkUsed.has(pIdx))) {
        pIdx = null
        conf = Math.min(conf, 0.35)
        reason = reason ? `${reason} (Revisar asignación manual)` : 'Revisar asignación manual'
      }
      if (pIdx !== null) {
        chunkUsed.add(pIdx)
        usedPackIndices.add(pIdx)
      }
      finalMatches.set(vIdx, {
        video_index: vIdx,
        pack_index: pIdx,
        confidence: conf,
        reason,
        detected_canal: normalizeChannel(m.detected_canal),
      })
    }
  }

  // Assign any single leftover pack automatically if 1 video & 1 pack remained unmatched
  const unmatchedVideos = videoItems.filter((v) => !finalMatches.has(v.video_index) || finalMatches.get(v.video_index).pack_index === null)
  const leftoverPacks = textPacks.filter((p) => !usedPackIndices.has(p.pack_index))
  if (unmatchedVideos.length === 1 && leftoverPacks.length === 1) {
    const vIdx = unmatchedVideos[0].video_index
    const existing = finalMatches.get(vIdx)
    finalMatches.set(vIdx, {
      video_index: vIdx,
      pack_index: leftoverPacks[0].pack_index,
      confidence: Math.max(existing?.confidence || 0.65, 0.65),
      reason: existing?.reason || 'Asignado automáticamente por descarte (único texto restante)',
      detected_canal: existing?.detected_canal || leftoverPacks[0].suggested_canal || '',
    })
  }

  return videoItems.map((item) => {
    const match = finalMatches.get(item.video_index)
    return (
      match || {
        video_index: item.video_index,
        pack_index: null,
        confidence: 0,
        reason: 'Sin emparejamiento automático — elige el texto manualmente o genéralo con IA.',
        detected_canal: '',
      }
    )
  })
}

/**
 * Bonus: Generates Title + Description + Pinned Message + Channel directly from a single video's
 * frames & voice audio when no text pack was provided for it.
 */
export async function generateMetadataForSingleVideo(evidence, filename = '') {
  const parts = [
    {
      text: `Analiza las capturas y el audio de este video vertical (archivo: ${filename}) y redacta metadatos listos para publicar en TikTok, YouTube Shorts e Instagram Reels en español latino natural y atractivo.

Clasifica también "canal" en uno exacto si aplica ("Psicología", "Ciencia Perruna", "Snack Paw" o "").

Devuelve EXCLUSIVAMENTE este JSON:
{
  "title": "Título corto y gancho (máx 75 caracteres)",
  "description": "Descripción clara de 2-3 líneas con emojis y 4-5 #hashtags relevantes",
  "pinned_message": "Comentario fijado con pregunta para generar comentarios",
  "canal": "Psicología" | "Ciencia Perruna" | "Snack Paw" | ""
}`,
    },
  ]
  for (const frameB64 of evidence?.framesBase64 || []) {
    parts.push({ inlineData: { mimeType: 'image/jpeg', data: frameB64 } })
  }
  if (evidence?.audioBase64) {
    parts.push({ inlineData: { mimeType: 'audio/wav', data: evidence.audioBase64 } })
  }

  const res = await callGeminiJson(parts)
  return {
    title: String(res?.title || '').trim(),
    description: String(res?.description || '').trim(),
    pinned_message: String(res?.pinned_message || '').trim(),
    canal: normalizeChannel(res?.canal),
  }
}
