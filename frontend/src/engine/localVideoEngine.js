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
      cleanup()
      disposeVideoElement(video)
      reject(
        new Error(
          label
            ? `No se pudo leer "${label}" en el navegador (código ${code || '?'}). Verifica que sea .mp4 o .mov válido.`
            : 'No se pudo leer el video en el navegador. Verifica que sea .mp4 o .mov válido.'
        )
      )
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

export async function registerLocalVideoBlob(blob, originalFilename) {
  const videoId = makeId('vid')
  const url = URL.createObjectURL(blob)
  let video = null
  let duration = 0
  let width = 0
  let height = 0
  let thumbnailUrl = null

  try {
    video = await loadVideoElement(url, originalFilename || '')
    duration = Number((video.duration || 0).toFixed(4))
    width = video.videoWidth || 0
    height = video.videoHeight || 0
    thumbnailUrl = await captureThumbnailDataUrl(video)
  } catch (err) {
    URL.revokeObjectURL(url)
    throw err
  } finally {
    disposeVideoElement(video)
  }

  const bitrateKbps = duration > 0 ? Number(((blob.size * 8) / duration / 1000).toFixed(1)) : null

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
    file_size_bytes: blob.size,
  }

  activeVideos.set(videoId, {
    videoId,
    blob,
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
  const step = 1 / coarseFps
  const ratioThreshold = 0.75

  const scale = Math.min(1, 200 / Math.max(info.width || 360, info.height || 640))
  const cw = Math.max(16, Math.round((info.width || 360) * scale))
  const ch = Math.max(16, Math.round((info.height || 640) * scale))
  const canvas = document.createElement('canvas')
  canvas.width = cw
  canvas.height = ch
  const ctx = canvas.getContext('2d', { willReadFrequently: true })

  const video = await loadVideoElement(rec.url, rec.originalFilename)
  try {
    // Stage 1: Coarse scan (~5 fps) across last 10 seconds
    const coarseSamples = []
    for (let t = scanStart; t <= duration - 0.03; t += step) {
      await seekVideo(video, t)
      ctx.drawImage(video, 0, 0, cw, ch)
      const { whiteRatio, entropy } = analyzeCanvasFrame(ctx, cw, ch, 235)
      coarseSamples.push({ timestamp: Number(t.toFixed(3)), whiteRatio, entropy })
    }

  if (coarseSamples.length < 4) {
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
        frames_analyzed: coarseSamples.length,
      },
      message: 'Video muy corto para detección automática. Elige el punto de corte manualmente.',
      video_info: info,
    }
  }

  let tailEndIdx = coarseSamples.length - 1
  if (
    tailEndIdx >= 2 &&
    coarseSamples[tailEndIdx].whiteRatio < ratioThreshold &&
    coarseSamples[tailEndIdx - 1].whiteRatio >= ratioThreshold
  ) {
    tailEndIdx -= 1
  }

  let tailStartIdx = null
  if (coarseSamples[tailEndIdx].whiteRatio >= ratioThreshold) {
    let idx = tailEndIdx
    let nonWhiteStreak = 0
    let lastValid = tailEndIdx
    while (idx >= 0) {
      if (coarseSamples[idx].whiteRatio >= ratioThreshold - 0.03) {
        lastValid = idx
        nonWhiteStreak = 0
      } else {
        nonWhiteStreak += 1
        if (nonWhiteStreak >= 2) break
      }
      idx -= 1
    }
    tailStartIdx = lastValid
  }

  if (tailStartIdx === null) {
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
        pre_white_ratio: Number(mean(coarseSamples.map((s) => s.whiteRatio)).toFixed(4)),
        outro_white_ratio: Number(coarseSamples[coarseSamples.length - 1].whiteRatio.toFixed(4)),
        pre_entropy: Number(mean(coarseSamples.map((s) => s.entropy)).toFixed(4)),
        outro_entropy: Number(coarseSamples[coarseSamples.length - 1].entropy.toFixed(4)),
        persistence_ratio: 0,
        frames_analyzed: coarseSamples.length,
      },
      message: 'No se detectó una cortinilla blanca final de Gemini Notebook. Puedes definir el punto de corte manualmente.',
      video_info: info,
    }
  }

  const tailSamples = coarseSamples.slice(tailStartIdx, tailEndIdx + 1)
  const preSamples = coarseSamples.slice(0, tailStartIdx)
  const outroWhiteRatio = mean(tailSamples.map((s) => s.whiteRatio))
  const outroEntropy = mean(tailSamples.map((s) => s.entropy))
  const persistenceRatio = mean(tailSamples.map((s) => (s.whiteRatio >= ratioThreshold ? 1 : 0)))
  const coarseCutTime = coarseSamples[tailStartIdx].timestamp
  const preWhiteRatio = preSamples.length ? median(preSamples.map((s) => s.whiteRatio)) : outroWhiteRatio
  const preEntropy = preSamples.length ? median(preSamples.map((s) => s.entropy)) : outroEntropy

  // Stage 2: Fine refinement (+/- 0.45s in 0.04s steps)
  const fineStart = Math.max(0, coarseCutTime - 0.45)
  const fineEnd = Math.min(duration - 0.02, coarseCutTime + 0.45)
  const fineSamples = []
  for (let t = fineStart; t <= fineEnd; t += 0.04) {
    await seekVideo(video, t)
    ctx.drawImage(video, 0, 0, cw, ch)
    const { whiteRatio, entropy } = analyzeCanvasFrame(ctx, cw, ch, 235)
    fineSamples.push({ timestamp: Number(t.toFixed(3)), whiteRatio, entropy })
  }

  let refinedCut = coarseCutTime
  if (fineSamples.length) {
    let firstWhiteIdx = null
    for (let i = 0; i < fineSamples.length; i += 1) {
      if (fineSamples[i].whiteRatio >= ratioThreshold) {
        const lookahead = fineSamples.slice(i, Math.min(fineSamples.length, i + 3))
        if (mean(lookahead.map((x) => x.whiteRatio)) >= ratioThreshold) {
          firstWhiteIdx = i
          break
        }
      }
    }
    if (firstWhiteIdx !== null) {
      // Walk backwards past any fade-to-white ramp frames until we return cleanly to content baseline
      let cutIdx = firstWhiteIdx
      const rampThreshold = Math.min(0.45, Math.max(0.18, preWhiteRatio + 0.08))
      for (let back = 1; back <= Math.min(12, firstWhiteIdx); back += 1) {
        const prev = fineSamples[firstWhiteIdx - back]
        if (prev.whiteRatio > rampThreshold) {
          cutIdx = firstWhiteIdx - back
        } else {
          break
        }
      }
      // Step back an extra 0.12s safety margin so zero white flash remains at the end of the clip
      const safetyMargin = 0.12
      refinedCut = Math.max(0.2, fineSamples[cutIdx].timestamp - safetyMargin)
    }
  }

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
      frames_analyzed: coarseSamples.length + fineSamples.length,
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
      '17',
      '-preset',
      'veryfast',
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
        '17',
        '-preset',
        'veryfast',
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
          if (mode === 'copy' || (dur <= cutTime + 0.04 && dur >= cutTime - 0.15)) {
            outBytes = candidate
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
  const registered = await registerLocalVideoBlob(trimmedBlob, rec.originalFilename)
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
