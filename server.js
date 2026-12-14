#!/usr/bin/env node
// drop — a tiny, dependency-free file drop server.
//
// Env:
//   PORT=3000            port to listen on
//   HOST=0.0.0.0         interface to bind
//   DATA_DIR=./data      where blobs + metadata live
//   MAX_FILE_SIZE=...    max bytes per file   (default 2 GiB)
//   MAX_STORAGE=...      max total bytes      (default 20 GiB)
//   PUBLIC_URL=...       absolute base for share links (optional)

import http from 'node:http'
import fsp from 'node:fs/promises'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { pipeline } from 'node:stream/promises'
import { Transform } from 'node:stream'

const ROOT = path.dirname(fileURLToPath(import.meta.url))
const PUBLIC_DIR = path.join(ROOT, 'public')
const DATA_DIR = path.resolve(ROOT, process.env.DATA_DIR || 'data')

const PORT = Number(process.env.PORT || 3000)
const HOST = process.env.HOST || '0.0.0.0'
const MAX_FILE_SIZE = Number(process.env.MAX_FILE_SIZE || 2 * 1024 ** 3)
const MAX_STORAGE = Number(process.env.MAX_STORAGE || 20 * 1024 ** 3)
const PUBLIC_URL = (process.env.PUBLIC_URL || '').replace(/\/+$/, '')

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
}

const STATIC = {
  '/': 'index.html',
  '/index.html': 'index.html',
  '/app.js': 'app.js',
  '/style.css': 'style.css',
  '/favicon.svg': 'favicon.svg',
}

// ---------------------------------------------------------------- storage

const blobPath = (id) => path.join(DATA_DIR, `${id}.bin`)
const metaPath = (id) => path.join(DATA_DIR, `${id}.json`)
const ID_RE = /^[A-Za-z0-9_-]{8,32}$/

async function newId() {
  for (let i = 0; i < 8; i++) {
    const id = crypto.randomBytes(6).toString('base64url')
    if (!fs.existsSync(metaPath(id))) return id
  }
  return crypto.randomUUID()
}

async function readMeta(id) {
  try {
    const raw = await fsp.readFile(metaPath(id), 'utf8')
    return JSON.parse(raw)
  } catch {
    return null
  }
}

async function writeMeta(meta) {
  const tmp = metaPath(meta.id) + '.tmp'
  await fsp.writeFile(tmp, JSON.stringify(meta), 'utf8')
  await fsp.rename(tmp, metaPath(meta.id))
}

async function listFiles() {
  let names
  try {
    names = await fsp.readdir(DATA_DIR)
  } catch {
    return []
  }
  const out = []
  await Promise.all(
    names
      .filter((n) => n.endsWith('.json') && !n.endsWith('.tmp'))
      .map(async (n) => {
        const meta = await readMeta(n.slice(0, -5))
        if (!meta || !meta.id) return
        out.push(publicMeta(meta))
      }),
  )
  out.sort((a, b) => b.createdAt - a.createdAt)
  return out
}

async function removeFile(id) {
  if (!ID_RE.test(id)) return false
  const existed = fs.existsSync(metaPath(id))
  await Promise.allSettled([fsp.unlink(blobPath(id)), fsp.unlink(metaPath(id))])
  return existed
}

function publicMeta(m) {
  return {
    id: m.id,
    name: m.name,
    size: m.size,
    type: m.type,
    createdAt: m.createdAt,
    url: `/f/${m.id}/${encodeURIComponent(m.name)}`,
  }
}

async function totalBytes() {
  const files = await listFiles()
  return files.reduce((n, f) => n + f.size, 0)
}

// ---------------------------------------------------------------- helpers

function sendJSON(res, status, body) {
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    'cache-control': 'no-store',
  })
  res.end(payload)
}

function fail(res, status, message) {
  sendJSON(res, status, { error: message })
}

