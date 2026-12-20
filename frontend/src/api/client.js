import {
  browseBrowserDriveFolder,
  buildProjectFolderName,
  connectBrowserDrive,
  disconnectBrowserDrive,
  downloadDriveFileBlob,
  getBrowserDriveStatus,
  getCachedDriveProjectsList,
  isBrowserDriveConnected,
  listBrowserDriveProjects,
  setStoredClientId,
  setStoredRootFolder,
  trashBrowserDriveProject,
  updateBrowserDriveMetadata,
  updateBrowserDriveProjectVideo,
  uploadProjectToBrowserDrive,
} from '../engine/browserDriveClient'
import {
  deleteLocalProject,
  getLocalProject,
  getLocalStorageSummary,
  listLocalProjects,
  putLocalProject,
} from '../engine/localVaultDb'
import {
  analyzeOutroInBrowser,
  getActiveVideoRecord,
  registerLocalVideoBlob,
  releaseActiveVideos,
  trimVideoInBrowser,
  trimVideoRangeInBrowser,
} from '../engine/localVideoEngine'

export const IS_STANDALONE =
  import.meta.env.VITE_STANDALONE_MODE === 'true' ||
  (typeof window !== 'undefined' && window.location.hostname.endsWith('.github.io'))

const API_BASE = (import.meta.env.VITE_API_BASE_URL || '').replace(/\/$/, '')

export function resolveApiUrl(path) {
  if (!path) return ''
  if (
    path.startsWith('http://') ||
    path.startsWith('https://') ||
    path.startsWith('blob:') ||
    path.startsWith('data:')
  ) {
    return path
  }
  return `${API_BASE}${path}`
}

async function parseError(response) {
  try {
    const data = await response.json()
    if (typeof data?.detail === 'string') return data.detail
    if (data?.detail?.error) return data.detail.error
    if (data?.message) return data.message
  } catch {
    // ignore JSON parse failure
  }
  return `Error del servidor (${response.status})`
}

async function requestJson(path, options = {}) {
  const res = await fetch(resolveApiUrl(path), options)
  if (!res.ok) {
    const msg = await parseError(res)
    const err = new Error(msg)
    err.status = res.status
    throw err
  }
  return res.json()
}

function normalizePlatforms(raw) {
  const obj = raw || {}
  return {
    tiktok: Boolean(obj.tiktok),
    shorts: Boolean(obj.shorts),
    reels: Boolean(obj.reels),
  }
}

function localRecordToProjectItem(rec) {
  const meta = rec.metadata || {}
  return {
    id: rec.id,
    folder_id: null,
    folder_name: rec.folder_name,
    title: meta.title || 'Sin título',
    description: meta.description || '',
    pinned_message: meta.pinned_message || '',
    status: meta.status || 'Borrador',
    created_at: meta.created_at || rec.saved_at || '',
    updated_at: meta.updated_at || rec.saved_at || '',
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
    thumbnail_url: rec.thumbnail_data_url || null,
    local_size_bytes: rec.video_blob?.size || null,
    source: 'pending_cache',
    sync_error: rec.sync_error || null,
    pending_job_id: rec.id,
  }
}

