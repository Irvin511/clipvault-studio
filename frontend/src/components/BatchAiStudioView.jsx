import { useEffect, useRef, useState } from 'react'
import {
  AlertTriangle,
  ArrowLeft,
  Calendar,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  CloudUpload,
  ExternalLink,
  Film,
  KeyRound,
  Loader2,
  Play,
  RefreshCw,
  Scissors,
  Sparkles,
  Trash2,
  Upload,
  Wand2,
  X,
} from 'lucide-react'
import { api, IS_STANDALONE } from '../api/client'
import {
  capturePreviewFrameAtTime,
  extractSingleVideoAudioBase64,
  extractVideoMultimodalEvidence,
  generateMetadataForSingleVideo,
  getStoredGeminiApiKey,
  matchVideosWithMetadataPacks,
  parseBulkMetadataText,
  setStoredGeminiApiKey,
  verifyGeminiApiKey,
} from '../engine/geminiBatchMatcher'
import { deleteDraft, getDraft, putDraft } from '../engine/localVaultDb'
import {
  analyzeVideoAllInOne,
  getActiveVideoRecord,
  registerPrecomputedVideoBlob,
  releaseActiveVideos,
  resetFfmpegInstance,
} from '../engine/localVideoEngine'
import { formatBytes } from '../utils/format'
import { CHANNEL_OPTIONS, ChannelBadge, STATUS_OPTIONS } from './StatusBadge'

const BATCH_DRAFT_ID = 'batch_ai_draft'

const CUT_STEPS = [
  { label: '-0.5s', delta: -0.5 },
  { label: '-0.1s', delta: -0.1 },
  { label: '+0.1s', delta: 0.1 },
  { label: '+0.5s', delta: 0.5 },
]

function defaultTitleFromFilename(filename) {
  if (!filename) return 'Video Vertical'
  return filename.replace(/\.[^/.]+$/, '').replace(/[_-]+/g, ' ').trim() || 'Video Vertical'
}

function addDaysToIsoDate(isoDate, daysToAdd) {
  if (!isoDate) return ''
  const [y, m, d] = isoDate.split('-').map(Number)
  if (!y || !m || !d) return ''
  const dt = new Date(y, m - 1, d + daysToAdd)
  const yy = dt.getFullYear()
  const mm = String(dt.getMonth() + 1).padStart(2, '0')
  const dd = String(dt.getDate()).padStart(2, '0')
  return `${yy}-${mm}-${dd}`
}