function safeName(name) {
  // display-only sanitising; never used as a filesystem path
  const base = String(name || 'file')
    .replace(/[\u0000-\u001f\u007f/\\]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
  return (base || 'file').slice(0, 180)
}

function asciiFallback(name) {
  return name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_')
}

function contentDisposition(kind, name) {
  return `${kind}; filename="${asciiFallback(name)}"; filename*=UTF-8''${encodeURIComponent(name)}`
}

function isInlineType(type) {
  return (
    /^image\/(png|jpe?g|gif|webp|avif|bmp)$/i.test(type) ||
    /^video\//i.test(type) ||
    /^audio\//i.test(type) ||
    type === 'application/pdf' ||
    type === 'text/plain'
  )
}

function parseRange(header, size) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(header).trim())
  if (!m) return null // malformed: ignore, serve whole file
  const [, rawStart, rawEnd] = m
  if (rawStart === '' && rawEnd === '') return null
  let start, end
  if (rawStart === '') {
    const suffix = Number(rawEnd)
    if (!Number.isFinite(suffix) || suffix <= 0) return null
    start = Math.max(0, size - suffix)
    end = size - 1
  } else {
    start = Number(rawStart)
    end = rawEnd === '' ? size - 1 : Math.min(Number(rawEnd), size - 1)
  }
  if (!Number.isFinite(start) || !Number.isFinite(end) || start > end) {
    return { invalid: true }
  }
  if (start >= size) return { invalid: true }
  return { start, end }
}

function baseUrl(req) {
  if (PUBLIC_URL) return PUBLIC_URL
  const proto = String(req.headers['x-forwarded-proto'] || 'http').split(',')[0].trim()
  const host = req.headers['x-forwarded-host'] || req.headers.host || `localhost:${PORT}`
  return `${proto}://${String(host).split(',')[0].trim()}`
}

// ---------------------------------------------------------------- upload

async function handleUpload(req, res, url) {
  const name = safeName(url.searchParams.get('name') || req.headers['x-file-name'] || 'file')
  const type = String(url.searchParams.get('type') || req.headers['content-type'] || 'application/octet-stream')
    .slice(0, 120)
    .replace(/[\r\n]/g, '')
  const declared = Number(req.headers['content-length'] || 0)

  if (declared > MAX_FILE_SIZE) return fail(res, 413, `File is larger than the ${fmt(MAX_FILE_SIZE)} limit.`)
  if ((await totalBytes()) + declared > MAX_STORAGE && declared > 0) {
    return fail(res, 507, 'Storage is full.')
  }

  const id = await newId()
  const tmp = blobPath(id) + '.part'
  let size = 0
  let aborted = null

  const gate = new Transform({
    transform(chunk, _enc, cb) {
      size += chunk.length
      if (size > MAX_FILE_SIZE) {
        aborted = `File is larger than the ${fmt(MAX_FILE_SIZE)} limit.`
        cb(new Error('too large'))
        return
      }
      cb(null, chunk)
    },
  })

  try {
    await pipeline(req, gate, fs.createWriteStream(tmp, { mode: 0o600 }))
  } catch (err) {
    await fsp.unlink(tmp).catch(() => {})
    if (aborted) return fail(res, 413, aborted)
    return fail(res, 400, 'Upload failed or was interrupted.')
  }

  if (size === 0) {
    await fsp.unlink(tmp).catch(() => {})
    return fail(res, 400, 'Empty files are not allowed.')
  }

  if ((await totalBytes()) + size > MAX_STORAGE) {
    await fsp.unlink(tmp).catch(() => {})
    return fail(res, 507, 'Storage is full.')
  }

  await fsp.rename(tmp, blobPath(id))
  const meta = {
    id,
    name,
    size,
    type,
    createdAt: Date.now(),
  }
  await writeMeta(meta)
  sendJSON(res, 201, { ...publicMeta(meta), shareUrl: baseUrl(req) + publicMeta(meta).url })
}

function fmt(bytes) {
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let n = bytes
  let i = 0
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024
    i++
  }
  return `${n >= 10 || i === 0 ? Math.round(n) : n.toFixed(1)} ${units[i]}`
}

// ---------------------------------------------------------------- download

