const CLIENT_ID_KEY = 'clipvault_google_client_id'
const ROOT_FOLDER_KEY = 'clipvault_drive_root_folder'
const TOKEN_STORAGE_KEY = 'clipvault_drive_session_v1'
const PROJECTS_CACHE_KEY = 'clipvault_drive_projects_cache_v1'
const FOLDER_MIME = 'application/vnd.google-apps.folder'
const DRIVE_SCOPES =
  'https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/drive.readonly'

let accessToken = null
let tokenExpiresAt = 0
let connectedEmail = null
let gsiLoadedPromise = null
let silentRefreshPromise = null
let cachedRootFolder = { name: null, id: null }
const videoBlobSessionCache = new Map()

function hydrateSessionFromStorage() {
  try {
    const raw = localStorage.getItem(TOKEN_STORAGE_KEY)
    if (!raw) return
    const saved = JSON.parse(raw)
    if (saved?.accessToken && saved?.tokenExpiresAt) {
      accessToken = saved.accessToken
      tokenExpiresAt = Number(saved.tokenExpiresAt) || 0
    }
    if (saved?.connectedEmail) {
      connectedEmail = saved.connectedEmail
    }
  } catch {
    // ignore corrupt storage
  }
}

function persistSessionToStorage() {
  try {
    localStorage.setItem(
      TOKEN_STORAGE_KEY,
      JSON.stringify({
        accessToken,
        tokenExpiresAt,
        connectedEmail,
        wasConnected: Boolean(accessToken || connectedEmail),
      })
    )
  } catch {
    // ignore storage quota errors
  }
}

function getWasPreviouslyConnected() {
  try {
    const raw = localStorage.getItem(TOKEN_STORAGE_KEY)
    if (!raw) return false
    const saved = JSON.parse(raw)
    return Boolean(saved?.wasConnected || saved?.connectedEmail)
  } catch {
    return false
  }
}

hydrateSessionFromStorage()

export function getStoredClientId() {
  return (localStorage.getItem(CLIENT_ID_KEY) || '').trim()
}

export function setStoredClientId(clientId) {
  const clean = (clientId || '').trim()
  if (clean) {
    localStorage.setItem(CLIENT_ID_KEY, clean)
  } else {
    localStorage.removeItem(CLIENT_ID_KEY)
  }
  return clean
}

export function getStoredRootFolder() {
  return (localStorage.getItem(ROOT_FOLDER_KEY) || 'ClipVault_Videos').trim() || 'ClipVault_Videos'
}