const standaloneApi = {
  async getDriveStatus() {
    return getBrowserDriveStatus()
  },

  async saveGoogleClientId(clientId) {
    setStoredClientId(clientId)
    return { ok: true, message: 'Client ID guardado de forma local en este dispositivo ✓' }
  },

  async connectDriveDirect() {
    return connectBrowserDrive()
  },

  async getDriveAuthUrl() {
    await connectBrowserDrive()
    return { connected: true }
  },

  async disconnectDrive() {
    disconnectBrowserDrive()
    return { ok: true, message: 'Sesión de Google Drive desconectada.' }
  },

  async updateRootFolder(rootFolderName) {
    const updated = setStoredRootFolder(rootFolderName)
    return { ok: true, message: `Carpeta raíz configurada en '${updated}/'.` }
  },

  async browseDriveFolder(parentId = 'root') {
    return browseBrowserDriveFolder(parentId)
  },

  async importFromDrive(fileId, fileName) {
    const blob = await downloadDriveFileBlob(fileId)
    return registerLocalVideoBlob(blob, fileName || `${fileId}.mp4`)
  },

  async uploadVideo(file) {
    return registerLocalVideoBlob(file, file.name)
  },

  async analyzeOutro(videoId) {
    return analyzeOutroInBrowser(videoId)
  },

  async trimVideo(videoId, cutTime, mode = 'auto') {
    return trimVideoInBrowser(videoId, cutTime, mode)
  },

  async trimVideoRange(videoId, startTime, endTime, mode = 'auto') {
    return trimVideoRangeInBrowser(videoId, startTime, endTime, mode)
  },

  async saveProject(payload) {
    const rec = getActiveVideoRecord(payload.trimmed_video_id)
    if (!rec) {
      throw new Error('El video recortado ya no está en memoria. Vuelve a recortar el video.')
    }

    const now = new Date()
    const nowIso = now.toISOString()
    const folderName = buildProjectFolderName(payload.title, now)
    const publishedAt =
      payload.status === 'Publicado' ? payload.fecha_publicacion || nowIso : payload.fecha_publicacion || null

    const metadata = {
      title: payload.title,
      description: payload.description || '',
      pinned_message: payload.pinned_message || '',
      status: payload.status || 'Borrador',
      fecha_planeada: payload.fecha_planeada || null,
      fecha_publicacion: publishedAt,
      notas_internas: payload.notas_internas || null,
      canal: payload.canal || null,
      plataformas: normalizePlatforms(payload.plataformas),
      created_at: nowIso,
      updated_at: nowIso,
      cut_timestamp: payload.cut_timestamp,
      original_duration: payload.original_duration,
      trimmed_duration: payload.trimmed_duration,
      original_filename: payload.original_filename,
      encoding_mode: payload.encoding_mode,
      resolution: payload.resolution,
      fps: payload.fps,
    }

    if (isBrowserDriveConnected()) {
      try {
        const driveProject = await uploadProjectToBrowserDrive(
          rec.blob,
          metadata,
          folderName,
          payload.root_folder_name
        )
        releaseActiveVideos([payload.trimmed_video_id, payload.source_video_id])
        return {
          synced: true,
          project: driveProject,
          temp_cleaned: true,
          message: `Guardado en Google Drive (${folderName}/) ✓`,
        }
      } catch (err) {
        const jobId = `pending_${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36).slice(-4)}`
        const savedLocal = await putLocalProject({
          id: jobId,
          folder_name: folderName,
          root_folder_name: payload.root_folder_name || 'ClipVault_Videos',
          video_blob: rec.blob,
          thumbnail_data_url: rec.thumbnailUrl,
          metadata,
          sync_error: err.message,
          saved_at: nowIso,
        })
        releaseActiveVideos([payload.trimmed_video_id, payload.source_video_id])
        return {
          synced: false,
          project: localRecordToProjectItem(savedLocal),
          pending_job_id: jobId,
          temp_cleaned: false,
          error: err.message,
          message: 'No se pudo subir a Drive. Guardado en tu repositorio local para reintentar.',
        }
      }
    }

    // Drive not connected yet -> store cleanly in device IndexedDB repository!
    const jobId = `pending_${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36).slice(-4)}`
    const savedLocal = await putLocalProject({
      id: jobId,
      folder_name: folderName,
      root_folder_name: payload.root_folder_name || 'ClipVault_Videos',
      video_blob: rec.blob,
      thumbnail_data_url: rec.thumbnailUrl,
      metadata,
      sync_error: 'Google Drive no conectado aún. Conecta Drive cuando quieras sincronizarlo a la nube.',
      saved_at: nowIso,
    })
    releaseActiveVideos([payload.trimmed_video_id, payload.source_video_id])
    return {
      synced: false,
      project: localRecordToProjectItem(savedLocal),
      pending_job_id: jobId,
      temp_cleaned: false,
      message: 'Guardado en tu Repositorio local ✓ Puedes conectarlo a Google Drive cuando gustes.',
    }
  },

  async getCachedProjects(status = null) {
    const localRecs = await listLocalProjects()
    const items = localRecs.map(localRecordToProjectItem)
    if (isBrowserDriveConnected()) {
      items.push(...getCachedDriveProjectsList())
    }
    const filtered = status ? items.filter((i) => i.status === status) : items
    filtered.sort((a, b) => (b.updated_at || b.created_at || '').localeCompare(a.updated_at || a.created_at || ''))
    return filtered
  },

  async listProjects(status = null) {
    const localRecs = await listLocalProjects()
    const items = localRecs.map(localRecordToProjectItem)

    if (isBrowserDriveConnected()) {
      try {
        const driveItems = await listBrowserDriveProjects()
        items.push(...driveItems)
      } catch {
        // Fall back to cached Drive items so the library stays usable on flaky mobile connections
        items.push(...getCachedDriveProjectsList())
      }
    }

    const filtered = status ? items.filter((i) => i.status === status) : items
    filtered.sort((a, b) => (b.updated_at || b.created_at || '').localeCompare(a.updated_at || a.created_at || ''))
    return filtered
  },

  async updateProjectMetadata(projectId, payload) {
    if (projectId.startsWith('pending_')) {
      const rec = await getLocalProject(projectId)
      if (!rec) throw new Error('Proyecto local no encontrado.')
      const nowIso = new Date().toISOString()
      const prevStatus = rec.metadata?.status
      let publishedAt = payload.fecha_publicacion || null
      if (payload.status === 'Publicado') {
        if (!publishedAt) {
          publishedAt =
            prevStatus === 'Publicado' && rec.metadata?.fecha_publicacion
              ? rec.metadata.fecha_publicacion
              : nowIso
        }
      } else {
        publishedAt = null
      }

      rec.metadata = {
        ...rec.metadata,
        title: payload.title,
        description: payload.description || '',
        pinned_message: payload.pinned_message || '',
        status: payload.status || 'Borrador',
        fecha_planeada: payload.fecha_planeada || null,
        fecha_publicacion: publishedAt,
        notas_internas: payload.notas_internas || null,
        canal: payload.canal !== undefined ? payload.canal || null : rec.metadata?.canal || null,
        plataformas: normalizePlatforms(
          payload.plataformas !== undefined ? payload.plataformas : rec.metadata?.plataformas
        ),
        updated_at: nowIso,
      }
      await putLocalProject(rec)
      return localRecordToProjectItem(rec)
    }

    return updateBrowserDriveMetadata(projectId, payload)
  },

  async replaceProjectVideo(projectId, trimmedVideoId, videoMetaUpdates = {}) {
    const rec = getActiveVideoRecord(trimmedVideoId)
    if (!rec?.blob) {
      throw new Error('El video editado ya no está en memoria. Intenta de nuevo.')
    }

    if (projectId.startsWith('pending_')) {
      const localRec = await getLocalProject(projectId)
      if (!localRec) throw new Error('Proyecto local no encontrado.')
      const nowIso = new Date().toISOString()
      localRec.video_blob = rec.blob
      if (rec.thumbnailUrl) {
        localRec.thumbnail_data_url = rec.thumbnailUrl
      }
      localRec.metadata = {
        ...localRec.metadata,
        cut_timestamp: videoMetaUpdates.cut_timestamp ?? localRec.metadata?.cut_timestamp ?? null,
        original_duration: videoMetaUpdates.original_duration ?? localRec.metadata?.original_duration ?? null,
        trimmed_duration: videoMetaUpdates.trimmed_duration ?? localRec.metadata?.trimmed_duration ?? null,
        original_filename: videoMetaUpdates.original_filename || localRec.metadata?.original_filename || null,
        encoding_mode: videoMetaUpdates.encoding_mode || localRec.metadata?.encoding_mode || null,
        resolution: videoMetaUpdates.resolution || localRec.metadata?.resolution || null,
        fps: videoMetaUpdates.fps ?? localRec.metadata?.fps ?? null,
        updated_at: nowIso,
      }
      await putLocalProject(localRec)
      releaseActiveVideos([trimmedVideoId])
      return localRecordToProjectItem(localRec)
    }

    const updatedProject = await updateBrowserDriveProjectVideo(
      projectId,
      rec.blob,
      videoMetaUpdates,
      rec.thumbnailUrl
    )
    releaseActiveVideos([trimmedVideoId])
    return updatedProject
  },

  async retryPendingSync(jobId) {
    const rec = await getLocalProject(jobId)
    if (!rec || !rec.video_blob) {
      throw new Error('Video local no encontrado en caché.')
    }
    try {
      const driveProject = await uploadProjectToBrowserDrive(
        rec.video_blob,
        rec.metadata,
        rec.folder_name,
        rec.root_folder_name
      )
      await deleteLocalProject(jobId)
      return {
        synced: true,
        project: driveProject,
        temp_cleaned: true,
        message: `Sincronizado con Google Drive (${rec.folder_name}/) y caché liberada ✓`,
      }
    } catch (err) {
      rec.sync_error = err.message
      await putLocalProject(rec)
      return {
        synced: false,
        project: localRecordToProjectItem(rec),
        pending_job_id: jobId,
        temp_cleaned: false,
        error: err.message,
        message: err.message,
      }
    }
  },

  async deletePendingJob(jobId) {
    await deleteLocalProject(jobId)
    return { ok: true, message: 'Video eliminado del repositorio local.' }
  },

  async deleteProject(projectId) {
    if (projectId.startsWith('pending_')) {
      await deleteLocalProject(projectId)
      return { ok: true, message: 'Video eliminado del dispositivo ✓' }
    }
    await trashBrowserDriveProject(projectId)
    return { ok: true, message: 'Video enviado a la papelera de Google Drive ✓' }
  },

  async getLocalStorageSummary() {
    return getLocalStorageSummary()
  },

  async getProjectVideoBlob(project) {
    if (!project) return null
    if (project.source === 'pending_cache' || project.id?.startsWith('pending_')) {
      const rec = await getLocalProject(project.id)
      return rec?.video_blob || null
    }
    if (project.video_file_id) {
      return downloadDriveFileBlob(project.video_file_id)
    }
    return null
  },

  async getProjectVideoUrl(project) {
    const blob = await standaloneApi.getProjectVideoBlob(project)
    return blob ? URL.createObjectURL(blob) : null
  },
}

