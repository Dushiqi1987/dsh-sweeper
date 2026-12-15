// Contract: every message the server can show a user has a Chinese mapping in
// the client's REASONS table.
//
// This started as a real bug report: a failed move came back as
// "changed size since the scan" and the toast read 清理失败：changed size since
// the scan — half English, on the one screen where the user is deciding whether
// their file is safe. The table drifted because nothing connected the two files.

import { readFileSync } from 'node:fs'

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8')

// Pull the array literal out of client.js by bracket matching rather than by
// line numbers, so edits above or below it cannot silently skip the check.
function reasonsTable(src) {
  const at = src.indexOf('const REASONS = [')
  if (at < 0) throw new Error('REASONS table not found in lib/client.js')
  let depth = 0
  let i = src.indexOf('[', at)
  const start = i
  for (; i < src.length; i++) {
    const c = src[i]
    if (c === '[') depth++
    else if (c === ']') { depth--; if (depth === 0) break }
    else if (c === "'" || c === '"') { const q = c; i++; while (i < src.length && src[i] !== q) { if (src[i] === '\\') i++; i++ } }
  }
  const literal = src.slice(start, i + 1)
  return new Function('return ' + literal)()
}

const reasons = reasonsTable(read('../lib/client.js'))

const messages = new Set()
for (const f of ['index', 'trash', 'scan', 'deep', 'review', 'disk', 'pick']) {
  const src = read('../lib/' + f + '.js')
  for (const m of src.matchAll(/fail\(\s*\d+\s*,\s*'([^']+)'/g)) messages.add(m[1])
  // Any constructed Error counts, not just `throw new Error('…')`: the errors that
  // carry a status are written as `throw Object.assign(new Error('…'), { status })`,
  // and those are exactly the ones a user sees on a failed request.
  for (const m of src.matchAll(/new Error\('([^']+)'/g)) messages.add(m[1])
  for (const m of src.matchAll(/badRequest\('([^']+)'/g)) messages.add(m[1])
  for (const m of src.matchAll(/reason:\s*'([^']+)'/g)) messages.add(m[1])
  // A reason written as a ternary (`reason: deepPick ? '…' : '…'`) does not match
  // the pattern above, and those are exactly the ones a user reads in the toast.
  // Take every string on a `reason:` line except the batch notes, which have
  // their own labels on the trash screen.
  const NOTES = new Set(['scan', 'model review', 'deep review', 'model proposal', 'manual selection', 'quarantine'])
  for (const line of src.split('\n')) {
    if (!/\breason\s*:/.test(line)) continue
    // Only what comes after the first `reason:` — the path next to it is data,
    // not a message ("(missing id)" lives on the same line as a real reason).
    const tail = line.slice(line.indexOf('reason:') + 'reason:'.length)
    for (const m of tail.matchAll(/'([^']{4,})'/g)) if (!NOTES.has(m[1])) messages.add(m[1])
  }
}

const unmapped = [...messages].filter((m) => !reasons.some(([re]) => re.test(m))).sort()

console.log('server messages: ' + messages.size + ', mapped: ' + (messages.size - unmapped.length))
if (unmapped.length) {
  for (const m of unmapped) console.log('  ✗ unmapped: ' + m)
  console.log('\nAdd a Chinese entry to REASONS in lib/client.js for each line above.')
  process.exit(1)
}
// A move can also fail with a bare errno. Those are not string literals in a
// fail(...) call, so the scan above cannot see them; walk the table instead.
const { MOVE_ERRORS } = await import('../lib/trash.js')
const unmappedCodes = Object.entries(MOVE_ERRORS)
  .filter(([, sentence]) => !reasons.some(([re]) => re.test(sentence)))
if (unmappedCodes.length) {
  for (const [code, sentence] of unmappedCodes) console.log('  ✗ unmapped errno ' + code + ': ' + sentence)
  console.log('\nAdd a Chinese entry to REASONS for each sentence above.')
  process.exit(1)
}

const clientSrc = read('../lib/client.js')
if (!/\^\[A-Z\]\[A-Z0-9_\]\{2,\}\$/.test(clientSrc)) {
  console.log('  ✗ the client has no fallback for an unknown errno code')
  process.exit(1)
}

console.log('messages pass OK')
