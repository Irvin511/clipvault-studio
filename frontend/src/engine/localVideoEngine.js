import { FFmpeg } from '@ffmpeg/ffmpeg'

const activeVideos = new Map()
let ffmpegInstance = null
let ffmpegLoadPromise = null

function makeId(prefix) {
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36).slice(-4)}`
}

function gcd(a, b) {
  let x = Math.abs(a)
  let y = Math.abs(b)
  while (y) {
    const t = y
    y = x % y
    x = t
  }
  return x || 1
}

function computeAspectRatio(w, h) {
  if (!w || !h) return 'unknown'
  const d = gcd(w, h)
  return `${Math.round(w / d)}:${Math.round(h / d)}`
}

function seekVideo(video, timeSeconds) {
  return new Promise((resolve) => {
    const clamped = Math.max(0, Math.min(video.duration || 0, timeSeconds))
    const onSeeked = () => {
      cleanup()
      resolve()
    }
    const onError = () => {
      cleanup()
      resolve()
    }
    const timer = setTimeout(() => {
      cleanup()
      resolve()
    }, 2500)
    const cleanup = () => {
      clearTimeout(timer)
      video.removeEventListener('seeked', onSeeked)
      video.removeEventListener('error', onError)
    }
    if (Math.abs((video.currentTime || 0) - clamped) < 0.01 && video.readyState >= 2) {
      cleanup()
      resolve()
      return
    }
    video.addEventListener('seeked', onSeeked, { once: true })
    video.addEventListener('error', onError, { once: true })
    video.currentTime = clamped
  })
}

function disposeVideoElement(video) {
  if (!video) return
  try {
    video.pause()
    video.removeAttribute('src')
    video.load()
  } catch {
    // ignore cleanup errors
  }
}

function loadVideoElementOnce(url, label = '') {
  return new Promise((resolve, reject) => {
    const video = document.createElement('video')
    video.muted = true
    video.playsInline = true
    video.preload = 'auto'
    video.src = url

    const timer = setTimeout(() => {
      cleanup()
      disposeVideoElement(video)
      reject(
        new Error(
          label
            ? `Tiempo agotado al leer "${label}" en el navegador.`
            : 'Tiempo agotado al leer el video en el navegador.'
        )
      )
    }, 15000)

    const onLoaded = () => {
      cleanup()
      resolve(video)
    }
    const onError = () => {
      const code = video.error?.code
      const mediaMsg = (video.error?.message || '').trim()
      cleanup()
      disposeVideoElement(video)
      const detail = mediaMsg ? ` · ${mediaMsg}` : ''
      const err = new Error(
        label
          ? `No se pudo leer "${label}" en el navegador (código ${code || '?'}${detail}). Verifica que sea .mp4 o .mov válido.`
          : `No se pudo leer el video en el navegador (código ${code || '?'}${detail}). Verifica que sea .mp4 o .mov válido.`
      )
      err.mediaCode = code || 0
      err.mediaMessage = mediaMsg
      reject(err)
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

async function loadVideoElement(url, label = '') {
  try {
    return await loadVideoElementOnce(url, label)
  } catch (err) {
    // Retry once after brief pause in case the browser is still releasing a hardware decoder slot
    await new Promise((r) => setTimeout(r, 220))
    return loadVideoElementOnce(url, label).catch(() => {
      throw err
    })
  }
}

async function diagnoseUnreadableBlob(blob, label, err) {
  const name = label || blob?.name || 'video'
  let headBytes
  try {
    const slice = await blob.slice(0, 2048).arrayBuffer()
    headBytes = new Uint8Array(slice)
  } catch (readErr) {
    return {
      canTryFfmpeg: false,
      reason: `No se pudo abrir "${name}" desde tu dispositivo (${readErr?.name || 'archivo bloqueado'}). Si está en OneDrive/Drive asegúrate de descargarlo al equipo y vuelve a seleccionarlo.`,
    }
  }

  if (!blob?.size || headBytes.length < 16) {
    return {
      canTryFfmpeg: false,
      reason: `"${name}" está vacío (0 bytes o descarga interrumpida). Vuélvelo a descargar.`,
    }
  }

  // Convert header bytes to printable ASCII to spot HTML/JSON or codec tags
  let ascii = ''
  for (let i = 0; i < Math.min(headBytes.length, 512); i += 1) {
    const c = headBytes[i]
    ascii += c >= 32 && c <= 126 ? String.fromCharCode(c) : ' '
  }
  const trimmedAscii = ascii.trim()
  if (
    trimmedAscii.startsWith('<!DOCTYPE') ||
    trimmedAscii.startsWith('<html') ||
    trimmedAscii.startsWith('<?xml') ||
    trimmedAscii.startsWith('{')
  ) {
    return {
      canTryFfmpeg: false,
      reason: `"${name}" no es un video real (es un archivo web/descarga incompleta). Vuélvelo a descargar de NotebookLM.`,
    }
  }

  const allZeros = headBytes.slice(0, 64).every((b) => b === 0)
  if (allZeros) {
    return {
      canTryFfmpeg: false,
      reason: `"${name}" parece estar corrupto o a medio descargar (datos vacíos al inicio). Vuélvelo a descargar.`,
    }
  }

  const lowerAscii = ascii.toLowerCase()
  const isHevc = lowerAscii.includes('hev1') || lowerAscii.includes('hvc1')
  const isAv1 = lowerAscii.includes('av01')
  const mediaHint = err?.mediaMessage ? ` (${err.mediaMessage})` : ''

  return {
    canTryFfmpeg: true,
    codecHint: isHevc ? 'HEVC/H.265' : isAv1 ? 'AV1' : '',
    reason: isHevc
      ? `"${name}" usa formato HEVC (H.265) no compatible directo con tu navegador${mediaHint}.`
      : `"${name}" tiene un formato o archivo dañado que Chrome no pudo abrir${mediaHint}.`,
  }
}

async function transcodeToCompatibleMp4(blob, label, onStatus) {
  const ff = await getLoadedFfmpeg()
  const ext = (label || '').toLowerCase().endsWith('.mov') ? '.mov' : '.mp4'
  const stamp = `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`
  const inputName = `fix_in_${stamp}${ext}`
  const remuxName = `fix_remux_${stamp}.mp4`
  const outName = `fix_out_${stamp}.mp4`

  const inputBytes = new Uint8Array(await blob.arrayBuffer())
  await ff.writeFile(inputName, inputBytes)

  try {
    // Pass 1: ultra-fast container remux (+faststart) in case only the MP4 header/moov was malformed
    onStatus?.(`Reparando contenedor de "${label}"…`)
    const remuxCode = await ff.exec([
      '-i',
      inputName,
      '-map',
      '0:v:0',
      '-map',
      '0:a?',
      '-c',
      'copy',
      '-movflags',
      '+faststart',
      remuxName,
    ])
    if (remuxCode === 0) {
      const remuxBytes = await ff.readFile(remuxName)
      if (remuxBytes && remuxBytes.length > 1000) {
        const remuxBlob = new Blob([remuxBytes.buffer], { type: 'video/mp4' })
        const testUrl = URL.createObjectURL(remuxBlob)
        try {
          const testVid = await loadVideoElementOnce(testUrl, label)
          disposeVideoElement(testVid)
          URL.revokeObjectURL(testUrl)
          return remuxBlob
        } catch {
          URL.revokeObjectURL(testUrl)
        }
      }
    }

    // Pass 2: fast H.264 + AAC transcode (fixes HEVC/H.265, weird profiles, and non-Chrome codecs)
    onStatus?.(`Convirtiendo "${label}" a formato compatible H.264…`)
    const code = await ff.exec([
      '-i',
      inputName,
      '-map',
      '0:v:0',
      '-map',
      '0:a?',
      '-c:v',
      'libx264',
      '-crf',
      '19',
      '-preset',
      'ultrafast',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-b:a',
      '160k',
      '-movflags',
      '+faststart',
      outName,
    ])
    if (code !== 0) {
      throw new Error('FFmpeg no pudo decodificar el video (archivo dañado o incompleto).')
    }
    const outBytes = await ff.readFile(outName)
    if (!outBytes || outBytes.length < 1000) {
      throw new Error('FFmpeg generó un video vacío (archivo origen dañado).')
    }
    return new Blob([outBytes.buffer], { type: 'video/mp4' })
  } finally {
    await ff.deleteFile(inputName).catch(() => {})
    await ff.deleteFile(remuxName).catch(() => {})
    await ff.deleteFile(outName).catch(() => {})
  }
}

async function loadPlayableVideoWithRepair(blob, originalFilename, onStatus) {
  let workingBlob = blob
  let url = URL.createObjectURL(workingBlob)
  try {
    const video = await loadVideoElement(url, originalFilename || '')
    return { video, blob: workingBlob, url, repaired: false }
  } catch (initialErr) {
    URL.revokeObjectURL(url)
    const diag = await diagnoseUnreadableBlob(workingBlob, originalFilename, initialErr)
    if (!diag.canTryFfmpeg) {
      throw new Error(diag.reason)
    }

    // Attempt automatic FFmpeg WASM repair/conversion to standard H.264 MP4
    try {
      const fixedBlob = await transcodeToCompatibleMp4(workingBlob, originalFilename || 'video.mp4', onStatus)
      const fixedUrl = URL.createObjectURL(fixedBlob)
      try {
        const video = await loadVideoElementOnce(fixedUrl, originalFilename || '')
        return { video, blob: fixedBlob, url: fixedUrl, repaired: true }
      } catch (afterFixErr) {
        URL.revokeObjectURL(fixedUrl)
        throw afterFixErr
      }
    } catch {
      throw new Error(
        `${diag.reason} También falló la reparación automática — verifica que el video se reproduzca normalmente en tu equipo o vuélvelo a descargar.`
      )
    }
  }
}

async function captureThumbnailDataUrl(video) {
  const dur = video.duration || 1
  await seekVideo(video, Math.min(Math.max(dur * 0.2, 0.2), Math.max(dur - 0.4, 0)))
  const vw = video.videoWidth || 360
  const vh = video.videoHeight || 640
  const scale = Math.min(1, 360 / Math.max(vw, 1))
  const cw = Math.max(1, Math.round(vw * scale))
  const ch = Math.max(1, Math.round(vh * scale))

  const canvas = document.createElement('canvas')
  canvas.width = cw
  canvas.height = ch
  const ctx = canvas.getContext('2d')
  ctx.drawImage(video, 0, 0, cw, ch)
  return canvas.toDataURL('image/jpeg', 0.82)
}

function analyzeCanvasFrame(ctx, w, h, lumThreshold = 235) {
  const { data } = ctx.getImageData(0, 0, w, h)
  const totalPixels = w * h
  let whiteCount = 0
  const hist = new Uint32Array(64)

  for (let i = 0; i < data.length; i += 4) {
    const r = data[i]
    const g = data[i + 1]
    const b = data[i + 2]
    const lum = 0.299 * r + 0.587 * g + 0.114 * b
    const maxC = Math.max(r, g, b)
    const minC = Math.min(r, g, b)
    // Solid white check: high luminance & low saturation
    if (lum >= lumThreshold && maxC - minC <= 36) {
      whiteCount += 1
    }
    hist[Math.min(63, lum >> 2)] += 1
  }

  const whiteRatio = totalPixels > 0 ? whiteCount / totalPixels : 0
  let entropy = 0
  for (let b = 0; b < 64; b += 1) {
    if (hist[b] > 0) {
      const p = hist[b] / totalPixels
      entropy -= p * Math.log2(p)
    }
  }
  return { whiteRatio, entropy }
}

function median(values) {
  if (!values.length) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid]
}

function mean(values) {
  if (!values.length) return 0
  return values.reduce((a, b) => a + b, 0) / values.length
}

export async function registerLocalVideoBlob(blob, originalFilename, onStatus) {
  const videoId = makeId('vid')
  let video = null
  let workingBlob = blob
  let url = null
  let duration = 0
  let width = 0
  let height = 0
  let thumbnailUrl = null

  try {
    const loaded = await loadPlayableVideoWithRepair(blob, originalFilename || '', onStatus)
    video = loaded.video
    workingBlob = loaded.blob
    url = loaded.url
    duration = Number((video.duration || 0).toFixed(4))
    width = video.videoWidth || 0
    height = video.videoHeight || 0
    thumbnailUrl = await captureThumbnailDataUrl(video)
  } catch (err) {
    if (url) URL.revokeObjectURL(url)
    throw err
  } finally {
    disposeVideoElement(video)
  }

  const bitrateKbps = duration > 0 ? Number(((workingBlob.size * 8) / duration / 1000).toFixed(1)) : null

  const videoInfo = {
    duration,
    width,
    height,
    fps: 30,
    fps_fraction: '30/1',
    aspect_ratio: computeAspectRatio(width, height),
    bitrate_kbps: bitrateKbps,
    video_codec: 'h264',
    audio_codec: 'aac',
    has_audio: true,
    file_size_bytes: workingBlob.size,
  }

  activeVideos.set(videoId, {
    videoId,
    blob: workingBlob,
    url,
    originalFilename: originalFilename || 'video.mp4',
    thumbnailUrl,
    videoInfo,
  })

  return {
    video_id: videoId,
    original_filename: originalFilename || 'video.mp4',
    stream_url: url,
    thumbnail_url: thumbnailUrl,
    video_info: videoInfo,
  }
}

export function registerPrecomputedVideoBlob(blob, originalFilename, videoInfo, thumbnailUrl) {
  const videoId = makeId('vid')
  const url = URL.createObjectURL(blob)
  activeVideos.set(videoId, {
    videoId,
    blob,
    url,
    originalFilename: originalFilename || 'video.mp4',
    thumbnailUrl: thumbnailUrl || null,
    videoInfo: videoInfo || {
      duration: 0,
      width: 0,
      height: 0,
      fps: 30,
      fps_fraction: '30/1',
      aspect_ratio: '9:16',
      bitrate_kbps: null,
      video_codec: 'h264',
      audio_codec: 'aac',
      has_audio: true,
      file_size_bytes: blob?.size || 0,
    },
  })
  return {
    video_id: videoId,
    original_filename: originalFilename || 'video.mp4',
    stream_url: url,
    thumbnail_url: thumbnailUrl || null,
    video_info: activeVideos.get(videoId).videoInfo,
  }
}

export function getActiveVideoRecord(videoId) {
  return activeVideos.get(videoId) || null
}

export function releaseActiveVideos(videoIds = []) {
  for (const id of videoIds) {
    const rec = activeVideos.get(id)
    if (rec) {
      if (rec.url?.startsWith('blob:')) {
        URL.revokeObjectURL(rec.url)
      }
      activeVideos.delete(id)
    }
  }
}

function drawFrameDataUrl(video, maxHeight = 260, quality = 0.56) {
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
 * Single-pass all-in-one video analyzer for batch mode:
 * Opens the hardware <video> decoder ONCE (instead of 3 separate times!) to capture metadata,
 * thumbnail, backward+binary-search outro cut point, AI keyframes, and final cut-frame preview.
 */
export async function analyzeVideoAllInOne(blob, originalFilename, { frameCount = 2, onStatus } = {}) {
  const videoId = makeId('vid')
  let workingBlob = blob
  let url = null
  let video = null
  let repaired = false

  try {
    const loaded = await loadPlayableVideoWithRepair(blob, originalFilename || '', onStatus)
    video = loaded.video
    workingBlob = loaded.blob
    url = loaded.url
    repaired = loaded.repaired
    const duration = Number((video.duration || 0).toFixed(4))
    const width = video.videoWidth || 0
    const height = video.videoHeight || 0
    const bitrateKbps = duration > 0 ? Number(((workingBlob.size * 8) / duration / 1000).toFixed(1)) : null

    const info = {
      duration,
      width,
      height,
      fps: 30,
      fps_fraction: '30/1',
      aspect_ratio: computeAspectRatio(width, height),
      bitrate_kbps: bitrateKbps,
      video_codec: 'h264',
      audio_codec: 'aac',
      has_audio: true,
      file_size_bytes: workingBlob.size,
    }

    const scanWindow = Math.min(10.0, duration)
    const scanStart = Math.max(0, Number((duration - scanWindow).toFixed(3)))
    const ratioThreshold = 0.75

    const scale = Math.min(1, 140 / Math.max(width || 360, height || 640))
    const cw = Math.max(16, Math.round((width || 360) * scale))
    const ch = Math.max(16, Math.round((height || 640) * scale))
    const canvas = document.createElement('canvas')
    canvas.width = cw
    canvas.height = ch
    const ctx = canvas.getContext('2d', { willReadFrequently: true })

    let framesAnalyzed = 0
    const sampleAt = async (t) => {
      const clamped = Math.max(0, Math.min(Math.max(0, duration - 0.02), t))
      await seekVideo(video, clamped)
      ctx.drawImage(video, 0, 0, cw, ch)
      const { whiteRatio, entropy } = analyzeCanvasFrame(ctx, cw, ch, 235)
      framesAnalyzed += 1
      return { timestamp: Number(clamped.toFixed(3)), whiteRatio, entropy }
    }

    let analysis
    if (duration < 1.2) {
      analysis = {
        video_id: videoId,
        detected: false,
        suggested_cut_time: duration,
        confidence: 0,
        outro_duration: 0,
        preview_start_time: Math.max(0, Number((duration - 2).toFixed(3))),
        scan_window_start: scanStart,
        scan_window_end: duration,
        coarse_fps: 5.0,
        metrics: { frames_analyzed: 0 },
        message: 'Video muy corto para detección automática.',
        video_info: info,
      }
    } else {
      const endProbeA = await sampleAt(Math.max(0, duration - 0.15))
      const endProbeB = await sampleAt(Math.max(0, duration - 0.5))
      const tailAnchor =
        endProbeA.whiteRatio >= ratioThreshold
          ? endProbeA
          : endProbeB.whiteRatio >= ratioThreshold
            ? endProbeB
            : null

      if (!tailAnchor) {
        analysis = {
          video_id: videoId,
          detected: false,
          suggested_cut_time: duration,
          confidence: 0,
          outro_duration: 0,
          preview_start_time: Math.max(0, Number((duration - 2).toFixed(3))),
          scan_window_start: scanStart,
          scan_window_end: duration,
          coarse_fps: 5.0,
          metrics: { frames_analyzed: framesAnalyzed },
          message: 'No se detectó cortinilla blanca final.',
          video_info: info,
        }
      } else {
        const tailSamples = [tailAnchor]
        const preSamples = []
        let earliestWhite = tailAnchor
        let latestNonWhite = null
        let nonWhiteStreak = 0

        for (let t = tailAnchor.timestamp - 0.5; t >= scanStart; t -= 0.5) {
          const s = await sampleAt(t)
          if (s.whiteRatio >= ratioThreshold - 0.03) {
            tailSamples.push(s)
            earliestWhite = s
            nonWhiteStreak = 0
          } else {
            if (!latestNonWhite) latestNonWhite = s
            preSamples.push(s)
            nonWhiteStreak += 1
            if (nonWhiteStreak >= 2) break
          }
        }

        if (latestNonWhite) {
          const baseT1 = Math.max(0, latestNonWhite.timestamp - 0.7)
          const baseT2 = Math.max(0, latestNonWhite.timestamp - 1.5)
          if (baseT1 < latestNonWhite.timestamp - 0.15) preSamples.push(await sampleAt(baseT1))
          if (baseT2 < baseT1 - 0.15) preSamples.push(await sampleAt(baseT2))
        }

        const outroWhiteRatio = mean(tailSamples.map((s) => s.whiteRatio))
        const outroEntropy = mean(tailSamples.map((s) => s.entropy))
        const persistenceRatio = mean(tailSamples.map((s) => (s.whiteRatio >= ratioThreshold ? 1 : 0)))
        const preWhiteRatio = preSamples.length ? median(preSamples.map((s) => s.whiteRatio)) : outroWhiteRatio
        const preEntropy = preSamples.length ? median(preSamples.map((s) => s.entropy)) : outroEntropy

        let lo = latestNonWhite ? latestNonWhite.timestamp : Math.max(0, earliestWhite.timestamp - 0.5)
        let hi = earliestWhite.timestamp
        for (let iter = 0; iter < 5 && hi - lo > 0.02; iter += 1) {
          const mid = (lo + hi) / 2
          const s = await sampleAt(mid)
          if (s.whiteRatio >= ratioThreshold) hi = s.timestamp
          else lo = s.timestamp
        }

        let cleanCutTime = hi
        const rampThreshold = Math.min(0.45, Math.max(0.18, preWhiteRatio + 0.08))
        for (let stepIdx = 1; stepIdx <= 6; stepIdx += 1) {
          const probeT = hi - stepIdx * 0.05
          if (probeT <= 0.2) break
          const s = await sampleAt(probeT)
          if (s.whiteRatio > rampThreshold) cleanCutTime = s.timestamp
          else break
        }

        const refinedCut = Math.max(0.2, cleanCutTime - 0.12)
        const outroDuration = Math.max(0, Number((duration - refinedCut).toFixed(3)))
        const whiteJump = Math.max(0, outroWhiteRatio - preWhiteRatio)
        const entropyDrop = Math.max(0, preEntropy - outroEntropy)
        const hasPreContrast = preSamples.length >= 2 && preWhiteRatio < 0.65
        const durationOk = outroDuration >= 0.7 && outroDuration <= 9.0

        let score = 0
        if (outroWhiteRatio >= ratioThreshold) score += 0.3 + Math.min(0.1, (outroWhiteRatio - ratioThreshold) * 0.5)
        if (persistenceRatio >= 0.8) score += 0.2
        if (hasPreContrast) score += Math.min(0.25, whiteJump * 0.45)
        if (entropyDrop >= 0.6) score += Math.min(0.15, entropyDrop * 0.08)
        if (!durationOk) score *= 0.45
        if (!hasPreContrast) score *= 0.4

        const confidence = Number(Math.min(1, Math.max(0, score)).toFixed(3))
        const detected = confidence >= 0.55 && durationOk && hasPreContrast
        const suggested = detected ? Number(refinedCut.toFixed(2)) : Number(duration.toFixed(2))

        analysis = {
          video_id: videoId,
          detected,
          suggested_cut_time: suggested,
          confidence,
          outro_duration: detected ? outroDuration : 0,
          preview_start_time: Math.max(0, Number((suggested - 2.0).toFixed(2))),
          scan_window_start: scanStart,
          scan_window_end: duration,
          coarse_fps: 5.0,
          metrics: { frames_analyzed: framesAnalyzed },
          message: detected
            ? `Cortinilla blanca detectada y retrocedida automáticamente (-0.12s anti-destello) a ${suggested.toFixed(2)}s.`
            : 'No se detectó cortinilla blanca con confianza suficiente.',
          video_info: info,
        }
      }
    }

    const effectiveDur = Math.max(
      0.5,
      Math.min(analysis.detected ? analysis.suggested_cut_time : duration, duration || 1)
    )

    // Capture exact final cut-frame preview right before cutTime
    await seekVideo(video, Math.max(0.05, effectiveDur - 0.06))
    const cutFrameDataUrl = drawFrameDataUrl(video, 300, 0.7)

    // Capture AI keyframes + reuse the first keyframe as thumbnail (saves an extra seek!)
    const fractions = frameCount <= 2 ? [0.22, 0.7] : [0.16, 0.48, 0.8]
    const framesBase64 = []
    let thumbnailUrl = null
    for (let k = 0; k < fractions.length; k += 1) {
      const t = Math.max(0.1, Math.min(effectiveDur - 0.1, effectiveDur * fractions[k]))
      await seekVideo(video, t)
      if (k === 0) {
        thumbnailUrl = drawFrameDataUrl(video, 340, 0.78)
      }
      const frameUrl = drawFrameDataUrl(video, 260, 0.55)
      const frameB64 = frameUrl?.includes(',') ? frameUrl.split(',')[1] : ''
      if (frameB64 && frameB64.length >= 64) {
        framesBase64.push(frameB64)
      }
    }

    activeVideos.set(videoId, {
      videoId,
      blob: workingBlob,
      url,
      originalFilename: originalFilename || 'video.mp4',
      thumbnailUrl,
      videoInfo: info,
    })

    return {
      uploaded: {
        video_id: videoId,
        original_filename: originalFilename || 'video.mp4',
        stream_url: url,
        thumbnail_url: thumbnailUrl,
        video_info: info,
      },
      analysis,
      framesBase64,
      cutFrameDataUrl,
      blob: workingBlob,
      repaired,
    }
  } catch (err) {
    if (url) URL.revokeObjectURL(url)
    throw err
  } finally {
    disposeVideoElement(video)
  }
}

export async function analyzeOutroInBrowser(videoId) {
  const rec = activeVideos.get(videoId)
  if (!rec) {
    throw new Error('Video no encontrado en memoria. Vuelve a seleccionarlo.')
  }

  const info = rec.videoInfo
  const duration = info.duration
  const scanWindow = Math.min(10.0, duration)
  const scanStart = Math.max(0, Number((duration - scanWindow).toFixed(3)))
  const coarseFps = 5.0
  const ratioThreshold = 0.75

  const scale = Math.min(1, 140 / Math.max(info.width || 360, info.height || 640))
  const cw = Math.max(16, Math.round((info.width || 360) * scale))
  const ch = Math.max(16, Math.round((info.height || 640) * scale))
  const canvas = document.createElement('canvas')
  canvas.width = cw
  canvas.height = ch
  const ctx = canvas.getContext('2d', { willReadFrequently: true })

  const video = await loadVideoElement(rec.url, rec.originalFilename)
  let framesAnalyzed = 0

  const sampleAt = async (t) => {
    const clamped = Math.max(0, Math.min(Math.max(0, duration - 0.02), t))
    await seekVideo(video, clamped)
    ctx.drawImage(video, 0, 0, cw, ch)
    const { whiteRatio, entropy } = analyzeCanvasFrame(ctx, cw, ch, 235)
    framesAnalyzed += 1
    return { timestamp: Number(clamped.toFixed(3)), whiteRatio, entropy }
  }

  try {
    if (duration < 1.2) {
      return {
        video_id: videoId,
        detected: false,
        suggested_cut_time: duration,
        confidence: 0,
        outro_duration: 0,
        preview_start_time: Math.max(0, Number((duration - 2).toFixed(3))),
        scan_window_start: scanStart,
        scan_window_end: duration,
        coarse_fps: coarseFps,
        metrics: {
          pre_white_ratio: 0,
          outro_white_ratio: 0,
          pre_entropy: 0,
          outro_entropy: 0,
          persistence_ratio: 0,
          frames_analyzed: 0,
        },
        message: 'Video muy corto para detección automática. Elige el punto de corte manualmente.',
        video_info: info,
      }
    }

    // Fast Stage 1: Probe the very end first (2 seeks -> exits in ~0.15s if no white outro!)
    const endProbeA = await sampleAt(Math.max(0, duration - 0.15))
    const endProbeB = await sampleAt(Math.max(0, duration - 0.5))

    const tailAnchor =
      endProbeA.whiteRatio >= ratioThreshold
        ? endProbeA
        : endProbeB.whiteRatio >= ratioThreshold
          ? endProbeB
          : null

    if (!tailAnchor) {
      return {
        video_id: videoId,
        detected: false,
        suggested_cut_time: duration,
        confidence: 0,
        outro_duration: 0,
        preview_start_time: Math.max(0, Number((duration - 2).toFixed(3))),
        scan_window_start: scanStart,
        scan_window_end: duration,
        coarse_fps: coarseFps,
        metrics: {
          pre_white_ratio: Number(endProbeB.whiteRatio.toFixed(4)),
          outro_white_ratio: Number(endProbeA.whiteRatio.toFixed(4)),
          pre_entropy: Number(endProbeB.entropy.toFixed(4)),
          outro_entropy: Number(endProbeA.entropy.toFixed(4)),
          persistence_ratio: 0,
          frames_analyzed: framesAnalyzed,
        },
        message:
          'No se detectó una cortinilla blanca final de Gemini Notebook. Puedes definir el punto de corte manualmente.',
        video_info: info,
      }
    }

    // Stage 2: Jump backwards in 0.5s steps from the white tail (~6-8 seeks instead of 50!)
    const tailSamples = [tailAnchor]
    const preSamples = []
    let earliestWhite = tailAnchor
    let latestNonWhite = null
    let nonWhiteStreak = 0

    for (let t = tailAnchor.timestamp - 0.5; t >= scanStart; t -= 0.5) {
      const s = await sampleAt(t)
      if (s.whiteRatio >= ratioThreshold - 0.03) {
        tailSamples.push(s)
        earliestWhite = s
        nonWhiteStreak = 0
      } else {
        if (!latestNonWhite) latestNonWhite = s
        preSamples.push(s)
        nonWhiteStreak += 1
        if (nonWhiteStreak >= 2) break
      }
    }

    // Capture 2 baseline content samples right before the transition for solid contrast check
    if (latestNonWhite) {
      const baseT1 = Math.max(0, latestNonWhite.timestamp - 0.7)
      const baseT2 = Math.max(0, latestNonWhite.timestamp - 1.5)
      if (baseT1 < latestNonWhite.timestamp - 0.15) {
        preSamples.push(await sampleAt(baseT1))
      }
      if (baseT2 < baseT1 - 0.15) {
        preSamples.push(await sampleAt(baseT2))
      }
    }

    const outroWhiteRatio = mean(tailSamples.map((s) => s.whiteRatio))
    const outroEntropy = mean(tailSamples.map((s) => s.entropy))
    const persistenceRatio = mean(tailSamples.map((s) => (s.whiteRatio >= ratioThreshold ? 1 : 0)))
    const preWhiteRatio = preSamples.length ? median(preSamples.map((s) => s.whiteRatio)) : outroWhiteRatio
    const preEntropy = preSamples.length ? median(preSamples.map((s) => s.entropy)) : outroEntropy

    // Stage 3: Binary search the ~0.5s transition down to 0.02s precision (only 5 seeks!)
    let lo = latestNonWhite ? latestNonWhite.timestamp : Math.max(0, earliestWhite.timestamp - 0.5)
    let hi = earliestWhite.timestamp
    for (let iter = 0; iter < 5 && hi - lo > 0.02; iter += 1) {
      const mid = (lo + hi) / 2
      const s = await sampleAt(mid)
      if (s.whiteRatio >= ratioThreshold) {
        hi = s.timestamp
      } else {
        lo = s.timestamp
      }
    }

    // Walk backwards past any fade-to-white ramp frames (max 6 tiny 0.05s steps)
    let cleanCutTime = hi
    const rampThreshold = Math.min(0.45, Math.max(0.18, preWhiteRatio + 0.08))
    for (let stepIdx = 1; stepIdx <= 6; stepIdx += 1) {
      const probeT = hi - stepIdx * 0.05
      if (probeT <= 0.2) break
      const s = await sampleAt(probeT)
      if (s.whiteRatio > rampThreshold) {
        cleanCutTime = s.timestamp
      } else {
        break
      }
    }

    // Extra 0.12s anti-white-flash safety margin
    const refinedCut = Math.max(0.2, cleanCutTime - 0.12)
    const outroDuration = Math.max(0, Number((duration - refinedCut).toFixed(3)))
    const whiteJump = Math.max(0, outroWhiteRatio - preWhiteRatio)
    const entropyDrop = Math.max(0, preEntropy - outroEntropy)
    const hasPreContrast = preSamples.length >= 2 && preWhiteRatio < 0.65
    const durationOk = outroDuration >= 0.7 && outroDuration <= 9.0

    let score = 0
    if (outroWhiteRatio >= ratioThreshold) score += 0.3 + Math.min(0.1, (outroWhiteRatio - ratioThreshold) * 0.5)
    if (persistenceRatio >= 0.8) score += 0.2
    if (hasPreContrast) score += Math.min(0.25, whiteJump * 0.45)
    if (entropyDrop >= 0.6) score += Math.min(0.15, entropyDrop * 0.08)
    if (!durationOk) score *= 0.45
    if (!hasPreContrast) score *= 0.4

    const confidence = Number(Math.min(1, Math.max(0, score)).toFixed(3))
    const detected = confidence >= 0.55 && durationOk && hasPreContrast
    const suggested = detected ? Number(refinedCut.toFixed(2)) : Number(duration.toFixed(2))

    return {
      video_id: videoId,
      detected,
      suggested_cut_time: suggested,
      confidence,
      outro_duration: detected ? outroDuration : 0,
      preview_start_time: Math.max(0, Number((suggested - 2.0).toFixed(2))),
      scan_window_start: scanStart,
      scan_window_end: duration,
      coarse_fps: coarseFps,
      metrics: {
        pre_white_ratio: Number(preWhiteRatio.toFixed(4)),
        outro_white_ratio: Number(outroWhiteRatio.toFixed(4)),
        pre_entropy: Number(preEntropy.toFixed(4)),
        outro_entropy: Number(outroEntropy.toFixed(4)),
        persistence_ratio: Number(persistenceRatio.toFixed(4)),
        frames_analyzed: framesAnalyzed,
      },
      message: detected
        ? `Cortinilla blanca detectada y retrocedida automáticamente (-0.12s anti-destello) a ${suggested.toFixed(2)}s (confianza ${Math.round(confidence * 100)}%).`
        : 'No se detectó una cortinilla blanca con confianza suficiente. Puedes elegir el punto de corte manualmente.',
      video_info: info,
    }
  } finally {
    disposeVideoElement(video)
  }
}

async function getLoadedFfmpeg() {
  if (ffmpegInstance?.loaded) return ffmpegInstance
  if (!ffmpegLoadPromise) {
    ffmpegLoadPromise = (async () => {
      const ff = new FFmpeg()
      const base = (import.meta.env.BASE_URL || '/').replace(/\/?$/, '/')
      const coreURL = new URL(`${base}ffmpeg/ffmpeg-core.js`, window.location.href).href
      const wasmURL = new URL(`${base}ffmpeg/ffmpeg-core.wasm`, window.location.href).href
      await ff.load({ coreURL, wasmURL })
      ffmpegInstance = ff
      return ff
    })().catch((err) => {
      ffmpegLoadPromise = null
      throw err
    })
  }
  return ffmpegLoadPromise
}

export function resetFfmpegInstance() {
  if (ffmpegInstance) {
    try {
      ffmpegInstance.terminate()
    } catch {
      // ignore terminate errors
    }
  }
  ffmpegInstance = null
  ffmpegLoadPromise = null
}

export async function trimVideoInBrowser(videoId, cutTime, mode = 'auto') {
  const rec = activeVideos.get(videoId)
  if (!rec) {
    throw new Error('Video fuente no encontrado. Vuelve a importarlo.')
  }

  const orig = rec.videoInfo
  // Instant lossless bypass if user keeps the full video uncut
  if (cutTime >= orig.duration - 0.05) {
    return {
      source_video_id: videoId,
      trimmed_video_id: videoId,
      original_filename: rec.originalFilename,
      stream_url: rec.url,
      thumbnail_url: rec.thumbnailUrl,
      cut_time: orig.duration,
      removed_duration: 0,
      encoding_mode: 'original_uncut',
      original_info: orig,
      trimmed_info: orig,
      quality_report: {
        same_resolution: true,
        same_fps: true,
        audio_copied: true,
        target_cut_delta_seconds: 0,
      },
    }
  }

  const ff = await getLoadedFfmpeg()
  const ext = rec.originalFilename.toLowerCase().endsWith('.mov') ? '.mov' : '.mp4'
  const inputName = `in_${Date.now()}${ext}`
  const outputName = `out_${Date.now()}.mp4`

  const inputBytes = new Uint8Array(await rec.blob.arrayBuffer())
  await ff.writeFile(inputName, inputBytes)

  let encodingMode = 'high_fidelity_reencode'
  let audioCopied = true
  let outBytes = null

  const runCopy = async () => {
    const code = await ff.exec([
      '-i',
      inputName,
      '-t',
      cutTime.toFixed(3),
      '-map',
      '0:v:0',
      '-map',
      '0:a?',
      '-c',
      'copy',
      '-avoid_negative_ts',
      'make_zero',
      '-movflags',
      '+faststart',
      outputName,
    ])
    if (code !== 0) return null
    return ff.readFile(outputName)
  }

  const runHighFidelity = async () => {
    let code = await ff.exec([
      '-i',
      inputName,
      '-t',
      cutTime.toFixed(3),
      '-map',
      '0:v:0',
      '-map',
      '0:a?',
      '-c:v',
      'libx264',
      '-crf',
      '19',
      '-preset',
      'ultrafast',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'copy',
      '-movflags',
      '+faststart',
      outputName,
    ])
    if (code !== 0) {
      audioCopied = false
      code = await ff.exec([
        '-i',
        inputName,
        '-t',
        cutTime.toFixed(3),
        '-map',
        '0:v:0',
        '-map',
        '0:a?',
        '-c:v',
        'libx264',
        '-crf',
        '19',
        '-preset',
        'ultrafast',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        '-b:a',
        '192k',
        '-movflags',
        '+faststart',
        outputName,
      ])
    }
    if (code !== 0) {
      throw new Error('FFmpeg WebAssembly no pudo recortar este archivo.')
    }
    return ff.readFile(outputName)
  }

  let probedCopyDuration = null
  try {
    if (mode === 'copy' || mode === 'auto') {
      const candidate = await runCopy()
      if (candidate && candidate.length > 1000) {
        const probeBlob = new Blob([candidate.buffer], { type: 'video/mp4' })
        const probeUrl = URL.createObjectURL(probeBlob)
        let probeVid = null
        try {
          probeVid = await loadVideoElement(probeUrl, rec.originalFilename)
          const dur = probeVid.duration || 0
          // Never allow stream copy in auto mode to overshoot past cutTime into white outro frames
          if (mode === 'copy' || (dur <= cutTime + 0.04 && dur >= cutTime - 0.25)) {
            outBytes = candidate
            probedCopyDuration = dur
            encodingMode = 'stream_copy'
          }
        } finally {
          disposeVideoElement(probeVid)
          URL.revokeObjectURL(probeUrl)
        }
      }
    }

    if (!outBytes) {
      await ff.deleteFile(outputName).catch(() => {})
      outBytes = await runHighFidelity()
      encodingMode = 'high_fidelity_reencode'
    }
  } finally {
    await ff.deleteFile(inputName).catch(() => {})
    await ff.deleteFile(outputName).catch(() => {})
  }

  const trimmedBlob = new Blob([outBytes.buffer], { type: 'video/mp4' })
  const finalDur = Number((probedCopyDuration || cutTime).toFixed(3))
  const trimInfo = {
    ...orig,
    duration: finalDur,
    file_size_bytes: trimmedBlob.size,
    bitrate_kbps: finalDur > 0 ? Number(((trimmedBlob.size * 8) / finalDur / 1000).toFixed(1)) : orig.bitrate_kbps,
  }
  const registered = registerPrecomputedVideoBlob(trimmedBlob, rec.originalFilename, trimInfo, rec.thumbnailUrl)
  const trim = registered.video_info

  return {
    source_video_id: videoId,
    trimmed_video_id: registered.video_id,
    original_filename: rec.originalFilename,
    stream_url: registered.stream_url,
    thumbnail_url: registered.thumbnail_url,
    cut_time: cutTime,
    removed_duration: Math.max(0, Number((orig.duration - trim.duration).toFixed(3))),
    encoding_mode: encodingMode,
    original_info: orig,
    trimmed_info: trim,
    quality_report: {
      same_resolution: orig.width === trim.width && orig.height === trim.height,
      same_fps: true,
      audio_copied: audioCopied,
      target_cut_delta_seconds: Number(Math.abs(trim.duration - cutTime).toFixed(3)),
    },
  }
}

/**
 * Trim a video with both an optional startTime (>0) and endTime (<= duration).
 * Used when editing/re-trimming a video that is already saved in the Repository.
 */
export async function trimVideoRangeInBrowser(videoId, startTime = 0, endTime = null, mode = 'auto') {
  const rec = activeVideos.get(videoId)
  if (!rec) {
    throw new Error('Video fuente no encontrado. Vuelve a abrir el editor.')
  }
  const orig = rec.videoInfo
  const safeStart = Math.max(0, Math.min(orig.duration - 0.3, Number(startTime) || 0))
  const safeEnd = Math.max(
    safeStart + 0.25,
    Math.min(orig.duration, endTime != null ? Number(endTime) : orig.duration)
  )

  // If trimming only from the end (or keeping uncut), reuse fast trimVideoInBrowser!
  if (safeStart <= 0.05) {
    return trimVideoInBrowser(videoId, safeEnd, mode)
  }

  const clipDuration = Number((safeEnd - safeStart).toFixed(3))
  const ff = await getLoadedFfmpeg()
  const ext = rec.originalFilename.toLowerCase().endsWith('.mov') ? '.mov' : '.mp4'
  const stamp = `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`
  const inputName = `rng_in_${stamp}${ext}`
  const outputName = `rng_out_${stamp}.mp4`

  const inputBytes = new Uint8Array(await rec.blob.arrayBuffer())
  await ff.writeFile(inputName, inputBytes)

  let outBytes = null
  try {
    const code = await ff.exec([
      '-ss',
      safeStart.toFixed(3),
      '-i',
      inputName,
      '-t',
      clipDuration.toFixed(3),
      '-map',
      '0:v:0',
      '-map',
      '0:a?',
      '-c:v',
      'libx264',
      '-crf',
      '19',
      '-preset',
      'ultrafast',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-b:a',
      '192k',
      '-movflags',
      '+faststart',
      outputName,
    ])
    if (code !== 0) {
      throw new Error('FFmpeg WebAssembly no pudo recortar el rango seleccionado.')
    }
    outBytes = await ff.readFile(outputName)
  } finally {
    await ff.deleteFile(inputName).catch(() => {})
    await ff.deleteFile(outputName).catch(() => {})
  }

  const trimmedBlob = new Blob([outBytes.buffer], { type: 'video/mp4' })
  // Generate a fresh thumbnail from the newly trimmed clip
  let freshThumb = rec.thumbnailUrl
  const thumbUrl = URL.createObjectURL(trimmedBlob)
  let thumbVid = null
  try {
    thumbVid = await loadVideoElementOnce(thumbUrl, rec.originalFilename)
    freshThumb = await captureThumbnailDataUrl(thumbVid)
  } catch {
    // keep existing thumbnail on fallback
  } finally {
    disposeVideoElement(thumbVid)
    URL.revokeObjectURL(thumbUrl)
  }

  const trimInfo = {
    ...orig,
    duration: clipDuration,
    file_size_bytes: trimmedBlob.size,
    bitrate_kbps:
      clipDuration > 0 ? Number(((trimmedBlob.size * 8) / clipDuration / 1000).toFixed(1)) : orig.bitrate_kbps,
  }
  const registered = registerPrecomputedVideoBlob(trimmedBlob, rec.originalFilename, trimInfo, freshThumb)
  const trim = registered.video_info

  return {
    source_video_id: videoId,
    trimmed_video_id: registered.video_id,
    original_filename: rec.originalFilename,
    stream_url: registered.stream_url,
    thumbnail_url: registered.thumbnail_url,
    start_time: safeStart,
    cut_time: safeEnd,
    removed_duration: Math.max(0, Number((orig.duration - trim.duration).toFixed(3))),
    encoding_mode: 'range_reencode',
    original_info: orig,
    trimmed_info: trim,
    quality_report: {
      same_resolution: orig.width === trim.width && orig.height === trim.height,
      same_fps: true,
      audio_copied: false,
      target_cut_delta_seconds: 0,
    },
  }
}