const backendApi = {
  getDriveStatus() {
    return requestJson('/api/drive/status')
  },

  saveGoogleClientId() {
    return Promise.resolve({ ok: false })
  },

  connectDriveDirect() {
    return requestJson('/api/drive/auth-url')
  },

  getDriveAuthUrl() {
    return requestJson('/api/drive/auth-url')
  },

  disconnectDrive() {
    return requestJson('/api/drive/disconnect', { method: 'POST' })
  },

  updateRootFolder(rootFolderName) {
    return requestJson('/api/drive/root-folder', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ root_folder_name: rootFolderName }),
    })
  },

  browseDriveFolder(parentId = 'root') {
    const params = new URLSearchParams({ parent_id: parentId })
    return requestJson(`/api/drive/folders?${params.toString()}`)
  },

  importFromDrive(fileId, fileName) {
    return requestJson('/api/drive/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ file_id: fileId, file_name: fileName }),
    })
  },

  uploadVideo(file) {
    const form = new FormData()
    form.append('file', file)
    return requestJson('/api/videos/upload', {
      method: 'POST',
      body: form,
    })
  },

  analyzeOutro(videoId) {
    return requestJson('/api/analyze-outro', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ video_id: videoId }),
    })
  },

  trimVideo(videoId, cutTime, mode = 'auto') {
    return requestJson('/api/trim-video', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ video_id: videoId, cut_time: cutTime, mode }),
    })
  },

  saveProject(payload) {
    return requestJson('/api/drive/save-project', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
  },

  async getCachedProjects() {
    return []
  },

  listProjects(status = null) {
    const qs = status ? `?${new URLSearchParams({ status }).toString()}` : ''
    return requestJson(`/api/drive/projects${qs}`)
  },

  updateProjectMetadata(projectId, payload) {
    return requestJson(`/api/drive/projects/${encodeURIComponent(projectId)}/metadata`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
  },

  retryPendingSync(jobId) {
    return requestJson(`/api/cache/pending/${encodeURIComponent(jobId)}/retry`, {
      method: 'POST',
    })
  },

  deletePendingJob(jobId) {
    return requestJson(`/api/cache/pending/${encodeURIComponent(jobId)}`, {
      method: 'DELETE',
    })
  },

  deleteProject(projectId) {
    return requestJson(`/api/drive/projects/${encodeURIComponent(projectId)}`, {
      method: 'DELETE',
    })
  },

  async getLocalStorageSummary() {
    return { count: 0, totalBytes: 0 }
  },

  async getProjectVideoBlob(project) {
    if (!project) return null
    const url = resolveApiUrl(project.video_stream_url || `/api/drive/projects/${project.id}/video`)
    const res = await fetch(url)
    if (!res.ok) throw new Error('No se pudo obtener el archivo de video.')
    return res.blob()
  },

  async getProjectVideoUrl(project) {
    if (!project) return null
    return resolveApiUrl(project.video_stream_url || `/api/drive/projects/${project.id}/video`)
  },
}

export const api = IS_STANDALONE ? standaloneApi : backendApi
