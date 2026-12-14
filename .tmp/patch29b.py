import io
# ── disk.js: pure helper ──
p = r'D:\harness清理\dsh-sweeper\lib\disk.js'
s = io.open(p, encoding='utf-8').read()
anchor = """export function dropRowsByPath(rows, paths) {"""
helper = """// The delete route can prove a row dead: the file it describes is no longer on
// disk. Filtering by path would be wrong here (the row carries the last known
// path, which may have been renamed), so this works on the keys the route
// already holds.
export function dropRowsByKeys(rows, keys) {
  const dead = new Set((keys || []).map((k) => (k === null || k === undefined ? '' : String(k))).filter(Boolean))
  if (!dead.size) return Array.isArray(rows) ? rows : []
  return (rows || []).filter((r) => r && !dead.has(r.key))
}

"""
assert anchor in s
s = s.replace(anchor, helper + anchor)
io.open(p, 'w', encoding='utf-8', newline='').write(s)

# ── index.js: route ──
p = r'D:\harness清理\dsh-sweeper\lib\index.js'
s = io.open(p, encoding='utf-8').read()
s = s.replace("beginScan, endScan, dropRowsByPath, MAX_ENTRIES", "beginScan, endScan, dropRowsByPath, dropRowsByKeys, MAX_ENTRIES")
s = s.replace("""      const picked = []
      const refused = []""", """      const picked = []
      const refused = []
      // Selected files that are already gone (moved by another window, a Temp
      // cleaner, the user): refusing keeps the honesty, but leaving the row in
      // the list means the page offers a file that does not exist any more.
      const vanished = []""")
s = s.replace("""        } catch { refused.push({ key, reason: 'the file is gone' }); continue }""", """        } catch { refused.push({ key, reason: 'the file is gone' }); vanished.push(key); continue }""")
old_early = """      if (!picked.length) {
        sendJSON(res, 200, { moved: [], failed: [], refused, batch: null, review: state.disk.review, tiers: diskTierCounts(state.disk.rows) })
        return
      }"""
new_early = """      if (vanished.length) {
        state.disk.rows = dropRowsByKeys(state.disk.rows, vanished)
        if (state.disk.review) {
          state.disk.review = { ...state.disk.review, reviewed: state.disk.rows.filter((r) => r.reviewed).length }
        }
        queueDiskSave()
      }
      if (!picked.length) {
        sendJSON(res, 200, { moved: [], gone: vanished, failed: [], refused, batch: null, review: state.disk.review, tiers: diskTierCounts(state.disk.rows) })
        return
      }"""
assert old_early in s
s = s.replace(old_early, new_early)
s = s.replace("""      sendJSON(res, 200, { ...result, refused, review: state.disk.review, tiers: diskTierCounts(state.disk.rows) })""", """      sendJSON(res, 200, { ...result, refused, gone: vanished, review: state.disk.review, tiers: diskTierCounts(state.disk.rows) })""")
io.open(p, 'w', encoding='utf-8', newline='').write(s)
print('patched disk.js + index.js')
