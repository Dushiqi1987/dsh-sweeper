import { existsSync, readFileSync, renameSync, writeFileSync, unlinkSync } from 'node:fs'

// The disk list (and the notes the model wrote for it) is worth more than the
// scan that produced it: 600 files cost a real model call to explain. The
// plugin lives in the host's memory only, so a reload or a host restart used to
// throw the list away and ask the model again. This file keeps the JSON shape
// out of index.js so it can be tested without a host.

const MAX_ROWS = 2000
const MAX_SEEN = 20000

function asString(v) {
  return typeof v === 'string' ? v : null
}

function cleanRow(row) {
  if (!row || typeof row !== 'object') return null
  const path = asString(row.path)
  const key = asString(row.key)
  if (!path || !key) return null
  const size = Number(row.size)
  const mtime = Number(row.mtime)
  return {
    path,
    key,
    name: asString(row.name) || null,
    dir: row.dir === true,
    size: Number.isFinite(size) ? size : 0,
    mtime: Number.isFinite(mtime) ? mtime : 0,
    tier: row.tier === 'safe' || row.tier === 'moderate' || row.tier === 'danger' ? row.tier : 'moderate',
    ruleTier: row.ruleTier === 'safe' || row.ruleTier === 'moderate' || row.ruleTier === 'danger' ? row.ruleTier : null,
    // The rule's own reason ("temporary or backup file by extension") is what
    // the page shows until the model has written a note for the row.
    reason: asString(row.reason) || '',
    note: asString(row.note) || '',
    reviewed: row.reviewed === true,
    ageDays: Number.isFinite(Number(row.ageDays)) ? Number(row.ageDays) : null,
    reasons: Array.isArray(row.reasons) ? row.reasons.filter((r) => typeof r === 'string').slice(0, 8) : [],
  }
}

export function encodeDiskState(state) {
  const s = state || {}
  const rows = Array.isArray(s.rows) ? s.rows.map(cleanRow).filter(Boolean).slice(0, MAX_ROWS) : []
  const roots = Array.isArray(s.roots) ? s.roots.map((r) => (typeof r === 'string' ? r : r && r.path)).filter((r) => typeof r === 'string' && r).slice(0, 8) : []
  const seen = Array.isArray(s.seen) ? s.seen.filter((k) => typeof k === 'string').slice(0, MAX_SEEN) : []
  // Some warnings carry no path (a count of folders that were passed over).
  // Dropping them here made the page forget, after a restart, that part of the
  // tree was never looked at.
  const warnings = Array.isArray(s.warnings)
    ? s.warnings
      .filter((w) => w && (typeof w.path === 'string' || typeof w.reason === 'string'))
      .slice(0, 24)
      .map((w) => {
        const o = { reason: asString(w.reason) }
        if (typeof w.path === 'string') o.path = w.path
        if (typeof w.count === 'number') o.count = w.count
        return o
      })
    : []
  const review = s.review && typeof s.review === 'object'
    ? {
        state: asString(s.review.state) || 'done',
        ms: Number(s.review.ms) || 0,
        total: Number(s.review.total) || 0,
        reviewed: Number(s.review.reviewed) || 0,
        changed: Number(s.review.changed) || 0,
        failed: Number(s.review.failed) || 0,
        usage: s.review.usage && typeof s.review.usage === 'object' ? {
          inputTokens: Number(s.review.usage.inputTokens) || 0,
          outputTokens: Number(s.review.usage.outputTokens) || 0,
          totalTokens: Number(s.review.usage.totalTokens) || 0,
          reasoningTokens: Number(s.review.usage.reasoningTokens) || 0,
        } : { inputTokens: 0, outputTokens: 0, totalTokens: 0, reasoningTokens: 0 },
      }
    : null
  return JSON.stringify({
    at: Date.now(),
    roots,
    rows,
    seen,
    warnings,
    truncated: s.truncated === true,
    // How many folders were found at depth 5+ and not walked. The page shows
    // "还有 N 个文件夹在第五层或更深…"; forgetting it on reload made the
    // restored list look complete.
    deeper: Number.isFinite(Number(s.deeper)) && Number(s.deeper) > 0 ? Math.floor(Number(s.deeper)) : 0,
    scannedAt: Number(s.scannedAt) || 0,
    token: asString(s.token),
    review,
  })
}

export function decodeDiskState(text) {
  let raw
  try { raw = JSON.parse(String(text)) } catch { return null }
  if (!raw || typeof raw !== 'object') return null
  if (!Array.isArray(raw.rows) || !Array.isArray(raw.roots)) return null
  const encoded = encodeDiskState(raw)
  const out = JSON.parse(encoded)
  delete out.at
  // Roots are stored as plain strings; the routes keep them as { path }.
  // Handing strings back made the "look further" check compare "" with the
  // folders the page sends, so the button restarted the scan after a reload.
  out.roots = out.roots.map((p) => ({ path: p }))
  // A running job cannot survive a process: report it as finished rather than
  // leaving the page polling a job id that no longer exists.
  out.job = null
  return out
}

export function saveDiskState(path, state) {
  const text = encodeDiskState(state)
  const tmp = path + '.tmp'
  try {
    writeFileSync(tmp, text, 'utf8')
    renameSync(tmp, path)
    return true
  } catch {
    try { if (existsSync(tmp)) unlinkSync(tmp) } catch { /* ignore */ }
    return false
  }
}

export function loadDiskState(path) {
  try {
    if (!existsSync(path)) return null
    return decodeDiskState(readFileSync(path, 'utf8'))
  } catch {
    return null
  }
}
