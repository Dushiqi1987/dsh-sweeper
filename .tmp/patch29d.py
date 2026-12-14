import io
# ── replay server fixture ──
p = r'D:\harness清理\dsh-sweeper\test\browser\server.mjs'
s = io.open(p, encoding='utf-8').read()
anchor = """    if (process.env.DISK_STATE === 'danger') {"""
add = """    if (process.env.DISK_STATE === 'vanished') {
      // Every selected file is already gone (another window, a Temp cleaner).
      // The host refuses them, drops the rows and says which keys left.
      const keys = Array.isArray(body.keys) ? body.keys : []
      return json(res, 200, {
        moved: [], gone: keys, failed: [],
        refused: keys.map((key) => ({ key, reason: 'the file is gone' })),
        batch: null,
        tiers: { safe: { count: 1, bytes: 512000 }, moderate: DISK_TIERS.moderate, danger: DISK_TIERS.danger },
      })
    }
"""
assert anchor in s
s = s.replace(anchor, add + anchor)
io.open(p, 'w', encoding='utf-8', newline='').write(s)

# ── check.mjs assertion block ──
p = r'D:\harness清理\dsh-sweeper\test\browser\check.mjs'
s = io.open(p, encoding='utf-8').read()
anchor = """        // A move can fail after every check passed (a locked file). The toast"""
add = """        // A selected file that is already gone must not sit in the list: the page
        // says it was removed, and the row goes away without a rescan.
        let goneServer = null
        try {
          goneServer = spawn(process.execPath, [path.join(here, 'server.mjs')], {
            env: { ...process.env, PORT: String(PORT + 11), DISK_STATE: 'vanished' },
            stdio: ['ignore', 'pipe', 'pipe'],
          })
          let goneReady = false
          goneServer.stdout.on('data', (b) => { if (String(b).includes('ready http')) goneReady = true })
          for (let i = 0; i < 50 && !goneReady; i++) await wait(100)
          if (!goneReady) throw new Error('vanished replay server did not start')
          const gonePage = await openPage(`http://127.0.0.1:${PORT + 11}/?mode=disk&stop=6000`)
          const goneText = async () => String(await gonePage.evaluate('document.body ? document.body.innerText : ""'))
          for (let i = 0; i < 100; i++) {
            if ((await goneText()).includes('msi9f2')) break
            await wait(100)
          }
          await gonePage.evaluate(`(() => {
            const row = [...document.querySelectorAll('input[type=checkbox]')].find((b) => !b.getAttribute('aria-label'))
            if (row) row.click()
            return 'ok'
          })()`)
          await gonePage.evaluate(`(() => {
            const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === '移到回收站')
            if (b) b.click()
            return 'ok'
          })()`)
          await gonePage.evaluate(`(() => {
            const d = document.querySelector('[role=dialog]')
            const b = d && [...d.querySelectorAll('button')].find((x) => x.textContent.trim() === '移到回收站')
            if (b) b.click()
            return 'ok'
          })()`)
          let goneAfter = ''
          for (let i = 0; i < 60; i++) {
            goneAfter = await goneText()
            if (/已经不在磁盘上/.test(goneAfter)) break
            await wait(100)
          }
          ok(/1 个文件已经不在磁盘上了，已从列表里移除/.test(goneAfter), 'a vanished file is named as gone, not as refused')
          ok(!goneAfter.includes('msi9f2'), 'and its row leaves the list without a rescan')
          ok(safeCount(goneAfter) === 1, 'the safe count follows the host recount: expected 1, got ' + safeCount(goneAfter))
        } finally {
          if (goneServer) goneServer.kill()
        }

        // A move can fail after every check passed (a locked file). The toast"""
assert anchor in s
s = s.replace(anchor, add)
io.open(p, 'w', encoding='utf-8', newline='').write(s)
print('patched server + check')
