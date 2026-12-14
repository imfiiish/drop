const $ = (sel, root = document) => root.querySelector(sel)

const state = {
  files: [],
  totalBytes: 0,
  maxStorage: 0,
  maxFileSize: 0,
  filter: '',
  uploading: 0,
}

/* ------------------------------------------------------------ format */

function fmtBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let n = bytes
  let i = 0
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024
    i++
  }
  return `${n >= 10 || i === 0 ? Math.round(n) : n.toFixed(1)} ${units[i]}`
}

function fmtWhen(ts) {
  const diff = Date.now() - ts
  const m = Math.round(diff / 60000)
  if (m < 1) return 'just now'
  if (m < 60) return `${m}m ago`
  const h = Math.round(m / 60)
  if (h < 24) return `${h}h ago`
  const d = Math.round(h / 24)
  if (d < 7) return `${d}d ago`
  return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

function extOf(name) {
  const m = /\.([a-z0-9]{1,8})$/i.exec(name)
  return m ? m[1].toUpperCase() : ''
}

function kindOf(name, type) {
  const ext = extOf(name).toLowerCase()
  if (type.startsWith('image/')) return 'image'
  if (type.startsWith('video/')) return 'video'
  if (type.startsWith('audio/')) return 'audio'
  if (type === 'application/pdf' || ext === 'pdf') return 'pdf'
  if (['zip', 'rar', '7z', 'tar', 'gz', 'bz2', 'xz', 'zst'].includes(ext)) return 'archive'
  if (['js', 'mjs', 'ts', 'tsx', 'jsx', 'py', 'rs', 'go', 'c', 'h', 'cpp', 'java', 'rb', 'php', 'sh', 'json', 'html', 'css', 'sql', 'toml', 'yml', 'yaml', 'xml'].includes(ext)) return 'code'
  if (['csv', 'xls', 'xlsx', 'ods'].includes(ext)) return 'sheet'
  if (['doc', 'docx', 'odt', 'rtf', 'md', 'txt'].includes(ext)) return 'text'
  return 'other'
}

/* ------------------------------------------------------------ toast */

function toast(message, kind = 'ok') {
  const el = document.createElement('div')
  el.className = `toast toast-${kind}`
  el.textContent = message
  $('#toasts').append(el)
  requestAnimationFrame(() => el.classList.add('in'))
  setTimeout(() => {
    el.classList.remove('in')
    setTimeout(() => el.remove(), 220)
  }, 2800)
}

/* ------------------------------------------------------------ data */

async function api(path, opts) {
  const res = await fetch(path, opts)
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`)
  return data
}

async function loadFiles({ quiet = false } = {}) {
  try {
    const data = await api('/api/files')
    state.files = data.files
    state.totalBytes = data.totalBytes
    state.maxStorage = data.maxStorage
    state.maxFileSize = data.maxFileSize ?? state.maxFileSize
    renderStorage()
    renderGrid()
  } catch (err) {
    if (!quiet) toast(err.message, 'err')
  }
}

function renderStorage() {
  const pct = state.maxStorage ? Math.min(100, (state.totalBytes / state.maxStorage) * 100) : 0
  $('#storageFill').style.width = `${pct > 0 ? Math.max(pct, 1.5) : 0}%`
  $('#storageFill').classList.toggle('hot', pct > 85)
  $('#storageText').textContent = state.maxStorage
    ? `${fmtBytes(state.totalBytes)} / ${fmtBytes(state.maxStorage)}`
    : `${state.files.length} files`
}

/* ------------------------------------------------------------ grid */

function renderGrid() {
  const grid = $('#grid')
  const q = state.filter.trim().toLowerCase()
  const files = q ? state.files.filter((f) => f.name.toLowerCase().includes(q)) : state.files
  grid.textContent = ''

  $('#fileCount').textContent = String(state.files.length)
  const empty = $('#empty')
  empty.hidden = files.length > 0
  $('#emptyText').textContent = state.files.length
    ? 'Nothing matches that filter.'
    : 'No files yet — drop them anywhere, or hit Upload.'

  for (const file of files) {
    const node = $('#tpl-file').content.firstElementChild.cloneNode(true)
    const kind = kindOf(file.name, file.type || '')
    node.dataset.kind = kind
    node.dataset.id = file.id

    const link = node.querySelector('.thumb')
    const nameLink = node.querySelector('.name')
    link.href = file.url
    nameLink.href = file.url
    nameLink.textContent = file.name
    nameLink.title = file.name

    node.querySelector('.ext').textContent = extOf(file.name) || 'FILE'
    if (kind === 'image') {
      const img = document.createElement('img')
      img.src = file.url
      img.alt = ''
      img.loading = 'lazy'
      img.decoding = 'async'
      img.addEventListener('error', () => img.remove())
      link.append(img)
    }

    node.querySelector('.size').textContent = fmtBytes(file.size)
    node.querySelector('.when').textContent = fmtWhen(file.createdAt)

    node.querySelector('.act-copy').addEventListener('click', () => copyLink(file))
    node.querySelector('.act-download').addEventListener('click', () => {
      const a = document.createElement('a')
      a.href = `${file.url}?download=1`
      a.download = file.name
      document.body.append(a)
      a.click()
      a.remove()
    })
    node.querySelector('.act-delete').addEventListener('click', () => deleteFile(file))

    grid.append(node)
  }
}

/* ------------------------------------------------------------ actions */

async function copyLink(file) {
  const url = new URL(file.url, location.origin).toString()
  try {
    await navigator.clipboard.writeText(url)
    toast('Link copied')
  } catch {
    const ta = document.createElement('textarea')
    ta.value = url
    ta.style.position = 'fixed'
    ta.style.opacity = '0'
    document.body.append(ta)
    ta.select()
    const ok = document.execCommand('copy')
    ta.remove()
    toast(ok ? 'Link copied' : url, ok ? 'ok' : 'err')
  }
}

async function deleteFile(file) {
  if (!confirm(`Delete “${file.name}”? The link will stop working.`)) return
  try {
    await api(`/api/files/${file.id}`, { method: 'DELETE' })
    state.files = state.files.filter((f) => f.id !== file.id)
    state.totalBytes -= file.size
    renderStorage()
    renderGrid()
    toast('Deleted')
  } catch (err) {
    toast(err.message, 'err')
  }
}

/* ------------------------------------------------------------ upload */

const queue = []

async function enqueue(fileList) {
  const files = [...fileList].filter((f) => {
    if (f.size === 0) {
      toast(`“${f.name}” is empty — skipped`, 'err')
      return false
    }
    if (state.maxFileSize && f.size > state.maxFileSize) {
      toast(`“${f.name}” is bigger than ${fmtBytes(state.maxFileSize)}`, 'err')
      return false
    }
    return true
  })
  if (!files.length) return
  for (const file of files) queue.push(file)
  $('#queue').hidden = false
  pump()
}

let pumping = false
async function pump() {
  if (pumping) return
  pumping = true
  while (queue.length) {
    const file = queue.shift()
    state.uploading++
    updateQueueCount()
    try {
      await uploadOne(file)
    } catch (err) {
      toast(err.message, 'err')
    } finally {
      state.uploading--
      updateQueueCount()
    }
  }
  pumping = false
  if (!state.uploading) {
    setTimeout(() => {
      if (!state.uploading) $('#queue').hidden = true
    }, 900)
  }
}

function updateQueueCount() {
  const n = state.uploading + queue.length
  $('#queueCount').textContent = n ? `(${n})` : ''
  if (n) $('#queue').hidden = false
}

function uploadOne(file) {
  const node = $('#tpl-queue').content.firstElementChild.cloneNode(true)
  const bar = node.querySelector('.q-bar > i')
  const status = node.querySelector('.q-status')
  node.querySelector('.q-name').textContent = file.name
  status.textContent = '0%'
  $('#queueList').append(node)

  const params = new URLSearchParams({ name: file.name, type: file.type || 'application/octet-stream' })

  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open('POST', `/api/upload?${params}`)
    xhr.upload.addEventListener('progress', (e) => {
      if (!e.lengthComputable) return
      const pct = Math.round((e.loaded / e.total) * 100)
      bar.style.width = `${pct}%`
      status.textContent = `${pct}%`
    })
    xhr.addEventListener('load', () => {
      let body = {}
      try {
        body = JSON.parse(xhr.responseText)
      } catch {}
      if (xhr.status === 201) {
        bar.style.width = '100%'
        status.textContent = 'done'
        state.files.unshift(body)
        state.totalBytes += body.size
        renderStorage()
        renderGrid()
        setTimeout(() => {
          node.classList.add('gone')
          setTimeout(() => node.remove(), 260)
        }, 700)
        resolve(body)
      } else {
        node.classList.add('failed')
        status.textContent = 'failed'
        setTimeout(() => node.remove(), 4000)
        reject(new Error(body.error || `Upload failed (${xhr.status})`))
      }
    })
    xhr.addEventListener('error', () => {
      node.classList.add('failed')
      status.textContent = 'failed'
      setTimeout(() => node.remove(), 4000)
      reject(new Error('Upload failed — network error'))
    })
    xhr.addEventListener('abort', () => {
      node.remove()
      reject(new Error('Upload cancelled'))
    })
    xhr.send(file)
  })
}

/* ------------------------------------------------------------ drag & drop */

function setupUploads() {
  const input = $('#fileInput')
  const overlay = $('#overlay')
  let depth = 0

  const open = () => input.click()
  $('#uploadBtn').addEventListener('click', open)
  input.addEventListener('change', () => {
    enqueue(input.files)
    input.value = ''
  })

  const zone = $('#dropzone')
  if (zone) {
    zone.addEventListener('click', open)
    zone.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault()
        open()
      }
    })
  }

  const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files')

  window.addEventListener('dragenter', (e) => {
    if (!hasFiles(e)) return
    e.preventDefault()
    depth++
    overlay.hidden = false
  })
  window.addEventListener('dragover', (e) => {
    if (!hasFiles(e)) return
    e.preventDefault()
    e.dataTransfer.dropEffect = 'copy'
  })
  window.addEventListener('dragleave', (e) => {
    if (!hasFiles(e)) return
    depth = Math.max(0, depth - 1)
    if (depth === 0) overlay.hidden = true
  })
  window.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return
    e.preventDefault()
    depth = 0
    overlay.hidden = true
    if (e.dataTransfer?.files?.length) enqueue(e.dataTransfer.files)
  })

  document.addEventListener('paste', (e) => {
    const files = [...(e.clipboardData?.items || [])]
      .filter((i) => i.kind === 'file')
      .map((i) => i.getAsFile())
      .filter(Boolean)
    if (files.length) {
      e.preventDefault()
      enqueue(files)
    }
  })
}

/* ------------------------------------------------------------ boot */

async function boot() {
  setupUploads()

  $('#refreshBtn').addEventListener('click', () => loadFiles())
  $('#search').addEventListener('input', (e) => {
    state.filter = e.target.value
    renderGrid()
  })
  document.addEventListener('keydown', (e) => {
    if (e.key === '/' && document.activeElement !== $('#search') && !/input|select|textarea/i.test(document.activeElement.tagName)) {
      e.preventDefault()
      $('#search').focus()
    }
    if (e.key === 'Escape' && document.activeElement === $('#search')) {
      $('#search').value = ''
      state.filter = ''
      renderGrid()
      $('#search').blur()
    }
  })

  try {
    const cfg = await api('/api/config')
    state.maxFileSize = cfg.maxFileSize
    state.maxStorage = cfg.maxStorage
    $('#uploadBtn').title = `Upload files (up to ${fmtBytes(cfg.maxFileSize)} each)`
    const hint = $('#limitHint')
    if (hint) hint.textContent = `Up to ${fmtBytes(cfg.maxFileSize)} per file`
  } catch {}

  await loadFiles()
  setInterval(() => renderGrid(), 60_000)
}

boot()
