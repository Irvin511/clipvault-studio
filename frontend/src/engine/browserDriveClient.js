const CLIENT_ID_KEY = 'clipvault_google_client_id'
const ROOT_FOLDER_KEY = 'clipvault_drive_root_folder'
const TOKEN_STORAGE_KEY = 'clipvault_drive_session_v1'
const FOLDER_MIME = 'application/vnd.google-apps.folder'
const DRIVE_SCOPES =
  'https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/drive.readonly'

let accessToken = null
let tokenExpiresAt = 0
let connectedEmail = null
let gsiLoadedPromise = null
let silentRefreshPromise = null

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
  localStorage.removeItem(TOKEN_STORAGE_KEY)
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

async function ensureRootFolder(rootFolderName) {
  const target = (rootFolderName || getStoredRootFolder()).trim()
  const escaped = target.replace(/'/g, "\\'")
  const q = encodeURIComponent(
    `name = '${escaped}' and mimeType = '${FOLDER_MIME}' and 'root' in parents and trashed = false`
  )
  const resp = await driveFetchJson(`/drive/v3/files?q=${q}&pageSize=1&fields=files(id,name)`)
  if (resp.files?.length) return resp.files[0].id

  const created = await driveFetchJson('/drive/v3/files?fields=id', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: target, mimeType: FOLDER_MIME, parents: ['root'] }),
  })
  return created.id
}

async function uploadMultipartFile(metadataObj, contentBlob, contentType, existingFileId = null) {
  const boundary = `clipvault_${Date.now()}`
  const metaPart = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(
    metadataObj
  )}\r\n--${boundary}\r\nContent-Type: ${contentType}\r\n\r\n`
  const endPart = `\r\n--${boundary}--`
  const body = new Blob([metaPart, contentBlob, endPart])

  const path = existingFileId
    ? `/upload/drive/v3/files/${existingFileId}?uploadType=multipart&fields=id,webViewLink,thumbnailLink`
    : `/upload/drive/v3/files?uploadType=multipart&fields=id,webViewLink,thumbnailLink`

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

export async function downloadDriveFileBlob(fileId) {
  const res = await driveFetch(`/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`)
  return res.blob()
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

  // 1. Upload video_editado.mp4
  const videoFile = await uploadMultipartFile(
    { name: 'video_editado.mp4', parents: [subfolder.id] },
    videoBlob,
    'video/mp4'
  )

  const cleanMeta = {
    ...metadata,
    plataformas: normalizePlatforms(metadata.plataformas),
  }

  // 2. Upload metadatos.json
  const jsonBlob = new Blob([JSON.stringify(cleanMeta, null, 2)], { type: 'application/json' })
  await uploadMultipartFile(
    { name: 'metadatos.json', parents: [subfolder.id] },
    jsonBlob,
    'application/json'
  )

  // 3. Upload metadatos.txt
  const txtBlob = new Blob([formatMetadataTxt(cleanMeta)], { type: 'text/plain; charset=utf-8' })
  await uploadMultipartFile(
    { name: 'metadatos.txt', parents: [subfolder.id] },
    txtBlob,
    'text/plain; charset=utf-8'
  )

  return {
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
  }
}

export async function listBrowserDriveProjects() {
  if (!isBrowserDriveConnected()) return []
  const rootId = await ensureRootFolder()
  const q = encodeURIComponent(`'${rootId}' in parents and mimeType = '${FOLDER_MIME}' and trashed = false`)
  const foldersResp = await driveFetchJson(
    `/drive/v3/files?q=${q}&pageSize=100&orderBy=createdTime%20desc&fields=files(id,name,createdTime,modifiedTime,webViewLink)`
  )

  const results = []
  for (const folder of foldersResp.files || []) {
    const cq = encodeURIComponent(`'${folder.id}' in parents and trashed = false`)
    const childrenResp = await driveFetchJson(
      `/drive/v3/files?q=${cq}&pageSize=20&fields=files(id,name,webViewLink,thumbnailLink)`
    )
    const map = {}
    for (const c of childrenResp.files || []) map[c.name] = c

    let meta = {
      title: folder.name,
      description: '',
      pinned_message: '',
      status: 'Borrador',
      created_at: folder.createdTime || '',
      updated_at: folder.modifiedTime || '',
    }
    if (map['metadatos.json']) {
      try {
        const res = await driveFetch(`/drive/v3/files/${map['metadatos.json'].id}?alt=media`)
        const parsed = await res.json()
        meta = { ...meta, ...parsed }
      } catch {
        // fall back to folder metadata
      }
    }

    results.push({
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
      video_file_id: map['video_editado.mp4']?.id || null,
      video_web_view_link: map['video_editado.mp4']?.webViewLink || null,
      folder_web_view_link: folder.webViewLink || null,
      thumbnail_url: map['video_editado.mp4']?.thumbnailLink || null,
      source: 'drive',
    })
  }
  return results
}

export async function updateBrowserDriveMetadata(folderId, payload) {
  const folder = await driveFetchJson(`/drive/v3/files/${folderId}?fields=id,name,webViewLink,createdTime`)
  const cq = encodeURIComponent(`'${folderId}' in parents and trashed = false`)
  const childrenResp = await driveFetchJson(
    `/drive/v3/files?q=${cq}&pageSize=20&fields=files(id,name,webViewLink,thumbnailLink)`
  )
  const map = {}
  for (const c of childrenResp.files || []) map[c.name] = c

  let existing = {}
  if (map['metadatos.json']) {
    try {
      const res = await driveFetch(`/drive/v3/files/${map['metadatos.json'].id}?alt=media`)
      existing = await res.json()
    } catch {
      existing = {}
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
    ...existing,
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
    created_at: existing.created_at || folder.createdTime || nowIso,
    updated_at: nowIso,
  }

  // Update ONLY metadatos.json and metadatos.txt (never re-uploads video_editado.mp4)
  const jsonBlob = new Blob([JSON.stringify(updatedMeta, null, 2)], { type: 'application/json' })
  if (map['metadatos.json']) {
    await uploadMultipartFile({}, jsonBlob, 'application/json', map['metadatos.json'].id)
  } else {
    await uploadMultipartFile({ name: 'metadatos.json', parents: [folderId] }, jsonBlob, 'application/json')
  }

  const txtBlob = new Blob([formatMetadataTxt(updatedMeta)], { type: 'text/plain; charset=utf-8' })
  if (map['metadatos.txt']) {
    await uploadMultipartFile({}, txtBlob, 'text/plain; charset=utf-8', map['metadatos.txt'].id)
  } else {
    await uploadMultipartFile({ name: 'metadatos.txt', parents: [folderId] }, txtBlob, 'text/plain; charset=utf-8')
  }

  return {
    id: folderId,
    folder_id: folderId,
    folder_name: folder.name,
    ...updatedMeta,
    video_file_id: map['video_editado.mp4']?.id || null,
    video_web_view_link: map['video_editado.mp4']?.webViewLink || null,
    folder_web_view_link: folder.webViewLink || null,
    thumbnail_url: map['video_editado.mp4']?.thumbnailLink || null,
    source: 'drive',
  }
}

export async function trashBrowserDriveProject(folderId) {
  await driveFetchJson(`/drive/v3/files/${encodeURIComponent(folderId)}?fields=id,trashed`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ trashed: true }),
  })
  return true
}