async function handleDownload(req, res, id, url) {
  if (!ID_RE.test(id)) return fail(res, 400, 'Bad id.')
  const meta = await readMeta(id)
  if (!meta) return fail(res, 404, 'Not found.')

  let stat
  try {
    stat = await fsp.stat(blobPath(id))
  } catch {
    return fail(res, 404, 'Not found.')
  }

  const forceDownload = url.searchParams.get('download') === '1' || !isInlineType(meta.type)
  const headers = {
    'content-type': meta.type || 'application/octet-stream',
    'content-disposition': contentDisposition(forceDownload ? 'attachment' : 'inline', meta.name),
    'accept-ranges': 'bytes',
    'cache-control': 'private, max-age=0, must-revalidate',
    etag: `"${meta.id}-${stat.size}"`,
    'x-content-type-options': 'nosniff',
    'content-security-policy': "sandbox; default-src 'none'; img-src 'self'; style-src 'unsafe-inline'",
  }

  if (req.headers['if-none-match'] === headers.etag) {
    res.writeHead(304, headers)
    return res.end()
  }

  let status = 200
  let start = 0
  let end = stat.size - 1
  if (req.headers.range) {
    const range = parseRange(req.headers.range, stat.size)
    if (range && range.invalid) {
      res.writeHead(416, { ...headers, 'content-range': `bytes */${stat.size}` })
      return res.end()
    }
    if (range) {
      start = range.start
      end = range.end
      status = 206
      headers['content-range'] = `bytes ${start}-${end}/${stat.size}`
    }
  }
  headers['content-length'] = end - start + 1

  if (req.method === 'HEAD') {
    res.writeHead(status, headers)
    return res.end()
  }

  res.writeHead(status, headers)
  if (stat.size === 0) return res.end()
  const stream = fs.createReadStream(blobPath(id), { start, end })
  stream.on('error', () => res.destroy())
  res.on('close', () => stream.destroy())
  stream.pipe(res)
}

// ---------------------------------------------------------------- static

async function serveStatic(req, res, pathname) {
  const rel = STATIC[pathname]
  if (!rel) return false
  try {
    const body = await fsp.readFile(path.join(PUBLIC_DIR, rel))
    res.writeHead(200, {
      'content-type': MIME[path.extname(rel)] || 'application/octet-stream',
      'content-length': body.length,
      'cache-control': 'no-cache',
      'x-content-type-options': 'nosniff',
    })
    res.end(req.method === 'HEAD' ? undefined : body)
    return true
  } catch {
    fail(res, 500, 'Missing static asset.')
    return true
  }
}

// ---------------------------------------------------------------- router

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`)
  const { pathname } = url

  res.setHeader('referrer-policy', 'no-referrer')
  res.setHeader('x-frame-options', 'SAMEORIGIN')

  try {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, { allow: 'GET, HEAD, POST, DELETE, OPTIONS' })
      return res.end()
    }

    if (pathname === '/api/config') {
      return sendJSON(res, 200, {
        maxFileSize: MAX_FILE_SIZE,
        maxStorage: MAX_STORAGE,
      })
    }

    if (pathname === '/api/files' && req.method === 'GET') {
      const files = await listFiles()
      return sendJSON(res, 200, {
        files,
        totalBytes: files.reduce((n, f) => n + f.size, 0),
        maxStorage: MAX_STORAGE,
        maxFileSize: MAX_FILE_SIZE,
      })
    }

    if (pathname === '/api/upload' && req.method === 'POST') {
      return await handleUpload(req, res, url)
    }

    const del = /^\/api\/files\/([A-Za-z0-9_-]{8,32})$/.exec(pathname)
    if (del && req.method === 'DELETE') {
      const ok = await removeFile(del[1])
      return sendJSON(res, ok ? 200 : 404, ok ? { ok: true } : { error: 'Not found.' })
    }

    const dl = /^\/f\/([A-Za-z0-9_-]{8,32})(?:\/(.*))?$/.exec(pathname)
    if (dl && (req.method === 'GET' || req.method === 'HEAD')) {
      return await handleDownload(req, res, dl[1], url)
    }

    if (pathname.startsWith('/api/')) return fail(res, 404, 'Unknown endpoint.')
    if (pathname.startsWith('/f/')) return fail(res, 404, 'Not found.')
    if (req.method === 'GET' || req.method === 'HEAD') {
      if (await serveStatic(req, res, pathname)) return
      // Single page app: unknown paths fall back to the index.
      if (!path.extname(pathname)) {
        if (await serveStatic(req, res, '/')) return
      }
    }

    fail(res, 404, 'Not found.')
  } catch (err) {
    console.error(err)
    if (!res.headersSent) fail(res, 500, 'Internal error.')
    else res.destroy()
  }
})

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`Port ${PORT} is already in use. Set PORT=… to pick another.`)
    process.exit(1)
  }
  throw err
})

server.requestTimeout = 0
server.headersTimeout = 60_000

await fsp.mkdir(DATA_DIR, { recursive: true })

server.listen(PORT, HOST, () => {
  console.log(`drop → http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`)
  console.log(`     data: ${DATA_DIR}`)
})