export function setStoredRootFolder(name) {
  const clean = (name || '').trim().replace(/\//g, '-')
  if (!clean) throw new Error('El nombre de la carpeta raíz no puede estar vacío.')
  localStorage.setItem(ROOT_FOLDER_KEY, clean)
  cachedRootFolder = { name: null, id: null }
  try {
    localStorage.removeItem(PROJECTS_CACHE_KEY)
  } catch {
    // ignore
  }
  return clean
}

export function isBrowserDriveConnected() {
  return Boolean(accessToken && Date.now() < tokenExpiresAt - 15000)
}

export function disconnectBrowserDrive() {
  if (accessToken && window.google?.accounts?.oauth2?.revoke) {
    try {
      window.google.accounts.oauth2.revoke(accessToken)
    } catch {
      // ignore revoke errors
    }
  }
  accessToken = null
  tokenExpiresAt = 0
  connectedEmail = null
  cachedRootFolder = { name: null, id: null }
  videoBlobSessionCache.clear()
  localStorage.removeItem(TOKEN_STORAGE_KEY)
  try {
    localStorage.removeItem(PROJECTS_CACHE_KEY)
  } catch {
    // ignore
  }
}

function loadGsiScript() {
  if (window.google?.accounts?.oauth2) return Promise.resolve()
  if (!gsiLoadedPromise) {
    gsiLoadedPromise = new Promise((resolve, reject) => {
      const script = document.createElement('script')
      script.src = 'https://accounts.google.com/gsi/client'
      script.async = true
      script.defer = true
      script.onload = () => resolve()
      script.onerror = () => {
        gsiLoadedPromise = null
        reject(new Error('No se pudo cargar Google Identity Services. Verifica tu conexión a internet.'))
      }
      document.head.appendChild(script)
    })
  }
  return gsiLoadedPromise
}

export async function connectBrowserDrive({ silent = false } = {}) {
  const clientId = getStoredClientId()
  if (!clientId) {
    throw new Error('Primero guarda tu Google OAuth Client ID en la configuración de Drive.')
  }
  await loadGsiScript()

  const hadPreviousGrant = Boolean(connectedEmail || getWasPreviouslyConnected())

  return new Promise((resolve, reject) => {
    const config = {
      client_id: clientId,
      scope: DRIVE_SCOPES,
      callback: async (resp) => {
        if (resp.error) {
          reject(new Error(`Google OAuth rechazado: ${resp.error}`))
          return
        }
        accessToken = resp.access_token
        tokenExpiresAt = Date.now() + Number(resp.expires_in || 3500) * 1000
        persistSessionToStorage()
        try {
          const about = await driveFetchJson('/drive/v3/about?fields=user(emailAddress)')
          connectedEmail = about?.user?.emailAddress || connectedEmail
          persistSessionToStorage()
        } catch {
          // keep previously known email if available
        }
        resolve({ connected: true, user_email: connectedEmail })
      },
      error_callback: (err) => {
        reject(new Error(err?.message || 'Se cerró la ventana de inicio de sesión de Google.'))
      },
    }
    if (connectedEmail) {
      config.hint = connectedEmail
    }

    const tokenClient = window.google.accounts.oauth2.initTokenClient(config)
    // Use prompt: '' when previously granted or silent so Google renews without repeating consent screens
    tokenClient.requestAccessToken({
      prompt: silent || hadPreviousGrant ? '' : 'consent',
    })
  })
}

export async function trySilentDriveReconnect() {
  if (isBrowserDriveConnected()) return true
  if (!getStoredClientId() || !getWasPreviouslyConnected()) return false
  if (silentRefreshPromise) return silentRefreshPromise

  silentRefreshPromise = connectBrowserDrive({ silent: true })
    .then(() => true)
    .catch(() => false)
    .finally(() => {
      silentRefreshPromise = null
    })
  return silentRefreshPromise
}

export function getBrowserDriveStatus() {
  const clientId = getStoredClientId()
  const origin = window.location.origin
  return {
    standalone_mode: true,
    configured: Boolean(clientId),
    connected: isBrowserDriveConnected(),
    previously_connected: getWasPreviouslyConnected(),
    client_id: clientId,
    user_email: isBrowserDriveConnected() ? connectedEmail : connectedEmail || null,
    root_folder_name: getStoredRootFolder(),
    scopes: DRIVE_SCOPES.split(' '),
    origin,
    redirect_uri: origin,
    setup_instructions: [
      `1. En Google Cloud Console abre tu cliente "ClipVault Studio Web".`,
      `2. En "Orígenes autorizados de JavaScript" agrega exactamente: ${origin} y pulsa Guardar.`,
      '3. Pega tu ID de cliente (.apps.googleusercontent.com) abajo y pulsa "Guardar Client ID".',
      '4. Pulsa "Conectar Google Drive" — ¡no necesitas Client Secret ni servidor!',
    ],
    ffmpeg_available: true,
    ffprobe_available: true,
    ffmpeg_version: 'FFmpeg WebAssembly (local en tu dispositivo)',
  }
}

async function driveFetch(path, options = {}, baseUrl = 'https://www.googleapis.com') {
  if (!isBrowserDriveConnected()) {
    const refreshed = await trySilentDriveReconnect()
    if (!refreshed) {
      throw new Error('Google Drive no está conectado. Pulsa "Conectar Google Drive" en la pestaña Drive.')
    }
  }
  const headers = new Headers(options.headers || {})
  headers.set('Authorization', `Bearer ${accessToken}`)
  let res = await fetch(`${baseUrl}${path}`, { ...options, headers })
  if (res.status === 401) {
    accessToken = null
    tokenExpiresAt = 0
    const refreshed = await trySilentDriveReconnect()
    if (refreshed) {
      headers.set('Authorization', `Bearer ${accessToken}`)
      res = await fetch(`${baseUrl}${path}`, { ...options, headers })
    }
  }
  if (res.status === 401) {
    accessToken = null
    tokenExpiresAt = 0
    persistSessionToStorage()
    throw new Error('Tu sesión de Google Drive expiró. Pulsa "Conectar Google Drive" para renovarla.')
  }
  if (!res.ok) {
    const txt = await res.text().catch(() => '')
    throw new Error(`Google Drive API (${res.status}): ${txt.slice(0, 180)}`)
  }
  return res
}

async function driveFetchJson(path, options = {}, baseUrl = 'https://www.googleapis.com') {
  const res = await driveFetch(path, options, baseUrl)
  return res.json()
}

export function sanitizeFolderSlug(title) {
  const normalized = (title || 'Video').normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
  const cleaned = normalized.replace(/[^A-Za-z0-9\s_-]+/g, '').trim()
  return (cleaned.replace(/[\s_]+/g, '-').replace(/^-+|-+$/g, '') || 'Video').slice(0, 64)
}

export function buildProjectFolderName(title, date = new Date()) {
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, '0')
  const d = String(date.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}_${sanitizeFolderSlug(title)}`
}

export function formatMetadataTxt(meta) {
  const lines = [
    '==================================================',
    'CLIPVAULT STUDIO — METADATOS DE PUBLICACIÓN',
    '==================================================',
    `Canal: ${meta.canal || 'Sin asignar'}`,
    `Estado: ${meta.status || 'Borrador'}`,
    `Fecha de creación: ${meta.created_at || ''}`,
    `Última actualización: ${meta.updated_at || ''}`,
    `Fecha planeada de publicación: ${meta.fecha_planeada || 'Sin asignar'}`,
    `Fecha de publicación: ${meta.fecha_publicacion || 'Pendiente'}`,
    '',
    '--- TÍTULO ---',
    meta.title || '',
    '',
    '--- DESCRIPCIÓN ---',
    meta.description || '',
    '',
    '--- MENSAJE FIJADO ---',
    meta.pinned_message || '',
    '',
  ]
  if (meta.notas_internas?.trim()) {
    lines.push('--- NOTAS INTERNAS ---', meta.notas_internas, '')
  }
  lines.push(
    '--- DETALLES TÉCNICOS ---',
    `Archivo original: ${meta.original_filename || ''}`,
    `Timestamp de corte aplicado: ${meta.cut_timestamp != null ? `${Number(meta.cut_timestamp).toFixed(3)} s` : 'N/D'}`,
    `Duración original: ${meta.original_duration != null ? `${Number(meta.original_duration).toFixed(2)} s` : 'N/D'}`,
    `Duración recortada: ${meta.trimmed_duration != null ? `${Number(meta.trimmed_duration).toFixed(2)} s` : 'N/D'}`,
    `Resolución / FPS: ${meta.resolution || 'N/D'} @ ${meta.fps ? `${meta.fps} fps` : 'N/D'}`,
    `Modo de recorte: ${meta.encoding_mode || 'N/D'}`,
    ''
  )
  return lines.join('\n')
}

function readDriveProjectsCache() {
  try {
    const raw = localStorage.getItem(PROJECTS_CACHE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

function writeDriveProjectsCache(byFolderId) {
  try {
    localStorage.setItem(PROJECTS_CACHE_KEY, JSON.stringify(byFolderId))
  } catch {
    // ignore storage quota errors
  }
}

export function getCachedDriveProjectsList() {
  if (!getStoredClientId()) return []
  const map = readDriveProjectsCache()
  return Object.values(map)
    .map((entry) => entry?.project)
    .filter(Boolean)
}

export function upsertCachedDriveProject(project) {
  if (!project?.id || project.source !== 'drive') return
  const map = readDriveProjectsCache()
  map[project.id] = {
    metaModifiedTime: project._metaModifiedTime || new Date().toISOString(),
    project,
  }
  writeDriveProjectsCache(map)
}

export function removeCachedDriveProject(folderId) {
  if (!folderId) return
  const map = readDriveProjectsCache()
  if (map[folderId]) {
    delete map[folderId]
    writeDriveProjectsCache(map)
  }
}

async function runWithConcurrency(items, limit, worker) {
  const results = new Array(items.length)
  let nextIdx = 0
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (nextIdx < items.length) {
      const idx = nextIdx
      nextIdx += 1
      results[idx] = await worker(items[idx], idx)
    }
  })
  await Promise.all(runners)
  return results
}

async function ensureRootFolder(rootFolderName) {
  const target = (rootFolderName || getStoredRootFolder()).trim()
  if (cachedRootFolder.name === target && cachedRootFolder.id) {
    return cachedRootFolder.id
  }
  const escaped = target.replace(/'/g, "\\'")
  const q = encodeURIComponent(
    `name = '${escaped}' and mimeType = '${FOLDER_MIME}' and 'root' in parents and trashed = false`
  )
  const resp = await driveFetchJson(`/drive/v3/files?q=${q}&pageSize=1&fields=files(id,name)`)
  if (resp.files?.length) {
    cachedRootFolder = { name: target, id: resp.files[0].id }
    return resp.files[0].id
  }

  const created = await driveFetchJson('/drive/v3/files?fields=id', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: target, mimeType: FOLDER_MIME, parents: ['root'] }),
  })
  cachedRootFolder = { name: target, id: created.id }
  return created.id
}

async function uploadMultipartFile(metadataObj, contentBlob, contentType, existingFileId = null) {
  const boundary = `clipvault_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`
  const metaPart = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(
    metadataObj
  )}\r\n--${boundary}\r\nContent-Type: ${contentType}\r\n\r\n`
  const endPart = `\r\n--${boundary}--`
  const body = new Blob([metaPart, contentBlob, endPart])

  const path = existingFileId
    ? `/upload/drive/v3/files/${existingFileId}?uploadType=multipart&fields=id,modifiedTime,webViewLink,thumbnailLink`
    : `/upload/drive/v3/files?uploadType=multipart&fields=id,modifiedTime,webViewLink,thumbnailLink`

  return driveFetchJson(
    path,
    {
      method: existingFileId ? 'PATCH' : 'POST',
      headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
      body,
    },
    'https://www.googleapis.com'
  )
}

