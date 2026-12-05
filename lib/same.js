// Two scans of an untouched disk should describe the same list.
//
// The token a page holds is rotated on every publish, so a rescan that finds
// nothing new used to invalidate every other tab's list: the next click there
// answered "this list is out of date" even though the files had not changed.
// Comparing the shape of the list lets a re-run keep the token the users hold.

const shapeOf = (it) => [
  String((it && it.key) || ''),
  Number((it && it.size) || 0),
  String((it && it.tier) || ''),
  String((it && it.kind) || ''),
  it && it.failed === true ? '1' : '0',
].join('\u0000')

export function sameReport(a, b) {
  if (!a || !b) return false
  const left = a.items
  const right = b.items
  if (!Array.isArray(left) || !Array.isArray(right)) return false
  if (left.length !== right.length) return false
  if ((a.unreadable || []).length !== (b.unreadable || []).length) return false
  if (!!a.truncated !== !!b.truncated) return false
  const pool = new Map()
  for (const it of left) {
    const k = shapeOf(it)
    pool.set(k, (pool.get(k) || 0) + 1)
  }
  for (const it of right) {
    const k = shapeOf(it)
    const n = pool.get(k) || 0
    if (!n) return false
    if (n === 1) pool.delete(k)
    else pool.set(k, n - 1)
  }
  return pool.size === 0
}
