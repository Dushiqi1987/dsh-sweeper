import io
p = r'D:\harness清理\dsh-sweeper\lib\disk.js'
s = io.open(p, encoding='utf-8').read()
anchor = """// A scan can take a second on a cold cache and several on a big folder."""
add = """// Called when the delete route proved a selected file is gone. Kept next to the
// scan helpers (which also mutate state.disk) so the review count and the row
// list can never be updated independently of each other.
export function forgetGoneRows(state, keys) {
  const d = state && state.disk
  if (!d) return false
  const before = Array.isArray(d.rows) ? d.rows.length : 0
  d.rows = dropRowsByKeys(d.rows, keys)
  if (d.rows.length === before) return false
  if (d.review) d.review = { ...d.review, reviewed: d.rows.filter((r) => r.reviewed).length }
  return true
}

"""
assert anchor in s
s = s.replace(anchor, add + anchor)
io.open(p, 'w', encoding='utf-8', newline='').write(s)

p = r'D:\harness清理\dsh-sweeper\lib\index.js'
s = io.open(p, encoding='utf-8').read()
s = s.replace("dropRowsByPath, dropRowsByKeys, MAX_ENTRIES", "dropRowsByPath, dropRowsByKeys, forgetGoneRows, MAX_ENTRIES")
old = """      if (vanished.length) {
        state.disk.rows = dropRowsByKeys(state.disk.rows, vanished)
        if (state.disk.review) {
          state.disk.review = { ...state.disk.review, reviewed: state.disk.rows.filter((r) => r.reviewed).length }
        }
        queueDiskSave()
      }"""
new = """      if (vanished.length) {
        forgetGoneRows(state, vanished)
        queueDiskSave()
      }"""
assert old in s
s = s.replace(old, new)
io.open(p, 'w', encoding='utf-8', newline='').write(s)

p = r'D:\harness清理\dsh-sweeper\test\disk.mjs'
s = io.open(p, encoding='utf-8').read()
s = s.replace("dropRowsByPath, dropRowsByKeys, MAX_ENTRIES,", "dropRowsByPath, dropRowsByKeys, forgetGoneRows, MAX_ENTRIES,")
old = """  check('no gone keys keeps every row', dropRowsByKeys(keyed, []).length === 2)
"""
add = """  check('no gone keys keeps every row', dropRowsByKeys(keyed, []).length === 2)
  const goneState = {
    disk: {
      rows: [
        { key: 'disk:c:\\\\temp\\\\a.tmp', reviewed: true },
        { key: 'disk:c:\\\\temp\\\\b.tmp', reviewed: false },
      ],
      review: { reviewed: 1, total: 2 },
    },
  }
  check('a vanished key is dropped from the state', forgetGoneRows(goneState, ['disk:c:\\\\temp\\\\a.tmp']) === true && goneState.disk.rows.length === 1, JSON.stringify(goneState.disk))
  check('and the notes count follows the remaining rows', goneState.disk.review.reviewed === 0, JSON.stringify(goneState.disk.review))
  check('a key that is not in the list changes nothing', forgetGoneRows(goneState, ['disk:c:\\\\temp\\\\zzz.tmp']) === false && goneState.disk.rows.length === 1)
"""
assert old in s
s = s.replace(old, add)
io.open(p, 'w', encoding='utf-8', newline='').write(s)
print('refactored')