export async function browseBrowserDriveFolder(parentId = 'root') {
  const safeParent = String(parentId).replace(/'/g, '')
  const q = encodeURIComponent(
    `'${safeParent}' in parents and trashed = false and (mimeType = '${FOLDER_MIME}' or mimeType contains 'video/')`
  )
  const resp = await driveFetchJson(
    `/drive/v3/files?q=${q}&pageSize=100&orderBy=folder,modifiedTime%20desc&fields=files(id,name,mimeType,size,modifiedTime,thumbnailLink)`
  )
  const items = (resp.files || []).map((f) => ({
    id: f.id,
    name: f.name,
    mime_type: f.mimeType,
    is_folder: f.mimeType === FOLDER_MIME,
    size_bytes: f.size ? Number(f.size) : null,
    modified_time: f.modifiedTime || null,
    thumbnail_link: f.thumbnailLink || null,
  }))
  return { parent_id: parentId, items }
}

function cacheVideoBlob(fileId, blob) {
  if (!fileId || !blob) return
  if (videoBlobSessionCache.size >= 3 && !videoBlobSessionCache.has(fileId)) {
    const oldestKey = videoBlobSessionCache.keys().next().value
    videoBlobSessionCache.delete(oldestKey)
  }
  videoBlobSessionCache.set(fileId, blob)
}

export async function downloadDriveFileBlob(fileId) {
  if (videoBlobSessionCache.has(fileId)) {
    return videoBlobSessionCache.get(fileId)
  }
  const res = await driveFetch(`/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`)
  const blob = await res.blob()
  cacheVideoBlob(fileId, blob)
  return blob
}

function normalizePlatforms(raw) {
  const obj = raw || {}
  return {
    tiktok: Boolean(obj.tiktok),
    shorts: Boolean(obj.shorts),
    reels: Boolean(obj.reels),
  }
}

export async function uploadProjectToBrowserDrive(videoBlob, metadata, folderName, rootFolderName) {
  const rootId = await ensureRootFolder(rootFolderName)
  const projectFolderName = folderName || buildProjectFolderName(metadata.title)

  const subfolder = await driveFetchJson('/drive/v3/files?fields=id,name,webViewLink', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: projectFolderName,
      mimeType: FOLDER_MIME,
      parents: [rootId],
      appProperties: {
        clipvault_project: 'true',
        clipvault_status: metadata.status || 'Borrador',
      },
    }),
  })

  const cleanMeta = {
    ...metadata,
    plataformas: normalizePlatforms(metadata.plataformas),
  }

  // Upload video + metadatos.json + metadatos.txt in parallel!
  const jsonBlob = new Blob([JSON.stringify(cleanMeta, null, 2)], { type: 'application/json' })
  const txtBlob = new Blob([formatMetadataTxt(cleanMeta)], { type: 'text/plain; charset=utf-8' })

  const [videoFile, jsonFile, txtFile] = await Promise.all([
    uploadMultipartFile({ name: 'video_editado.mp4', parents: [subfolder.id] }, videoBlob, 'video/mp4'),
    uploadMultipartFile({ name: 'metadatos.json', parents: [subfolder.id] }, jsonBlob, 'application/json'),
    uploadMultipartFile(
      { name: 'metadatos.txt', parents: [subfolder.id] },
      txtBlob,
      'text/plain; charset=utf-8'
    ),
  ])

  // Pre-warm session cache so immediate playback/download doesn't re-fetch from Drive
  cacheVideoBlob(videoFile.id, videoBlob)

  const project = {
    id: subfolder.id,
    folder_id: subfolder.id,
    folder_name: projectFolderName,
    title: cleanMeta.title,
    description: cleanMeta.description || '',
    pinned_message: cleanMeta.pinned_message || '',
    status: cleanMeta.status || 'Borrador',
    created_at: cleanMeta.created_at,
    updated_at: cleanMeta.updated_at,
    fecha_planeada: cleanMeta.fecha_planeada || null,
    fecha_publicacion: cleanMeta.fecha_publicacion || null,
    notas_internas: cleanMeta.notas_internas || null,
    canal: cleanMeta.canal || null,
    plataformas: cleanMeta.plataformas,
    cut_timestamp: cleanMeta.cut_timestamp ?? null,
    original_duration: cleanMeta.original_duration ?? null,
    trimmed_duration: cleanMeta.trimmed_duration ?? null,
    original_filename: cleanMeta.original_filename || null,
    encoding_mode: cleanMeta.encoding_mode || null,
    resolution: cleanMeta.resolution || null,
    fps: cleanMeta.fps ?? null,
    video_file_id: videoFile.id,
    video_web_view_link: videoFile.webViewLink || null,
    folder_web_view_link: subfolder.webViewLink || null,
    thumbnail_url: videoFile.thumbnailLink || null,
    source: 'drive',
    _metaFileId: jsonFile?.id || null,
    _txtFileId: txtFile?.id || null,
    _metaModifiedTime: jsonFile?.modifiedTime || cleanMeta.updated_at,
  }
  upsertCachedDriveProject(project)
  return project
}

