import io
p = r'D:\harness清理\dsh-sweeper\test\disk.mjs'
s = io.open(p, encoding='utf-8').read()
s = s.replace("beginScan, endScan, dropRowsByPath, MAX_ENTRIES,", "beginScan, endScan, dropRowsByPath, dropRowsByKeys, MAX_ENTRIES,")
add = """  // The host learns one more thing than "moved": a selected file that is no
  // longer on disk was refused with "the file is gone". Keeping that row means
  // the page offers a file that does not exist until the next scan.
  const keyed = [
    { key: 'disk:c:\\\\temp\\\\a.tmp', path: 'C:\\\\Temp\\\\a.tmp' },
    { key: 'disk:c:\\\\temp\\\\b.tmp', path: 'C:\\\\Temp\\\\b.tmp' },
  ]
  const byKey = dropRowsByKeys(keyed, ['disk:c:\\\\temp\\\\a.tmp'])
  check('keys the host proved gone leave the list', byKey.length === 1 && byKey[0].key === 'disk:c:\\\\temp\\\\b.tmp', JSON.stringify(byKey))
  check('no gone keys keeps every row', dropRowsByKeys(keyed, []).length === 2)
"""
s = s.replace("  console.log('\\ndisk OK')", add + "\n  console.log('\\ndisk OK')")
io.open(p, 'w', encoding='utf-8', newline='').write(s)
print('patched')
