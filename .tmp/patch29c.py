import io
p = r'D:\harness清理\dsh-sweeper\lib\client.js'
s = io.open(p, encoding='utf-8').read()
old = """          const firstWhy = ((res.refused || [])[0] || (res.failed || [])[0] || {}).reason
          const whyRefused = skipped
            ? '，' + skipped + ' 个没移动（' + humanReason(firstWhy) + (skipped > 1 ? ' 等' : '') + '）'
            : ''
          setToast({
            tone: moved ? (skipped ? 'warn' : 'ok') : 'warn',
            text: (moved ? '已移到回收站：' + moved + ' 个文件' : '没有文件被移动') + whyRefused,
          })"""
new = """          const firstWhy = ((res.refused || [])[0] || (res.failed || [])[0] || {}).reason
          // Files the host proved gone are not "skipped": they are no longer
          // on disk at all. Telling them apart keeps the page from implying a
          // safety guard refused a file that simply does not exist any more.
          const vanished = (res.gone || []).length
          const whyStep = skipped - vanished > 0
            ? '，' + (skipped - vanished) + ' 个没移动（' + humanReason(firstWhy) + (skipped - vanished > 1 ? ' 等' : '') + '）'
            : ''
          const whyGone = vanished
            ? (moved ? '，另有 ' + vanished + ' 个已经不在了' : vanished + ' 个文件已经不在磁盘上了，已从列表里移除')
            : ''
          setToast({
            tone: moved ? (skipped > vanished ? 'warn' : 'ok') : (vanished ? 'ok' : 'warn'),
            text: (moved ? '已移到回收站：' + moved + ' 个文件' : (vanished ? '没有文件被移动' : '没有文件被移动')) + whyGone + (whyGone ? '' : whyStep),
          })"""
assert old in s
s = s.replace(old, new)
old2 = """          const gone = new Set((res.moved || []).map((m) => (typeof m === 'string' ? m : m && m.key)))"""
new2 = """          const gone = new Set((res.moved || []).map((m) => (typeof m === 'string' ? m : m && m.key)))
          // The host dropped rows whose file it just proved gone; the page has
          // to drop the same keys or it keeps offering a dead file.
          for (const k of res.gone || []) gone.add(k)"""
assert old2 in s
s = s.replace(old2, new2)
io.open(p, 'w', encoding='utf-8', newline='').write(s)
print('patched client')