export async function listBrowserDriveProjects() {
  if (!isBrowserDriveConnected()) return []
  const rootId = await ensureRootFolder()
  const q = encodeURIComponent(`'${rootId}' in parents and mimeType = '${FOLDER_MIME}' and trashed = false`)

  const folders = []
  let folderPageToken = null
  let folderPages = 0
  do {
    const ptParam = folderPageToken ? `&pageToken=${encodeURIComponent(folderPageToken)}` : ''
    const foldersResp = await driveFetchJson(
      `/drive/v3/files?q=${q}&pageSize=1000${ptParam}&orderBy=createdTime%20desc&fields=nextPageToken,files(id,name,createdTime,modifiedTime,webViewLink)`
    )
    if (foldersResp.files?.length) {
      folders.push(...foldersResp.files)
    }
    folderPageToken = foldersResp.nextPageToken || null
    folderPages += 1
  } while (folderPageToken && folderPages < 5)

  if (folders.length === 0) {
    writeDriveProjectsCache({})
    return []
  }

  const folderIdSet = new Set(folders.map((f) => f.id))
  const childrenByFolder = new Map()

  // Batch-fetch all ClipVault project children in 1 request instead of N separate folder queries!
  try {
    const batchQ = encodeURIComponent(
      "(name = 'metadatos.json' or name = 'metadatos.txt' or name = 'video_editado.mp4') and trashed = false"
    )
    let pageToken = null
    let pages = 0
    do {
      const ptParam = pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''
      const batchResp = await driveFetchJson(
        `/drive/v3/files?q=${batchQ}&pageSize=1000${ptParam}&fields=nextPageToken,files(id,name,parents,modifiedTime,webViewLink,thumbnailLink)`
      )
      for (const f of batchResp.files || []) {
        const parentId = f.parents?.[0]
        if (!parentId || !folderIdSet.has(parentId)) continue
        if (!childrenByFolder.has(parentId)) childrenByFolder.set(parentId, {})
        childrenByFolder.get(parentId)[f.name] = f
      }
      pageToken = batchResp.nextPageToken || null
      pages += 1
    } while (pageToken && pages < 5)
  } catch {
    // If batch query fails for any reason, per-folder fallback below handles it transparently
  }

  const prevCache = readDriveProjectsCache()
  const nextCache = {}

  // Download ONLY changed/new metadatos.json files in parallel (8 concurrent workers)
  const results = await runWithConcurrency(folders, 8, async (folder) => {
    let map = childrenByFolder.get(folder.id)
    if (!map) {
      const cq = encodeURIComponent(`'${folder.id}' in parents and trashed = false`)
      const childrenResp = await driveFetchJson(
        `/drive/v3/files?q=${cq}&pageSize=10&fields=files(id,name,modifiedTime,webViewLink,thumbnailLink)`
      )
      map = {}
      for (const c of childrenResp.files || []) map[c.name] = c
    }

    const metaFile = map['metadatos.json']
    const videoFile = map['video_editado.mp4']
    const cached = prevCache[folder.id]

    // Reuse cached metadata if metadatos.json has the exact same modifiedTime!
    if (
      cached?.project &&
      metaFile?.modifiedTime &&
      cached.metaModifiedTime === metaFile.modifiedTime
    ) {
      const refreshed = {
        ...cached.project,
        video_file_id: videoFile?.id || cached.project.video_file_id || null,
        video_web_view_link: videoFile?.webViewLink || cached.project.video_web_view_link || null,
        thumbnail_url: videoFile?.thumbnailLink || cached.project.thumbnail_url || null,
        folder_web_view_link: folder.webViewLink || cached.project.folder_web_view_link || null,
        _metaFileId: metaFile.id,
        _txtFileId: map['metadatos.txt']?.id || null,
        _metaModifiedTime: metaFile.modifiedTime,
      }
      nextCache[folder.id] = { metaModifiedTime: metaFile.modifiedTime, project: refreshed }
      return refreshed
    }

    let meta = {
      title: folder.name,
      description: '',
      pinned_message: '',
      status: 'Borrador',
      created_at: folder.createdTime || '',
      updated_at: folder.modifiedTime || '',
    }
    if (metaFile) {
      try {
        const res = await driveFetch(`/drive/v3/files/${metaFile.id}?alt=media`)
        const parsed = await res.json()
        meta = { ...meta, ...parsed }
      } catch {
        // fall back to folder metadata
      }
    }

    const project = {
      id: folder.id,
      folder_id: folder.id,
      folder_name: folder.name,
      title: meta.title || folder.name,
      description: meta.description || '',
      pinned_message: meta.pinned_message || '',
      status: meta.status || 'Borrador',
      created_at: meta.created_at || folder.createdTime || '',
      updated_at: meta.updated_at || folder.modifiedTime || '',
      fecha_planeada: meta.fecha_planeada || null,
      fecha_publicacion: meta.fecha_publicacion || null,
      notas_internas: meta.notas_internas || null,
      canal: meta.canal || null,
      plataformas: normalizePlatforms(meta.plataformas),
      cut_timestamp: meta.cut_timestamp ?? null,
      original_duration: meta.original_duration ?? null,
      trimmed_duration: meta.trimmed_duration ?? null,
      original_filename: meta.original_filename || null,
      encoding_mode: meta.encoding_mode || null,
      resolution: meta.resolution || null,
      fps: meta.fps ?? null,
      video_file_id: videoFile?.id || null,
      video_web_view_link: videoFile?.webViewLink || null,
      folder_web_view_link: folder.webViewLink || null,
      thumbnail_url: videoFile?.thumbnailLink || null,
      source: 'drive',
      _metaFileId: metaFile?.id || null,
      _txtFileId: map['metadatos.txt']?.id || null,
      _metaModifiedTime: metaFile?.modifiedTime || folder.modifiedTime || '',
    }
    nextCache[folder.id] = {
      metaModifiedTime: project._metaModifiedTime,
      project,
    }
    return project
  })

  writeDriveProjectsCache(nextCache)
  return results.filter(Boolean)
}