export function BatchAiStudioView({
  driveStatus,
  onBack,
  onProjectCreated,
  onDoneGoRepository,
  onNotify,
}) {
  const fileInputRef = useRef(null)
  const previewVideoRef = useRef(null)

  const [stage, setStage] = useState('setup') // setup | processing | confirm | saving | done
  const [apiKeyInput, setApiKeyInput] = useState(() => getStoredGeminiApiKey())
  const [hasSavedKey, setHasSavedKey] = useState(() => Boolean(getStoredGeminiApiKey()))
  const [editingKey, setEditingKey] = useState(() => !getStoredGeminiApiKey())
  const [testingKey, setTestingKey] = useState(false)

  const [selectedFiles, setSelectedFiles] = useState([])
  const [rawBulkText, setRawBulkText] = useState('')
  const [defaultStatus, setDefaultStatus] = useState('Listo para publicar')
  const [includeVoiceUpfront, setIncludeVoiceUpfront] = useState(false)
  const [draftHydrated, setDraftHydrated] = useState(false)
  const [restoredDraftBanner, setRestoredDraftBanner] = useState(false)

  const [progressPercent, setProgressPercent] = useState(0)
  const [progressTitle, setProgressTitle] = useState('')
  const [progressDetail, setProgressDetail] = useState('')
  const [setupError, setSetupError] = useState(null)
  const [skippedVideos, setSkippedVideos] = useState([])

  const [textPacks, setTextPacks] = useState([])
  const [batchItems, setBatchItems] = useState([])
  const [confirmFilter, setConfirmFilter] = useState('all') // all | review | unmatched
  const [expandedCards, setExpandedCards] = useState({})
  const [generatingId, setGeneratingId] = useState(null)
  const [scheduleStartDate, setScheduleStartDate] = useState('')
  const [previewItem, setPreviewItem] = useState(null)

  const [saveResults, setSaveResults] = useState([]) // [{ id, title, state: 'pending'|'trimming'|'uploading'|'done'|'error', detail }]
  const activeVideoIdsRef = useRef([])
  const latestDraftStateRef = useRef(null)

  // Keep phone/tablet screen awake while long 20-50 video batches are analyzing or uploading
  useEffect(() => {
    if (stage !== 'processing' && stage !== 'saving') return undefined
    let wakeLock = null
    if (typeof navigator !== 'undefined' && navigator.wakeLock?.request) {
      navigator.wakeLock
        .request('screen')
        .then((lock) => {
          wakeLock = lock
        })
        .catch(() => {})
    }
    return () => {
      if (wakeLock) {
        wakeLock.release().catch(() => {})
      }
    }
  }, [stage])

  // Restore saved batch draft (videos + texts + AI confirmation edits) if phone/tablet reloaded Chrome
  useEffect(() => {
    let active = true
    ;(async () => {
      try {
        const draft = await getDraft(BATCH_DRAFT_ID)
        if (!active || !draft) {
          if (active) setDraftHydrated(true)
          return
        }

        if (draft.defaultStatus) setDefaultStatus(draft.defaultStatus)
        if (typeof draft.includeVoiceUpfront === 'boolean') {
          setIncludeVoiceUpfront(draft.includeVoiceUpfront)
        }
        if (draft.rawBulkText) setRawBulkText(draft.rawBulkText)
        if (draft.scheduleStartDate) setScheduleStartDate(draft.scheduleStartDate)

        if (draft.stage === 'confirm' && Array.isArray(draft.confirmItems) && draft.confirmItems.length > 0) {
          const restoredIds = []
          const restoredItems = []
          for (const savedItem of draft.confirmItems) {
            if (!savedItem.videoBlob) continue
            const reg = registerPrecomputedVideoBlob(
              savedItem.videoBlob,
              savedItem.filename,
              savedItem.analysis?.video_info,
              savedItem.thumbnail_url
            )
            restoredIds.push(reg.video_id)
            restoredItems.push({
              ...savedItem,
              videoBlob: undefined,
              video_id: reg.video_id,
              stream_url: reg.stream_url,
              evidence: null,
            })
          }
          if (restoredItems.length > 0 && active) {
            activeVideoIdsRef.current = restoredIds
            setTextPacks(Array.isArray(draft.textPacks) ? draft.textPacks : [])
            setBatchItems(restoredItems)
            setStage('confirm')
            setRestoredDraftBanner(true)
            setDraftHydrated(true)
            return
          }
        }

        if (Array.isArray(draft.setupFiles) && draft.setupFiles.length > 0 && active) {
          const restoredFiles = draft.setupFiles
            .filter((sf) => sf?.blob)
            .map((sf) => {
              try {
                return new File([sf.blob], sf.name || 'video.mp4', {
                  type: sf.type || sf.blob.type || 'video/mp4',
                  lastModified: sf.lastModified || Date.now(),
                })
              } catch {
                return sf.blob
              }
            })
          if (restoredFiles.length > 0 || draft.rawBulkText) {
            setSelectedFiles(restoredFiles)
            setRestoredDraftBanner(true)
          }
        } else if (draft.rawBulkText && active) {
          setRestoredDraftBanner(true)
        }
      } catch {
        // ignore corrupt draft
      } finally {
        if (active) setDraftHydrated(true)
      }
    })()

    return () => {
      active = false
    }
  }, [])

  // Keep latest draft snapshot ref for immediate flush on app switch / tab hide
  latestDraftStateRef.current = {
    stage,
    selectedFiles,
    rawBulkText,
    defaultStatus,
    includeVoiceUpfront,
    scheduleStartDate,
    textPacks,
    batchItems,
  }

  const persistBatchDraftNow = async () => {
    const snap = latestDraftStateRef.current
    if (!snap) return
    if (snap.stage === 'confirm' && snap.batchItems.length > 0) {
      const confirmItems = snap.batchItems.map((it) => {
        const rec = getActiveVideoRecord(it.video_id)
        return {
          video_index: it.video_index,
          filename: it.filename,
          thumbnail_url: it.thumbnail_url,
          analysis: it.analysis,
          origDuration: it.origDuration,
          detectedOutro: it.detectedOutro,
          keepFull: it.keepFull,
          cutTime: it.cutTime,
          cutFrameDataUrl: it.cutFrameDataUrl,
          packIndex: it.packIndex,
          confidence: it.confidence,
          matchReason: it.matchReason,
          title: it.title,
          description: it.description,
          pinnedMessage: it.pinnedMessage,
          canal: it.canal,
          status: it.status,
          fechaPlaneada: it.fechaPlaneada,
          included: it.included,
          videoBlob: rec?.blob || null,
        }
      })
      await putDraft(BATCH_DRAFT_ID, {
        stage: 'confirm',
        rawBulkText: snap.rawBulkText,
        defaultStatus: snap.defaultStatus,
        includeVoiceUpfront: snap.includeVoiceUpfront,
        scheduleStartDate: snap.scheduleStartDate,
        textPacks: snap.textPacks,
        confirmItems,
      })
      return
    }

    if (snap.stage === 'setup') {
      if (!snap.selectedFiles.length && !snap.rawBulkText.trim()) {
        await deleteDraft(BATCH_DRAFT_ID)
        return
      }
      const setupFiles = snap.selectedFiles.map((f) => ({
        name: f.name,
        size: f.size,
        type: f.type || 'video/mp4',
        lastModified: f.lastModified || Date.now(),
        blob: f,
      }))
      await putDraft(BATCH_DRAFT_ID, {
        stage: 'setup',
        rawBulkText: snap.rawBulkText,
        defaultStatus: snap.defaultStatus,
        includeVoiceUpfront: snap.includeVoiceUpfront,
        scheduleStartDate: snap.scheduleStartDate,
        setupFiles,
      })
    }
  }

  // Auto-save batch draft cleanly whenever user edits texts, files, or confirmation cards
  useEffect(() => {
    if (!draftHydrated) return undefined
    if (stage !== 'setup' && stage !== 'confirm') return undefined
    const timer = setTimeout(() => {
      persistBatchDraftNow()
    }, 450)
    return () => clearTimeout(timer)
  }, [
    draftHydrated,
    stage,
    selectedFiles,
    rawBulkText,
    defaultStatus,
    includeVoiceUpfront,
    scheduleStartDate,
    textPacks,
    batchItems,
  ])

  // Flush draft immediately when user switches apps on Android/iOS
  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === 'hidden') {
        persistBatchDraftNow()
      }
    }
    const onPageHide = () => {
      persistBatchDraftNow()
    }
    document.addEventListener('visibilitychange', onHide)
    window.addEventListener('pagehide', onPageHide)
    return () => {
      document.removeEventListener('visibilitychange', onHide)
      window.removeEventListener('pagehide', onPageHide)
    }
  }, [])

  useEffect(() => {
    return () => {
      if (activeVideoIdsRef.current.length > 0) {
        releaseActiveVideos(activeVideoIdsRef.current)
        activeVideoIdsRef.current = []
      }
    }
  }, [])

  const [keyError, setKeyError] = useState('')

  const handleSaveAndVerifyKey = async (e) => {
    e.preventDefault()
    setKeyError('')
    const clean = apiKeyInput.replace(/\s+/g, '')
    setApiKeyInput(clean)
    if (!clean) {
      const msg = 'Pega tu Gemini API Key primero.'
      setKeyError(msg)
      onNotify?.(msg, 'error')
      return
    }
    setTestingKey(true)
    try {
      await verifyGeminiApiKey(clean)
      setStoredGeminiApiKey(clean)
      setHasSavedKey(true)
      setEditingKey(false)
      setKeyError('')
      onNotify?.('Gemini API Key verificada y guardada ✓', 'success')
    } catch (err) {
      const msg = err?.message || 'No se pudo verificar la API Key.'
      setKeyError(msg)
      onNotify?.(msg, 'error')
    } finally {
      setTestingKey(false)
    }
  }

  const handleFilesSelected = (e) => {
    const incoming = Array.from(e.target.files || [])
    e.target.value = ''
    if (!incoming.length) return
    setSelectedFiles((prev) => {
      const seen = new Set(prev.map((f) => `${f.name}_${f.size}_${f.lastModified}`))
      const merged = [...prev]
      for (const f of incoming) {
        const key = `${f.name}_${f.size}_${f.lastModified}`
        if (!seen.has(key)) {
          seen.add(key)
          merged.push(f)
        }
      }
      return merged
    })
  }

  const removeSelectedFile = (index) => {
    setSelectedFiles((prev) => prev.filter((_, idx) => idx !== index))
  }

  const handleDiscardDraft = async () => {
    releaseActiveVideos(activeVideoIdsRef.current)
    activeVideoIdsRef.current = []
    setSelectedFiles([])
    setRawBulkText('')
    setBatchItems([])
    setTextPacks([])
    setScheduleStartDate('')
    setRestoredDraftBanner(false)
    setStage('setup')
    await deleteDraft(BATCH_DRAFT_ID)
    onNotify?.('Borrador descartado.', 'info')
  }

  const handleRunAiBatchAnalysis = async () => {
    setSetupError(null)
    setSkippedVideos([])
    if (!selectedFiles.length) {
      setSetupError('Selecciona al menos 1 video para comenzar.')
      return
    }
    if (!getStoredGeminiApiKey()) {
      setEditingKey(true)
      setSetupError('Guarda primero tu API Key gratuita de Gemini arriba.')
      return
    }

    // Release any previous batch videos still in memory
    if (activeVideoIdsRef.current.length > 0) {
      releaseActiveVideos(activeVideoIdsRef.current)
      activeVideoIdsRef.current = []
    }

    setStage('processing')
    setProgressPercent(4)
    setProgressTitle(
      includeVoiceUpfront
        ? '1/3 · Escaneando videos (cortinilla + capturas + voz)'
        : '1/3 · Escaneando videos en modo rápido (1 sola pasada)'
    )
    setProgressDetail(`Preparando ${selectedFiles.length} videos…`)

    const prepared = []
    const skipped = []
    const createdIds = []
    const totalCount = selectedFiles.length
    const maxAudioSec = totalCount > 12 ? 7 : 8
    const frameCount = totalCount > 10 || !includeVoiceUpfront ? 2 : 3

    try {
      // Step 1: Single-pass video analyzer (opens hardware decoder ONCE + auto-repairs incompatible files)
      for (let i = 0; i < selectedFiles.length; i += 1) {
        const file = selectedFiles[i]
        const pct = Math.round(5 + ((i + 0.3) / selectedFiles.length) * 52)
        setProgressPercent(pct)
        setProgressDetail(`Video ${i + 1} de ${selectedFiles.length}: ${file.name}`)

        try {
          if (IS_STANDALONE) {
            const singlePass = await analyzeVideoAllInOne(file, file.name, {
              frameCount,
              onStatus: (msg) => setProgressDetail(`Video ${i + 1}/${selectedFiles.length}: ${msg}`),
            })
            const uploaded = singlePass.uploaded
            const analysis = singlePass.analysis
            createdIds.push(uploaded.video_id)
            activeVideoIdsRef.current = [...createdIds]

            const origDur = analysis.video_info?.duration || 0
            const hasOutro = Boolean(analysis.detected && analysis.suggested_cut_time > 0.3)
            const cutTime = hasOutro
              ? Number(analysis.suggested_cut_time.toFixed(2))
              : Number(Math.max(0.5, origDur).toFixed(2))

            const audioBase64 = includeVoiceUpfront
              ? await extractSingleVideoAudioBase64(singlePass.blob || file, maxAudioSec)
              : null

            prepared.push({
              video_index: prepared.length,
              video_id: uploaded.video_id,
              filename: file.name,
              stream_url: uploaded.stream_url,
              thumbnail_url: uploaded.thumbnail_url,
              analysis,
              origDuration: origDur,
              detectedOutro: hasOutro,
              keepFull: !hasOutro,
              cutTime,
              cutFrameDataUrl: singlePass.cutFrameDataUrl,
              evidence: {
                framesBase64: singlePass.framesBase64,
                cutFrameDataUrl: singlePass.cutFrameDataUrl,
                audioBase64,
              },
            })
          } else {
            const uploaded = await api.uploadVideo(file)
            createdIds.push(uploaded.video_id)
            activeVideoIdsRef.current = [...createdIds]

            const analysis = await api.analyzeOutro(uploaded.video_id)
            const origDur = analysis.video_info?.duration || uploaded.info?.duration || 0
            const hasOutro = Boolean(analysis.detected && analysis.suggested_cut_time > 0.3)
            const cutTime = hasOutro
              ? Number(analysis.suggested_cut_time.toFixed(2))
              : Number(Math.max(0.5, origDur).toFixed(2))

            const rec = getActiveVideoRecord(uploaded.video_id)
            const videoObjectUrl = rec?.url || uploaded.stream_url
            const evidence = await extractVideoMultimodalEvidence(
              rec?.blob || file,
              videoObjectUrl,
              cutTime,
              origDur,
              { includeAudio: includeVoiceUpfront, maxAudioSeconds: maxAudioSec, frameCount }
            )

            prepared.push({
              video_index: prepared.length,
              video_id: uploaded.video_id,
              filename: file.name,
              stream_url: videoObjectUrl,
              thumbnail_url: uploaded.thumbnail_url,
              analysis,
              origDuration: origDur,
              detectedOutro: hasOutro,
              keepFull: !hasOutro,
              cutTime,
              cutFrameDataUrl: evidence.cutFrameDataUrl,
              evidence,
            })
          }
        } catch (videoErr) {
          skipped.push({
            filename: file.name,
            reason: videoErr?.message || 'No se pudo leer este video.',
          })
        }
      }

      setSkippedVideos(skipped)

      if (prepared.length === 0) {
        const firstReason = skipped[0]?.reason || 'No se pudo leer ninguno de los videos seleccionados.'
        throw new Error(firstReason)
      }

      // Step 2: Parse pasted bulk text into structured packs (if provided)
      let parsedPacks = []
      if (rawBulkText.trim()) {
        setProgressPercent(66)
        setProgressTitle('2/3 · Separando tus textos con Gemini IA')
        setProgressDetail('Conservando tus títulos, descripciones, emojis, hashtags y mensajes fijados exactos…')
        parsedPacks = await parseBulkMetadataText(rawBulkText, prepared.length)
      }

      // Step 3: Fast multimodal matching with Gemini
      setProgressPercent(78)
      setProgressTitle('3/3 · Identificando qué texto va con cada video')
      setProgressDetail(
        includeVoiceUpfront
          ? 'Escuchando la voz y leyendo las imágenes de tus videos…'
          : 'Emparejando por imágenes y títulos de archivo (modo rápido)…'
      )
      const matches = await matchVideosWithMetadataPacks(prepared, parsedPacks, (msg) => {
        setProgressDetail(msg)
      })

      const matchByVideo = new Map(matches.map((m) => [m.video_index, m]))

      // Smart Automatic Voice Rescue: in fast mode, if 1-4 videos came back doubtful (<70%),
      // listen to the voice ONLY of those doubtful videos against the unconfirmed packs!
      if (!includeVoiceUpfront && parsedPacks.length > 0) {
        const confidentPackIds = new Set()
        const doubtfulItems = []
        for (const item of prepared) {
          const m = matchByVideo.get(item.video_index)
          if (m?.pack_index != null && m.confidence >= 0.7) {
            confidentPackIds.add(m.pack_index)
          } else {
            doubtfulItems.push(item)
          }
        }
        const remainingPacks = parsedPacks.filter((p) => !confidentPackIds.has(p.pack_index))
        if (doubtfulItems.length > 0 && doubtfulItems.length <= 4 && remainingPacks.length > 0) {
          setProgressPercent(90)
          setProgressDetail(
            `Confirmando ${doubtfulItems.length} video(s) dudoso(s) escuchando su voz…`
          )
          try {
            const voiceEnhanced = []
            for (const dItem of doubtfulItems) {
              const rec = getActiveVideoRecord(dItem.video_id)
              const audioB64 = await extractSingleVideoAudioBase64(rec?.blob, 7)
              voiceEnhanced.push({
                ...dItem,
                evidence: { ...dItem.evidence, audioBase64: audioB64 },
              })
            }
            const rescueMatches = await matchVideosWithMetadataPacks(
              voiceEnhanced,
              remainingPacks,
              (msg) => setProgressDetail(msg)
            )
            for (const rm of rescueMatches) {
              if (rm.pack_index != null) {
                matchByVideo.set(rm.video_index, rm)
              }
            }
          } catch {
            // Keep initial visual match results if optional voice rescue fails on slow network
          }
        }
      }

      const packByIndex = new Map(parsedPacks.map((p) => [p.pack_index, p]))

      // Release base64 frames + WAV buffers from RAM immediately after matching (huge RAM win on 20-50+ videos!)
      const combinedItems = prepared.map((item) => {
        const match = matchByVideo.get(item.video_index)
        const pack = match?.pack_index != null ? packByIndex.get(match.pack_index) : null
        return {
          ...item,
          evidence: null,
          packIndex: pack ? pack.pack_index : null,
          confidence: match?.confidence ?? 0,
          matchReason: match?.reason || '',
          title: pack?.title || defaultTitleFromFilename(item.filename),
          description: pack?.description || '',
          pinnedMessage: pack?.pinned_message || '',
          canal: match?.detected_canal || pack?.suggested_canal || '',
          status: defaultStatus,
          fechaPlaneada: '',
          included: true,
        }
      })

      setTextPacks(parsedPacks)
      setBatchItems(combinedItems)
      setConfirmFilter('all')
      setProgressPercent(100)
      setStage('confirm')
      onNotify?.(
        parsedPacks.length > 0
          ? `${combinedItems.length} videos analizados y emparejados por IA ✓ Revisa y confirma.`
          : `${combinedItems.length} videos analizados ✓ Revisa cortes y textos antes de guardar.`,
        'success'
      )
    } catch (err) {
      releaseActiveVideos(createdIds)
      activeVideoIdsRef.current = []
      setSetupError(err.message || 'Error al analizar el lote con IA.')
      setStage('setup')
      onNotify?.(err.message || 'Error al analizar el lote con IA.', 'error')
    }
  }

  const updateItem = (videoId, patch) => {
    setBatchItems((prev) => prev.map((it) => (it.video_id === videoId ? { ...it, ...patch } : it)))
  }

  const handleAssignPack = (videoId, newPackIndexStr) => {
    const newPackIndex = newPackIndexStr === '' ? null : Number(newPackIndexStr)
    const packMap = new Map(textPacks.map((p) => [p.pack_index, p]))

    setBatchItems((prev) => {
      const target = prev.find((it) => it.video_id === videoId)
      if (!target) return prev
      const oldPackIndex = target.packIndex
      const holder =
        newPackIndex !== null
          ? prev.find((it) => it.video_id !== videoId && it.packIndex === newPackIndex)
          : null

      return prev.map((it) => {
        if (it.video_id === videoId) {
          const p = newPackIndex !== null ? packMap.get(newPackIndex) : null
          return {
            ...it,
            packIndex: newPackIndex,
            title: p ? p.title : defaultTitleFromFilename(it.filename),
            description: p ? p.description : '',
            pinnedMessage: p ? p.pinned_message : '',
            canal: p?.suggested_canal || it.canal,
            confidence: p ? 1 : 0,
            matchReason: p ? 'Asignado manualmente por ti ✓' : 'Sin texto asignado',
          }
        }
        // Swap packs cleanly so no text block gets lost
        if (holder && it.video_id === holder.video_id) {
          const swappedPack = oldPackIndex !== null ? packMap.get(oldPackIndex) : null
          return {
            ...it,
            packIndex: swappedPack ? swappedPack.pack_index : null,
            title: swappedPack ? swappedPack.title : defaultTitleFromFilename(it.filename),
            description: swappedPack ? swappedPack.description : '',
            pinnedMessage: swappedPack ? swappedPack.pinned_message : '',
            canal: swappedPack?.suggested_canal || it.canal,
            confidence: swappedPack ? 0.8 : 0,
            matchReason: swappedPack ? 'Intercambiado automáticamente' : 'Desasignado al intercambiar',
          }
        }
        return it
      })
    })
  }

  const handleAdjustCut = async (item, delta) => {
    const maxDur = item.origDuration || 1
    const nextCut = Math.min(maxDur, Math.max(0.3, Number((item.cutTime + delta).toFixed(2))))
    const keepFull = nextCut >= maxDur - 0.05
    updateItem(item.video_id, { cutTime: nextCut, keepFull })
    try {
      const frame = await capturePreviewFrameAtTime(item.stream_url, Math.max(0.05, nextCut - 0.06))
      if (frame) {
        updateItem(item.video_id, { cutFrameDataUrl: frame })
      }
    } catch {
      // ignore frame preview errors
    }
  }

  const handleToggleKeepFull = async (item, keepFull) => {
    const targetTime = keepFull
      ? Number((item.origDuration || item.cutTime).toFixed(2))
      : item.detectedOutro
        ? Number((item.analysis?.suggested_cut_time || item.origDuration).toFixed(2))
        : Number(Math.max(0.5, (item.origDuration || 4) - 3.0).toFixed(2))

    updateItem(item.video_id, { keepFull, cutTime: targetTime })
    try {
      const frame = await capturePreviewFrameAtTime(item.stream_url, Math.max(0.05, targetTime - 0.06))
      if (frame) {
        updateItem(item.video_id, { cutFrameDataUrl: frame })
      }
    } catch {
      // ignore
    }
  }

  const handleGenerateAiForOne = async (item) => {
    setGeneratingId(item.video_id)
    try {
      let evidence = item.evidence
      if (!evidence) {
        const rec = getActiveVideoRecord(item.video_id)
        evidence = await extractVideoMultimodalEvidence(
          rec?.blob || null,
          rec?.url || item.stream_url,
          item.cutTime,
          item.origDuration,
          { maxAudioSeconds: 14, frameCount: 4 }
        )
      }
      const generated = await generateMetadataForSingleVideo(evidence, item.filename)
      updateItem(item.video_id, {
        title: generated.title || item.title,
        description: generated.description || item.description,
        pinnedMessage: generated.pinned_message || item.pinnedMessage,
        canal: generated.canal || item.canal,
        confidence: 1,
        matchReason: 'Textos redactados por Gemini IA a partir del video ✨',
      })
      onNotify?.(`Textos generados con IA para "${generated.title || item.filename}" ✓`, 'success')
    } catch (err) {
      onNotify?.(err.message || 'No se pudieron generar textos con IA.', 'error')
    } finally {
      setGeneratingId(null)
    }
  }

  const handleApplyStaggeredDates = () => {
    if (!scheduleStartDate) return
    let dayOffset = 0
    setBatchItems((prev) =>
      prev.map((it) => {
        if (!it.included) return it
        const planned = addDaysToIsoDate(scheduleStartDate, dayOffset)
        dayOffset += 1
        return { ...it, fechaPlaneada: planned }
      })
    )
    onNotify?.(`Fechas planeadas asignadas (1 por día desde ${scheduleStartDate}) ✓`, 'success')
  }

  const handleRemoveFromConfirm = (videoId) => {
    releaseActiveVideos([videoId])
    activeVideoIdsRef.current = activeVideoIdsRef.current.filter((id) => id !== videoId)
    setBatchItems((prev) => prev.filter((it) => it.video_id !== videoId))
  }

  const handleExecuteTrimAndSaveAll = async (onlyIds = null) => {
    const idFilter = onlyIds ? new Set(onlyIds) : null
    const activeItems = batchItems.filter(
      (it) => it.included && (!idFilter || idFilter.has(it.video_id))
    )
    if (!activeItems.length) {
      onNotify?.('No hay videos en el lote para guardar.', 'error')
      return
    }

    setStage('saving')
    if (idFilter) {
      setSaveResults((prev) =>
        prev.map((r) => (idFilter.has(r.id) ? { ...r, state: 'pending', detail: 'Reintentando…' } : r))
      )
    } else {
      setSaveResults(
        activeItems.map((it) => ({
          id: it.video_id,
          title: it.title.trim() || defaultTitleFromFilename(it.filename),
          state: 'pending',
          detail: 'En espera…',
        }))
      )
    }

    const updateLog = (id, state, detail) => {
      setSaveResults((prev) => prev.map((r) => (r.id === id ? { ...r, state, detail } : r)))
    }

    let okCount = 0
    let errorCount = 0
    let trimsSinceReset = 0
    let pendingUploadPromise = null

    const flushPendingUpload = async () => {
      if (!pendingUploadPromise) return
      const p = pendingUploadPromise
      pendingUploadPromise = null
      await p
    }

    // Pipeline FFmpeg trimming with Google Drive uploading (max 1 upload in flight so RAM stays flat!)
    for (let i = 0; i < activeItems.length; i += 1) {
      const item = activeItems[i]
      const cleanTitle = item.title.trim() || defaultTitleFromFilename(item.filename)
      try {
        let trimResult
        const shouldKeepFull = item.keepFull || item.cutTime >= item.origDuration - 0.05

        if (shouldKeepFull) {
          updateLog(item.video_id, 'trimming', 'Conservando video completo (0s)…')
          const orig = item.analysis.video_info
          trimResult = {
            source_video_id: item.video_id,
            trimmed_video_id: item.video_id,
            original_filename: item.filename,
            cut_time: orig.duration,
            encoding_mode: 'original_uncut',
            original_info: orig,
            trimmed_info: orig,
          }
        } else {
          // Recycle FFmpeg WASM every 10 trims to prevent heap fragmentation on 20-50+ video batches
          if (trimsSinceReset >= 10) {
            resetFfmpegInstance()
            trimsSinceReset = 0
          }
          updateLog(item.video_id, 'trimming', `Recortando cortinilla en ${item.cutTime.toFixed(2)}s…`)
          trimResult = await api.trimVideo(item.video_id, item.cutTime, 'auto')
          trimsSinceReset += 1
        }

        // Wait for previous item's Drive upload before starting this upload (keeps max 1 upload in flight)
        await flushPendingUpload()

        updateLog(
          item.video_id,
          'uploading',
          driveStatus?.connected ? 'Subiendo a Google Drive…' : 'Guardando en Repositorio local…'
        )

        const payload = {
          trimmed_video_id: trimResult.trimmed_video_id,
          source_video_id: trimResult.source_video_id,
          original_filename: item.filename,
          title: cleanTitle,
          description: item.description || '',
          pinned_message: item.pinnedMessage || '',
          status: item.status || defaultStatus,
          fecha_planeada: item.fechaPlaneada || null,
          notas_internas: null,
          canal: item.canal || null,
          plataformas: { tiktok: false, shorts: false, reels: false },
          cut_timestamp: trimResult.cut_time,
          original_duration: trimResult.original_info.duration,
          trimmed_duration: trimResult.trimmed_info.duration,
          encoding_mode: trimResult.encoding_mode,
          resolution: `${trimResult.trimmed_info.width}x${trimResult.trimmed_info.height}`,
          fps: trimResult.trimmed_info.fps,
          root_folder_name: driveStatus?.root_folder_name,
        }

        pendingUploadPromise = (async () => {
          try {
            const savedRes = await api.saveProject(payload)
            activeVideoIdsRef.current = activeVideoIdsRef.current.filter(
              (id) => id !== item.video_id && id !== trimResult.trimmed_video_id
            )
            if (savedRes?.project) {
              onProjectCreated?.(savedRes.project)
            }
            okCount += 1
            updateLog(
              item.video_id,
              'done',
              savedRes.synced ? 'Guardado en Google Drive ✓' : 'Guardado en caché local ✓'
            )
          } catch (uploadErr) {
            errorCount += 1
            updateLog(item.video_id, 'error', uploadErr.message || 'Error al subir a Drive')
          }
        })()
      } catch (err) {
        errorCount += 1
        updateLog(item.video_id, 'error', err.message || 'Error al recortar')
      }
    }

    await flushPendingUpload()
    if (trimsSinceReset > 0) {
      resetFfmpegInstance()
    }

    setStage('done')
    if (errorCount === 0) {
      await deleteDraft(BATCH_DRAFT_ID)
      setRestoredDraftBanner(false)
      onNotify?.(`¡Listo! ${okCount} videos recortados y guardados ✓`, 'success')
    } else {
      onNotify?.(`${okCount} guardados y ${errorCount} con error. Puedes reintentar solo los fallidos.`, 'info')
    }
  }

  // ---- STAGE 1: Setup (Select Videos + Paste Texts + Gemini Key) ----
  if (stage === 'setup') {
    const totalSizeBytes = selectedFiles.reduce((acc, f) => acc + (f.size || 0), 0)
    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-white/10 bg-[#16161A] px-3.5 text-sm font-medium text-zinc-200 hover:bg-[#1F1F26]"
          >
            <ArrowLeft className="h-4 w-4" />
            Volver
          </button>

          {hasSavedKey && !editingKey && (
            <button
              type="button"
              onClick={() => setEditingKey(true)}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 text-xs font-semibold text-emerald-300 hover:bg-emerald-500/20"
            >
              <CheckCircle2 className="h-3.5 w-3.5" />
              Gemini IA lista · Cambiar Key
            </button>
          )}
        </div>

        <div>
          <div className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/12 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-300">
            <Sparkles className="h-3 w-3" />
            Modo Lote Inteligente con IA
          </div>
          <h1 className="mt-1.5 text-xl font-bold tracking-tight text-[#F4F4F6]">
            Recorta y empareja varios videos de golpe
          </h1>
          <p className="mt-1 text-xs leading-relaxed text-zinc-400">
            Sube todos tus videos, pega tus textos juntos y la IA asigna cada Título, Descripción y Mensaje fijado. Todo
            se guarda en borrador automático aunque salgas de la app.
          </p>
        </div>

        {restoredDraftBanner && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2.5 text-xs text-emerald-200">
            <span className="font-medium">✓ Borrador recuperado automáticamente (no perdiste tu avance)</span>
            <button
              type="button"
              onClick={handleDiscardDraft}
              className="rounded-lg border border-white/15 bg-white/10 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-white/20"
            >
              Empezar de cero
            </button>
          </div>
        )}

        {/* Inline Gemini API Key Setup Card */}
        {editingKey && (
          <section className="studio-card space-y-3 border-emerald-500/30 p-4">
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-2">
                <KeyRound className="h-4 w-4 text-emerald-400" />
                <h2 className="text-sm font-semibold text-[#F4F4F6]">
                  API Key gratuita de Google Gemini (1 sola vez)
                </h2>
              </div>
              {hasSavedKey && (
                <button
                  type="button"
                  onClick={() => setEditingKey(false)}
                  className="text-xs text-zinc-400 hover:text-white"
                >
                  Cerrar
                </button>
              )}
            </div>

            <ol className="space-y-1 text-xs leading-relaxed text-zinc-300">
              <li>
                1. Abre{' '}
                <a
                  href="https://aistudio.google.com/apikey"
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 font-semibold text-emerald-400 underline"
                >
                  aistudio.google.com/apikey
                  <ExternalLink className="h-3 w-3" />
                </a>{' '}
                con tu cuenta de Google.
              </li>
              <li>2. Pulsa &ldquo;Create API key&rdquo; (es gratis) y cópiala.</li>
              <li>3. Pégala aquí abajo — se guarda solo en tu dispositivo.</li>
            </ol>

            <form onSubmit={handleSaveAndVerifyKey} className="space-y-2.5">
              <div className="flex flex-col gap-2 sm:flex-row">
                <input
                  type="text"
                  value={apiKeyInput}
                  onChange={(e) => {
                    setApiKeyInput(e.target.value)
                    if (keyError) setKeyError('')
                  }}
                  placeholder="AQ.... o AIzaSy..."
                  autoComplete="off"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  className="font-mono-code min-h-[46px] flex-1 rounded-xl border border-white/10 bg-[#0F0F13] px-3 text-xs text-[#F4F4F6] placeholder-zinc-600 focus:border-emerald-500/50 focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={testingKey}
                  className="inline-flex min-h-[46px] items-center justify-center gap-1.5 rounded-xl bg-emerald-500 px-4 text-xs font-bold text-[#04140D] hover:bg-emerald-400 disabled:opacity-60"
                >
                  {testingKey ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
                  {testingKey ? 'Verificando…' : 'Guardar API Key'}
                </button>
              </div>

              {keyError && (
                <div className="space-y-2 rounded-xl border border-red-500/35 bg-red-500/10 p-3 text-xs text-red-200">
                  <p className="leading-relaxed">{keyError}</p>
                  {apiKeyInput.replace(/\s+/g, '').length >= 16 &&
                    !apiKeyInput.includes('.apps.googleusercontent.com') && (
                      <button
                        type="button"
                        onClick={() => {
                          const clean = apiKeyInput.replace(/\s+/g, '')
                          setStoredGeminiApiKey(clean)
                          setHasSavedKey(true)
                          setEditingKey(false)
                          setKeyError('')
                          onNotify?.('API Key guardada localmente ✓', 'info')
                        }}
                        className="inline-flex min-h-[38px] items-center rounded-lg border border-white/15 bg-white/10 px-3 text-[11px] font-semibold text-white hover:bg-white/20"
                      >
                        Guardar de todos modos sin verificar
                      </button>
                    )}
                </div>
              )}
            </form>
          </section>
        )}

        {setupError && (
          <div className="flex items-start gap-2 rounded-2xl border border-red-500/30 bg-red-500/10 p-3.5 text-xs text-red-200">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{setupError}</span>
          </div>
        )}

        {/* Step 1: Video Picker */}
        <section className="studio-card space-y-3 p-4">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-[#F4F4F6]">1. Selecciona tus videos</h2>
              <p className="text-xs text-zinc-400">
                {selectedFiles.length === 0
                  ? 'Puedes elegir 2, 8 o más videos (.mp4 / .mov) a la vez.'
                  : `${selectedFiles.length} ${
                      selectedFiles.length === 1 ? 'video seleccionado' : 'videos seleccionados'
                    } (${formatBytes(totalSizeBytes)})`}
              </p>
            </div>
            {selectedFiles.length > 0 && (
              <button
                type="button"
                onClick={() => setSelectedFiles([])}
                className="text-xs font-medium text-zinc-400 hover:text-red-300"
              >
                Limpiar
              </button>
            )}
          </div>

          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept=".mp4,.mov,video/mp4,video/quicktime"
            onChange={handleFilesSelected}
            className="hidden"
            id="batch-ai-files-input"
          />

          <button
            type="button"
            id="batch-ai-pick-videos-btn"
            onClick={() => fileInputRef.current?.click()}
            className="flex min-h-[54px] w-full items-center justify-center gap-2 rounded-xl border border-dashed border-emerald-500/40 bg-emerald-500/[0.06] px-4 text-sm font-semibold text-emerald-300 transition hover:bg-emerald-500/12 active:scale-[0.99]"
          >
            <Upload className="h-4 w-4" />
            {selectedFiles.length === 0 ? 'Elegir videos del celular / tablet' : 'Agregar más videos'}
          </button>

          {selectedFiles.length > 0 && (
            <div className="max-h-48 space-y-1.5 overflow-y-auto pr-1">
              {selectedFiles.map((file, idx) => (
                <div
                  key={`${file.name}_${file.size}_${idx}`}
                  className="flex items-center justify-between gap-2 rounded-xl border border-white/[0.07] bg-[#0F0F13] px-3 py-2"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="font-mono-code flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-white/[0.07] text-[11px] font-bold text-zinc-300">
                      {idx + 1}
                    </span>
                    <div className="min-w-0">
                      <p className="truncate text-xs font-medium text-[#F4F4F6]">{file.name}</p>
                      <p className="font-mono-code text-[10px] text-zinc-500">{formatBytes(file.size)}</p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => removeSelectedFile(idx)}
                    aria-label={`Quitar ${file.name}`}
                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-zinc-400 hover:bg-red-500/15 hover:text-red-300"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Step 2: Bulk Texts Textarea */}
        <section className="studio-card space-y-2.5 p-4">
          <div className="flex items-center justify-between gap-2">
            <label htmlFor="batch-ai-texts-input" className="text-sm font-semibold text-[#F4F4F6]">
              2. Pega todos tus textos juntos
            </label>
            {rawBulkText.trim() && (
              <button
                type="button"
                onClick={() => setRawBulkText('')}
                className="text-xs text-zinc-400 hover:text-white"
              >
                Borrar texto
              </button>
            )}
          </div>
          <p className="text-xs leading-relaxed text-zinc-400">
            Pega todos los bloques de <strong className="text-zinc-200">Título + Descripción + Mensaje fijado</strong>{' '}
            en cualquier orden. La IA conserva tus emojis, hashtags y enlaces exactos. (Si lo dejas vacío, podrás
            generarlos con IA después.)
          </p>
          <textarea
            id="batch-ai-texts-input"
            rows={7}
            value={rawBulkText}
            onChange={(e) => setRawBulkText(e.target.value)}
            placeholder={
              'Ejemplo:\nVideo 1\nTítulo: ¿Por qué tu perro inclina la cabeza?\nDescripción: La ciencia explica este gesto tan tierno 🐶 #perros\nMensaje fijado: 👇 ¿Tu perro también lo hace?\n\nVideo 2\nTítulo: El truco psicológico del silencio...\n...'
            }
            className="w-full resize-y rounded-xl border border-white/10 bg-[#0F0F13] p-3 text-sm leading-relaxed text-[#F4F4F6] placeholder-zinc-600 focus:border-emerald-500/50 focus:outline-none"
          />
        </section>

        {/* AI Speed Mode Selector (Ultra-Fast default for Huawei tablet / mobile) */}
        <section className="studio-card space-y-2.5 p-4">
          <span className="block text-xs font-semibold uppercase tracking-wider text-zinc-400">
            Velocidad de análisis IA
          </span>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <button
              type="button"
              onClick={() => setIncludeVoiceUpfront(false)}
              className={`min-h-[54px] rounded-xl border p-3 text-left transition ${
                !includeVoiceUpfront
                  ? 'border-emerald-500 bg-emerald-500/15 text-emerald-100'
                  : 'border-white/10 bg-[#0F0F13] text-zinc-300 hover:border-white/20'
              }`}
            >
              <p className="text-xs font-bold">⚡ Modo Rápido (recomendado en tablet/cel)</p>
              <p className="mt-0.5 text-[11px] text-zinc-400">
                Usa capturas + nombres (~3 s) y solo escucha la voz si algún video sale dudoso.
              </p>
            </button>
            <button
              type="button"
              onClick={() => setIncludeVoiceUpfront(true)}
              className={`min-h-[54px] rounded-xl border p-3 text-left transition ${
                includeVoiceUpfront
                  ? 'border-emerald-500 bg-emerald-500/15 text-emerald-100'
                  : 'border-white/10 bg-[#0F0F13] text-zinc-300 hover:border-white/20'
              }`}
            >
              <p className="text-xs font-bold">🎙️ Modo Profundo (+ voz de todos)</p>
              <p className="mt-0.5 text-[11px] text-zinc-400">
                Escucha 8 s de audio en todos los videos desde el inicio (ideal si no tienen nombre).
              </p>
            </button>
          </div>
        </section>

        {/* Default Status */}
        <section className="studio-card space-y-2 p-4">
          <span className="block text-xs font-semibold uppercase tracking-wider text-zinc-400">
            Estado inicial para todo el lote
          </span>
          <div className="grid grid-cols-3 gap-2">
            {STATUS_OPTIONS.map((opt) => {
              const active = defaultStatus === opt
              return (
                <button
                  key={opt}
                  type="button"
                  onClick={() => setDefaultStatus(opt)}
                  className={`min-h-[44px] rounded-xl border px-2 text-xs font-semibold transition ${
                    active
                      ? 'border-emerald-500 bg-emerald-500 text-[#04140D]'
                      : 'border-white/10 bg-[#0F0F13] text-zinc-300 hover:border-white/20'
                  }`}
                >
                  {opt === 'Listo para publicar' ? 'Listo' : opt}
                </button>
              )
            })}
          </div>
        </section>

        {/* Primary Analyze CTA */}
        <button
          type="button"
          id="batch-ai-start-btn"
          onClick={handleRunAiBatchAnalysis}
          disabled={!selectedFiles.length}
          className="inline-flex min-h-[54px] w-full items-center justify-center gap-2 rounded-2xl bg-emerald-500 px-5 text-sm font-bold text-[#04140D] shadow-lg shadow-emerald-950/50 transition hover:bg-emerald-400 active:scale-[0.99] disabled:opacity-45"
        >
          <Sparkles className="h-5 w-5" />
          Analizar {selectedFiles.length || ''} {selectedFiles.length === 1 ? 'video' : 'videos'} y emparejar con IA
        </button>
      </div>
    )
  }

  // ---- STAGE 2: Processing Spinner ----
  if (stage === 'processing') {
    return (
      <div className="studio-card flex min-h-[360px] flex-col items-center justify-center gap-5 p-8 text-center">
        <div className="flex h-16 w-16 items-center justify-center rounded-2xl border border-emerald-500/30 bg-emerald-500/12">
          <Loader2 className="h-8 w-8 animate-spin text-emerald-400" />
        </div>
        <div className="space-y-1.5">
          <h2 className="text-base font-bold text-[#F4F4F6]">{progressTitle}</h2>
          <p className="mx-auto max-w-sm text-xs leading-relaxed text-zinc-400">{progressDetail}</p>
        </div>
        <div className="w-full max-w-xs space-y-1.5">
          <div className="h-2.5 w-full overflow-hidden rounded-full bg-white/10">
            <div
              className="h-full rounded-full bg-emerald-500 transition-all duration-300"
              style={{ width: `${Math.max(5, progressPercent)}%` }}
            />
          </div>
          <p className="font-mono-code text-[11px] text-zinc-500">{progressPercent}%</p>
        </div>
      </div>
    )
  }

  // ---- STAGE 4 & 5: Saving Progress & Completion ----
  if (stage === 'saving' || stage === 'done') {
    const doneCount = saveResults.filter((r) => r.state === 'done').length
    const failedRows = saveResults.filter((r) => r.state === 'error')
    const errorCount = failedRows.length
    const finishedCount = doneCount + errorCount
    const savePct = saveResults.length ? Math.round((finishedCount / saveResults.length) * 100) : 0

    return (
      <div className="space-y-4">
        <div className="studio-card space-y-4 p-5">
          <div className="flex items-center gap-3">
            <div
              className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl ${
                stage === 'done' ? 'bg-emerald-500/15 text-emerald-400' : 'bg-white/[0.07] text-emerald-400'
              }`}
            >
              {stage === 'done' ? (
                <CheckCircle2 className="h-6 w-6" />
              ) : (
                <Loader2 className="h-6 w-6 animate-spin" />
              )}
            </div>
            <div className="min-w-0 flex-1">
              <h1 className="text-base font-bold text-[#F4F4F6]">
                {stage === 'done'
                  ? `¡Lote completado! (${doneCount}/${saveResults.length})`
                  : `Procesando y guardando (${finishedCount}/${saveResults.length})…`}
              </h1>
              <p className="text-xs text-zinc-400">
                {stage === 'done'
                  ? errorCount > 0
                    ? `${errorCount} video(s) tuvieron error. Puedes reintentar solo esos.`
                    : driveStatus?.connected
                      ? 'Todos los videos y sus textos ya están organizados en Google Drive.'
                      : 'Todos los videos quedaron guardados en tu repositorio local.'
                  : 'Mantén la app abierta (pantalla activa automáticamente mientras termina el lote).'}
              </p>
            </div>
          </div>

          {/* Overall batch save progress bar */}
          <div className="space-y-1">
            <div className="h-2 w-full overflow-hidden rounded-full bg-white/10">
              <div
                className="h-full rounded-full bg-emerald-500 transition-all duration-300"
                style={{ width: `${Math.max(4, savePct)}%` }}
              />
            </div>
            <p className="font-mono-code text-right text-[11px] text-zinc-500">{savePct}%</p>
          </div>

          <div className="max-h-[48vh] space-y-2 overflow-y-auto pr-1">
            {saveResults.map((row, idx) => (
              <div
                key={row.id}
                className="flex items-center justify-between gap-3 rounded-xl border border-white/[0.07] bg-[#0F0F13] px-3.5 py-2.5"
              >
                <div className="min-w-0 flex-1">
                  <p className="truncate text-xs font-semibold text-[#F4F4F6]">
                    {idx + 1}. {row.title}
                  </p>
                  <p
                    className={`text-[11px] ${
                      row.state === 'error'
                        ? 'text-red-300'
                        : row.state === 'done'
                          ? 'text-emerald-300'
                          : 'text-zinc-400'
                    }`}
                  >
                    {row.detail}
                  </p>
                </div>
                <div className="shrink-0">
                  {row.state === 'done' ? (
                    <CheckCircle2 className="h-5 w-5 text-emerald-400" />
                  ) : row.state === 'error' ? (
                    <AlertTriangle className="h-5 w-5 text-red-400" />
                  ) : row.state === 'pending' ? (
                    <span className="block h-2.5 w-2.5 rounded-full bg-zinc-600" />
                  ) : (
                    <Loader2 className="h-5 w-5 animate-spin text-emerald-400" />
                  )}
                </div>
              </div>
            ))}
          </div>

          {stage === 'done' && (
            <div className="space-y-2">
              {errorCount > 0 && (
                <button
                  type="button"
                  id="batch-ai-retry-failed-btn"
                  onClick={() => handleExecuteTrimAndSaveAll(failedRows.map((r) => r.id))}
                  className="inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl border border-amber-500/40 bg-amber-500/15 px-5 text-sm font-bold text-amber-200 hover:bg-amber-500/25"
                >
                  <RefreshCw className="h-4 w-4" />
                  Reintentar solo los que fallaron ({errorCount})
                </button>
              )}
              <button
                type="button"
                id="batch-ai-go-repo-btn"
                onClick={onDoneGoRepository}
                className="inline-flex min-h-[52px] w-full items-center justify-center gap-2 rounded-xl bg-emerald-500 px-5 text-sm font-bold text-[#04140D] hover:bg-emerald-400"
              >
                <Check className="h-5 w-5 stroke-[2.5]" />
                Ir al Repositorio
              </button>
            </div>
          )}
        </div>
      </div>
    )
  }

  // ---- STAGE 3: Confirmation & Quick-Fix Screen ----
  const matchedCount = batchItems.filter((it) => it.packIndex !== null).length
  const reviewCount = batchItems.filter(
    (it) => it.packIndex === null || it.confidence < 0.75
  ).length
  const unmatchedCount = batchItems.filter((it) => it.packIndex === null).length
  const displayedBatchItems = batchItems.filter((it) => {
    if (confirmFilter === 'review') return it.packIndex === null || it.confidence < 0.75
    if (confirmFilter === 'unmatched') return it.packIndex === null
    return true
  })

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => setStage('setup')}
          className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-white/10 bg-[#16161A] px-3.5 text-sm font-medium text-zinc-200 hover:bg-[#1F1F26]"
        >
          <ArrowLeft className="h-4 w-4" />
          Volver
        </button>

        <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/12 px-3 py-1 text-xs font-semibold text-emerald-300">
          <Sparkles className="h-3.5 w-3.5" />
          {matchedCount}/{batchItems.length} emparejados
        </span>
      </div>

      <div>
        <h1 className="text-xl font-bold tracking-tight text-[#F4F4F6]">Confirmar lote antes de guardar</h1>
        <p className="mt-1 text-xs leading-relaxed text-zinc-400">
          Revisa que cada video tenga el texto correcto y mira el <strong className="text-zinc-200">Último frame</strong>{' '}
          para verificar que no quedó sábana blanca. Si alguno se cruzó, cámbialo en el selector y se intercambian solos.
        </p>
      </div>

      {restoredDraftBanner && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2.5 text-xs text-emerald-200">
          <span className="font-medium">✓ Borrador recuperado automáticamente (no perdiste tu avance)</span>
          <button
            type="button"
            onClick={handleDiscardDraft}
            className="rounded-lg border border-white/15 bg-white/10 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-white/20"
          >
            Empezar de cero
          </button>
        </div>
      )}

      {skippedVideos.length > 0 && (
        <div className="rounded-2xl border border-amber-500/35 bg-amber-500/10 px-3.5 py-3 text-xs text-amber-200 space-y-1.5">
          <p className="font-semibold">
            ⚠️ Se {skippedVideos.length === 1 ? 'omitió 1 video dañado o ilegible' : `omitieron ${skippedVideos.length} videos dañados o ilegibles`} (el resto del lote continuó normalmente):
          </p>
          <ul className="space-y-1 text-[11px] text-amber-100/90">
            {skippedVideos.map((sv, idx) => (
              <li key={`${sv.filename}-${idx}`}>
                • <strong>{sv.filename}</strong>: {sv.reason}
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Quick Filter Pills for Large Batches (20-50+ videos) */}
      {(batchItems.length > 4 || reviewCount > 0) && (
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => setConfirmFilter('all')}
            className={`min-h-[40px] rounded-xl border px-3 text-xs font-semibold transition ${
              confirmFilter === 'all'
                ? 'border-emerald-500 bg-emerald-500 text-[#04140D]'
                : 'border-white/10 bg-[#16161A] text-zinc-300 hover:border-white/20'
            }`}
          >
            Todos ({batchItems.length})
          </button>
          <button
            type="button"
            onClick={() => setConfirmFilter('review')}
            className={`min-h-[40px] rounded-xl border px-3 text-xs font-semibold transition ${
              confirmFilter === 'review'
                ? 'border-amber-400 bg-amber-400 text-[#1A1200]'
                : 'border-amber-500/30 bg-amber-500/10 text-amber-200 hover:bg-amber-500/20'
            }`}
          >
            Revisar ({reviewCount})
          </button>
          {unmatchedCount > 0 && (
            <button
              type="button"
              onClick={() => setConfirmFilter('unmatched')}
              className={`min-h-[40px] rounded-xl border px-3 text-xs font-semibold transition ${
                confirmFilter === 'unmatched'
                  ? 'border-white/40 bg-white/20 text-white'
                  : 'border-white/10 bg-[#16161A] text-zinc-300 hover:border-white/20'
              }`}
            >
              Sin texto ({unmatchedCount})
            </button>
          )}
        </div>
      )}

      {/* Optional 1-Tap Staggered Date Scheduler */}
      <section className="studio-card flex flex-wrap items-center gap-2 p-3.5">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-300">
          <Calendar className="h-4 w-4 text-emerald-400" />
          <span>Programar 1 por día desde:</span>
        </div>
        <div className="flex flex-1 items-center gap-2">
          <input
            type="date"
            value={scheduleStartDate}
            onChange={(e) => setScheduleStartDate(e.target.value)}
            className="min-h-[40px] flex-1 rounded-xl border border-white/10 bg-[#0F0F13] px-2.5 text-xs text-[#F4F4F6] focus:border-emerald-500/50 focus:outline-none"
          />
          <button
            type="button"
            disabled={!scheduleStartDate}
            onClick={handleApplyStaggeredDates}
            className="min-h-[40px] rounded-xl border border-emerald-500/35 bg-emerald-500/15 px-3 text-xs font-semibold text-emerald-300 hover:bg-emerald-500/25 disabled:opacity-40"
          >
            Aplicar
          </button>
        </div>
      </section>

      {/* Per-Video Confirmation Cards */}
      <div className="space-y-3">
        {displayedBatchItems.length === 0 && (
          <div className="studio-card p-6 text-center text-xs text-zinc-400">
            ¡Excelente! No hay videos pendientes en este filtro. Toca &ldquo;Todos&rdquo; o guarda el lote abajo.
          </div>
        )}
        {displayedBatchItems.map((item) => {
          const idx = item.video_index
          const isExpanded = Boolean(expandedCards[item.video_id])
          const highConf = item.packIndex !== null && item.confidence >= 0.75
          const medConf = item.packIndex !== null && item.confidence > 0 && item.confidence < 0.75
          const removedSec = item.keepFull ? 0 : Math.max(0, item.origDuration - item.cutTime)

          return (
            <article key={item.video_id} className="studio-card space-y-3.5 p-4">
              {/* Top Row: Video Thumb + Last Frame Preview + AI Match Badge */}
              <div className="flex items-start gap-3">
                {/* Main Video Thumbnail (tap to play last 2.5s) */}
                <button
                  type="button"
                  onClick={() => setPreviewItem(item)}
                  aria-label={`Previsualizar ${item.filename}`}
                  className="group relative h-28 w-16 shrink-0 overflow-hidden rounded-xl border border-white/15 bg-black"
                >
                  {item.thumbnail_url ? (
                    <img src={item.thumbnail_url} alt={item.filename} className="h-full w-full object-cover" />
                  ) : (
                    <div className="flex h-full w-full items-center justify-center text-zinc-600">
                      <Film className="h-5 w-5" />
                    </div>
                  )}
                  <span className="absolute inset-0 flex items-center justify-center bg-black/35 text-white transition group-hover:bg-black/50">
                    <Play className="h-5 w-5 fill-current" />
                  </span>
                  <span className="font-mono-code absolute bottom-1 left-1 rounded bg-black/80 px-1 text-[9px] font-bold text-white">
                    #{idx + 1}
                  </span>
                </button>

                {/* Last Frame Before Cut Preview (anti-white-flash visual verification!) */}
                <div className="w-12 shrink-0 space-y-1 text-center">
                  <div className="h-[84px] w-12 overflow-hidden rounded-lg border border-white/15 bg-black">
                    {item.cutFrameDataUrl ? (
                      <img
                        src={item.cutFrameDataUrl}
                        alt="Último fotograma"
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <div className="flex h-full w-full items-center justify-center text-[9px] text-zinc-500">—</div>
                    )}
                  </div>
                  <span className="block text-[9px] leading-tight text-zinc-400">Último frame</span>
                </div>

                {/* Right Info Column */}
                <div className="min-w-0 flex-1 space-y-1.5">
                  <div className="flex items-start justify-between gap-1.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {highConf ? (
                        <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/35 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-bold text-emerald-300">
                          <Check className="h-3 w-3" />
                          IA {Math.round(item.confidence * 100)}%
                        </span>
                      ) : medConf ? (
                        <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/35 bg-amber-500/15 px-2 py-0.5 text-[10px] font-bold text-amber-200">
                          <AlertTriangle className="h-3 w-3" />
                          Revisar ({Math.round(item.confidence * 100)}%)
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 rounded-full border border-white/15 bg-white/[0.06] px-2 py-0.5 text-[10px] font-semibold text-zinc-300">
                          Sin texto asignado
                        </span>
                      )}
                      <ChannelBadge canal={item.canal} compact />
                    </div>

                    <button
                      type="button"
                      onClick={() => handleRemoveFromConfirm(item.video_id)}
                      aria-label="Quitar video del lote"
                      className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-zinc-500 hover:bg-red-500/15 hover:text-red-300"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>

                  <p className="line-clamp-2 text-sm font-bold leading-snug text-[#F4F4F6]">{item.title}</p>

                  <p className="truncate font-mono-code text-[11px] text-zinc-500">
                    {item.filename} ·{' '}
                    {item.keepFull
                      ? `Completo (${item.origDuration.toFixed(1)}s)`
                      : `Corte ${item.cutTime.toFixed(2)}s (-${removedSec.toFixed(1)}s)`}
                  </p>

                  {item.matchReason && (
                    <p className="text-[11px] leading-snug text-zinc-400 italic">{item.matchReason}</p>
                  )}
                </div>
              </div>

              {/* Pack Swap Dropdown (when pasted packs exist) + AI Generate Button */}
              <div className="flex flex-col gap-2 sm:flex-row">
                {textPacks.length > 0 && (
                  <select
                    value={item.packIndex === null ? '' : String(item.packIndex)}
                    onChange={(e) => handleAssignPack(item.video_id, e.target.value)}
                    aria-label="Cambiar texto asignado"
                    className="min-h-[44px] flex-1 rounded-xl border border-white/10 bg-[#0F0F13] px-3 text-xs font-medium text-[#F4F4F6] focus:border-emerald-500/50 focus:outline-none"
                  >
                    <option value="">— Sin texto del bloque pegado —</option>
                    {textPacks.map((p) => (
                      <option key={p.pack_index} value={String(p.pack_index)}>
                        Texto #{p.pack_index + 1}: {(p.title || p.description || 'Sin título').slice(0, 60)}
                      </option>
                    ))}
                  </select>
                )}

                <button
                  type="button"
                  onClick={() => handleGenerateAiForOne(item)}
                  disabled={generatingId === item.video_id}
                  className="inline-flex min-h-[44px] shrink-0 items-center justify-center gap-1.5 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 text-xs font-semibold text-emerald-300 hover:bg-emerald-500/20 disabled:opacity-50"
                >
                  {generatingId === item.video_id ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Wand2 className="h-3.5 w-3.5" />
                  )}
                  {generatingId === item.video_id ? 'Generando…' : 'Generar textos IA'}
                </button>
              </div>

              {/* Compact Cut Toggle + Fine-Tune Buttons */}
              <div className="flex flex-wrap items-center gap-1.5 rounded-xl border border-white/[0.06] bg-[#0F0F13] p-2">
                <button
                  type="button"
                  onClick={() => handleToggleKeepFull(item, false)}
                  className={`inline-flex min-h-[36px] items-center gap-1 rounded-lg px-2.5 text-[11px] font-semibold transition ${
                    !item.keepFull
                      ? 'bg-emerald-500 text-[#04140D]'
                      : 'bg-white/[0.06] text-zinc-400 hover:text-white'
                  }`}
                >
                  <Scissors className="h-3 w-3" />
                  Recortar ({item.cutTime.toFixed(1)}s)
                </button>
                <button
                  type="button"
                  onClick={() => handleToggleKeepFull(item, true)}
                  className={`inline-flex min-h-[36px] items-center gap-1 rounded-lg px-2.5 text-[11px] font-semibold transition ${
                    item.keepFull
                      ? 'bg-sky-500 text-[#04140D]'
                      : 'bg-white/[0.06] text-zinc-400 hover:text-white'
                  }`}
                >
                  Completo
                </button>

                {!item.keepFull && (
                  <div className="ml-auto flex items-center gap-1">
                    {CUT_STEPS.map((st) => (
                      <button
                        key={st.label}
                        type="button"
                        onClick={() => handleAdjustCut(item, st.delta)}
                        className="font-mono-code min-h-[34px] rounded-lg border border-white/10 bg-[#191920] px-2 text-[11px] font-semibold text-zinc-200 hover:bg-[#252530]"
                      >
                        {st.label}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* Channel Quick Selector */}
              <div className="grid grid-cols-3 gap-1.5">
                {CHANNEL_OPTIONS.map((ch) => {
                  const active = item.canal === ch.id
                  return (
                    <button
                      key={ch.id}
                      type="button"
                      onClick={() => updateItem(item.video_id, { canal: active ? '' : ch.id })}
                      className={`inline-flex min-h-[40px] items-center justify-center gap-1 rounded-xl border px-2 text-[11px] font-semibold transition ${
                        active
                          ? ch.activeBtnClass
                          : 'border-white/[0.08] bg-[#0F0F13] text-zinc-400 hover:text-zinc-200'
                      }`}
                    >
                      {active && <Check className="h-3 w-3 shrink-0" />}
                      <span className="truncate">{ch.label}</span>
                    </button>
                  )
                })}
              </div>

              {/* Expandable Text & Date Editor */}
              <button
                type="button"
                onClick={() =>
                  setExpandedCards((prev) => ({ ...prev, [item.video_id]: !prev[item.video_id] }))
                }
                className="flex min-h-[38px] w-full items-center justify-between rounded-xl border border-white/[0.07] bg-[#111116] px-3 text-xs font-medium text-zinc-300 hover:bg-[#191921]"
              >
                <span>
                  {isExpanded ? 'Ocultar textos' : 'Ver / editar Título, Descripción y Mensaje fijado'}
                </span>
                {isExpanded ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
              </button>

              {isExpanded && (
                <div className="space-y-2.5 rounded-xl border border-white/[0.07] bg-[#0F0F13] p-3">
                  <div>
                    <label className="text-[11px] font-semibold text-zinc-400">Título</label>
                    <input
                      type="text"
                      value={item.title}
                      onChange={(e) => updateItem(item.video_id, { title: e.target.value })}
                      className="mt-1 min-h-[42px] w-full rounded-lg border border-white/10 bg-[#16161A] px-3 text-xs text-[#F4F4F6] focus:border-emerald-500/50 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="text-[11px] font-semibold text-zinc-400">Descripción</label>
                    <textarea
                      rows={3}
                      value={item.description}
                      onChange={(e) => updateItem(item.video_id, { description: e.target.value })}
                      className="mt-1 w-full resize-y rounded-lg border border-white/10 bg-[#16161A] p-2.5 text-xs text-[#F4F4F6] focus:border-emerald-500/50 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="text-[11px] font-semibold text-zinc-400">Mensaje fijado</label>
                    <textarea
                      rows={2}
                      value={item.pinnedMessage}
                      onChange={(e) => updateItem(item.video_id, { pinnedMessage: e.target.value })}
                      className="mt-1 w-full resize-y rounded-lg border border-white/10 bg-[#16161A] p-2.5 text-xs text-[#F4F4F6] focus:border-emerald-500/50 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="text-[11px] font-semibold text-zinc-400">Fecha planeada (opcional)</label>
                    <input
                      type="date"
                      value={item.fechaPlaneada}
                      onChange={(e) => updateItem(item.video_id, { fechaPlaneada: e.target.value })}
                      className="mt-1 min-h-[42px] w-full rounded-lg border border-white/10 bg-[#16161A] px-3 text-xs text-[#F4F4F6] focus:border-emerald-500/50 focus:outline-none"
                    />
                  </div>
                </div>
              )}
            </article>
          )
        })}
      </div>

      {/* Bottom Primary Confirm & Save All CTA */}
      {batchItems.length > 0 && (
        <div className="space-y-2 pt-1">
          <button
            type="button"
            id="batch-ai-confirm-save-all-btn"
            onClick={() => handleExecuteTrimAndSaveAll()}
            className="inline-flex min-h-[56px] w-full items-center justify-center gap-2 rounded-2xl bg-emerald-500 px-5 text-sm font-bold text-[#04140D] shadow-lg shadow-emerald-950/50 transition hover:bg-emerald-400 active:scale-[0.99]"
          >
            <CloudUpload className="h-5 w-5" />
            {driveStatus?.connected
              ? `Recortar y Guardar todos (${batchItems.length}) en Google Drive`
              : `Recortar y Guardar todos (${batchItems.length}) en Repositorio local`}
          </button>
        </div>
      )}

      {/* Quick End-of-Cut Video Preview Modal */}
      {previewItem && (
        <div
          className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-black/90 p-4 backdrop-blur-md"
          role="dialog"
          aria-modal="true"
          aria-label="Vista previa del corte"
        >
          <div className="mb-3 flex w-full max-w-sm items-center justify-between gap-2">
            <div className="min-w-0">
              <p className="truncate text-sm font-semibold text-white">{previewItem.title}</p>
              <p className="font-mono-code text-[11px] text-zinc-400">
                {previewItem.keepFull
                  ? `Video completo (${previewItem.origDuration.toFixed(2)}s)`
                  : `Se detiene en el corte: ${previewItem.cutTime.toFixed(2)}s`}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setPreviewItem(null)}
              aria-label="Cerrar vista previa"
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-white/15 bg-white/10 text-white hover:bg-white/20"
            >
              <X className="h-5 w-5" />
            </button>
          </div>

          <div className="w-full max-w-sm overflow-hidden rounded-2xl border border-white/15 bg-black shadow-2xl">
            <video
              ref={previewVideoRef}
              src={previewItem.stream_url}
              controls
              playsInline
              onLoadedMetadata={(e) => {
                const vid = e.currentTarget
                const startAt = previewItem.keepFull
                  ? 0
                  : Math.max(0, previewItem.cutTime - 2.5)
                vid.currentTime = startAt
                vid.play().catch(() => {})
              }}
              onTimeUpdate={(e) => {
                if (!previewItem.keepFull && e.currentTarget.currentTime >= previewItem.cutTime) {
                  e.currentTarget.pause()
                  e.currentTarget.currentTime = previewItem.cutTime
                }
              }}
              className="aspect-[9/16] max-h-[74vh] w-full bg-black object-contain"
            />
          </div>
        </div>
      )}
    </div>
  )
}