export async function updateBrowserDriveMetadata(folderId, payload) {
  const prevCache = readDriveProjectsCache()
  const cachedProj = prevCache[folderId]?.project

  let folderName = cachedProj?.folder_name || ''
  let folderLink = cachedProj?.folder_web_view_link || null
  let folderCreated = cachedProj?.created_at || ''
  let metaFileId = cachedProj?._metaFileId || null
  let txtFileId = cachedProj?._txtFileId || null
  let videoFile = cachedProj?.video_file_id
    ? {
        id: cachedProj.video_file_id,
        webViewLink: cachedProj.video_web_view_link,
        thumbnailLink: cachedProj.thumbnail_url,
      }
    : null
  let existing = cachedProj ? { ...cachedProj } : {}

  // Only list folder children if we don't already have cached file IDs
  if (!metaFileId || !txtFileId) {
    const [folder, childrenResp] = await Promise.all([
      driveFetchJson(`/drive/v3/files/${folderId}?fields=id,name,webViewLink,createdTime`),
      driveFetchJson(
        `/drive/v3/files?q=${encodeURIComponent(`'${folderId}' in parents and trashed = false`)}&pageSize=10&fields=files(id,name,webViewLink,thumbnailLink)`
      ),
    ])
    folderName = folder.name
    folderLink = folder.webViewLink || null
    folderCreated = folder.createdTime || ''
    const map = {}
    for (const c of childrenResp.files || []) map[c.name] = c
    metaFileId = map['metadatos.json']?.id || null
    txtFileId = map['metadatos.txt']?.id || null
    videoFile = map['video_editado.mp4'] || videoFile

    if (metaFileId && !cachedProj) {
      try {
        const res = await driveFetch(`/drive/v3/files/${metaFileId}?alt=media`)
        existing = await res.json()
      } catch {
        existing = {}
      }
    }
  }

  const nowIso = new Date().toISOString()
  let publishedAt = payload.fecha_publicacion || null
  if (payload.status === 'Publicado') {
    if (!publishedAt) {
      publishedAt =
        existing.status === 'Publicado' && existing.fecha_publicacion
          ? existing.fecha_publicacion
          : nowIso
    }
  } else {
    publishedAt = null
  }

  const updatedMeta = {
    title: payload.title,
    description: payload.description || '',
    pinned_message: payload.pinned_message || '',
    status: payload.status || 'Borrador',
    fecha_planeada: payload.fecha_planeada || null,
    fecha_publicacion: publishedAt,
    notas_internas: payload.notas_internas || null,
    canal: payload.canal !== undefined ? payload.canal || null : existing.canal || null,
    plataformas: normalizePlatforms(
      payload.plataformas !== undefined ? payload.plataformas : existing.plataformas
    ),
    created_at: existing.created_at || folderCreated || nowIso,
    updated_at: nowIso,
    cut_timestamp: existing.cut_timestamp ?? null,
    original_duration: existing.original_duration ?? null,
    trimmed_duration: existing.trimmed_duration ?? null,
    original_filename: existing.original_filename || null,
    encoding_mode: existing.encoding_mode || null,
    resolution: existing.resolution || null,
    fps: existing.fps ?? null,
  }

  // Update metadatos.json and metadatos.txt in PARALLEL (never re-uploads video_editado.mp4)
  const jsonBlob = new Blob([JSON.stringify(updatedMeta, null, 2)], { type: 'application/json' })
  const txtBlob = new Blob([formatMetadataTxt(updatedMeta)], { type: 'text/plain; charset=utf-8' })

  const [jsonRes, txtRes] = await Promise.all([
    metaFileId
      ? uploadMultipartFile({}, jsonBlob, 'application/json', metaFileId)
      : uploadMultipartFile({ name: 'metadatos.json', parents: [folderId] }, jsonBlob, 'application/json'),
    txtFileId
      ? uploadMultipartFile({}, txtBlob, 'text/plain; charset=utf-8', txtFileId)
      : uploadMultipartFile({ name: 'metadatos.txt', parents: [folderId] }, txtBlob, 'text/plain; charset=utf-8'),
  ])

  const updatedProject = {
    id: folderId,
    folder_id: folderId,
    folder_name: folderName,
    ...updatedMeta,
    video_file_id: videoFile?.id || null,
    video_web_view_link: videoFile?.webViewLink || null,
    folder_web_view_link: folderLink,
    thumbnail_url: videoFile?.thumbnailLink || null,
    source: 'drive',
    _metaFileId: jsonRes?.id || metaFileId,
    _txtFileId: txtRes?.id || txtFileId,
    _metaModifiedTime: jsonRes?.modifiedTime || nowIso,
  }
  upsertCachedDriveProject(updatedProject)
  return updatedProject
}

export async function trashBrowserDriveProject(folderId) {
  await driveFetchJson(`/drive/v3/files/${encodeURIComponent(folderId)}?fields=id,trashed`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ trashed: true }),
  })
  removeCachedDriveProject(folderId)
  return true
}

export async function updateBrowserDriveProjectVideo(
  folderId,
  newVideoBlob,
  videoMetaUpdates = {},
  fallbackThumbnailUrl = null
) {
  const prevCache = readDriveProjectsCache()
  const cachedProj = prevCache[folderId]?.project

  let folderName = cachedProj?.folder_name || ''
  let folderLink = cachedProj?.folder_web_view_link || null
  let folderCreated = cachedProj?.created_at || ''
  let metaFileId = cachedProj?._metaFileId || null
  let txtFileId = cachedProj?._txtFileId || null
  let videoFileId = cachedProj?.video_file_id || null
  let videoWebViewLink = cachedProj?.video_web_view_link || null
  let existing = cachedProj ? { ...cachedProj } : {}

  if (!videoFileId || !metaFileId || !txtFileId) {
    const [folder, childrenResp] = await Promise.all([
      driveFetchJson(`/drive/v3/files/${folderId}?fields=id,name,webViewLink,createdTime`),
      driveFetchJson(
        `/drive/v3/files?q=${encodeURIComponent(`'${folderId}' in parents and trashed = false`)}&pageSize=10&fields=files(id,name,webViewLink,thumbnailLink)`
      ),
    ])
    folderName = folder.name
    folderLink = folder.webViewLink || null
    folderCreated = folder.createdTime || ''
    const map = {}
    for (const c of childrenResp.files || []) map[c.name] = c
    metaFileId = map['metadatos.json']?.id || metaFileId
    txtFileId = map['metadatos.txt']?.id || txtFileId
    videoFileId = map['video_editado.mp4']?.id || videoFileId
    videoWebViewLink = map['video_editado.mp4']?.webViewLink || videoWebViewLink

    if (metaFileId && !cachedProj) {
      try {
        const res = await driveFetch(`/drive/v3/files/${metaFileId}?alt=media`)
        existing = await res.json()
      } catch {
        existing = {}
      }
    }
  }

  const nowIso = new Date().toISOString()
  const updatedMeta = {
    title: existing.title || folderName || 'Sin título',
    description: existing.description || '',
    pinned_message: existing.pinned_message || '',
    status: existing.status || 'Borrador',
    fecha_planeada: existing.fecha_planeada || null,
    fecha_publicacion: existing.fecha_publicacion || null,
    notas_internas: existing.notas_internas || null,
    canal: existing.canal || null,
    plataformas: normalizePlatforms(existing.plataformas),
    created_at: existing.created_at || folderCreated || nowIso,
    updated_at: nowIso,
    cut_timestamp: videoMetaUpdates.cut_timestamp ?? existing.cut_timestamp ?? null,
    original_duration: videoMetaUpdates.original_duration ?? existing.original_duration ?? null,
    trimmed_duration: videoMetaUpdates.trimmed_duration ?? existing.trimmed_duration ?? null,
    original_filename: videoMetaUpdates.original_filename || existing.original_filename || null,
    encoding_mode: videoMetaUpdates.encoding_mode || existing.encoding_mode || null,
    resolution: videoMetaUpdates.resolution || existing.resolution || null,
    fps: videoMetaUpdates.fps ?? existing.fps ?? null,
  }

  const jsonBlob = new Blob([JSON.stringify(updatedMeta, null, 2)], { type: 'application/json' })
  const txtBlob = new Blob([formatMetadataTxt(updatedMeta)], { type: 'text/plain; charset=utf-8' })

  const [videoRes, jsonRes, txtRes] = await Promise.all([
    videoFileId
      ? uploadMultipartFile({}, newVideoBlob, 'video/mp4', videoFileId)
      : uploadMultipartFile({ name: 'video_editado.mp4', parents: [folderId] }, newVideoBlob, 'video/mp4'),
    metaFileId
      ? uploadMultipartFile({}, jsonBlob, 'application/json', metaFileId)
      : uploadMultipartFile({ name: 'metadatos.json', parents: [folderId] }, jsonBlob, 'application/json'),
    txtFileId
      ? uploadMultipartFile({}, txtBlob, 'text/plain; charset=utf-8', txtFileId)
      : uploadMultipartFile({ name: 'metadatos.txt', parents: [folderId] }, txtBlob, 'text/plain; charset=utf-8'),
  ])

  const finalVideoId = videoRes?.id || videoFileId
  if (finalVideoId) {
    cacheVideoBlob(finalVideoId, newVideoBlob)
  }

  const updatedProject = {
    id: folderId,
    folder_id: folderId,
    folder_name: folderName,
    ...updatedMeta,
    video_file_id: finalVideoId || null,
    video_web_view_link: videoRes?.webViewLink || videoWebViewLink || null,
    folder_web_view_link: folderLink,
    thumbnail_url: fallbackThumbnailUrl || videoRes?.thumbnailLink || cachedProj?.thumbnail_url || null,
    source: 'drive',
    _metaFileId: jsonRes?.id || metaFileId,
    _txtFileId: txtRes?.id || txtFileId,
    _metaModifiedTime: jsonRes?.modifiedTime || nowIso,
  }
  upsertCachedDriveProject(updatedProject)
  return updatedProject
}


