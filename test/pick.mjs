/**
 * Offline test for the host-side folder picker: only a browser on this machine
 * may open the dialog, a Chinese path survives the Windows console (base64),
 * and cancel / timeout / missing binary each answer distinctly.
 *
 *   node test/pick.mjs
 */

import { decodePickStdout, pickerCommand, pickerCommands, pickFolderNative, pickRequestIsRemote, isLoopbackAddress } from '../lib/pick.js'

const fails = []
const check = (name, ok, detail) => {
  if (ok) console.log('  ✓ ' + name)
  else { console.log('  ✗ ' + name + (detail ? '  [' + detail + ']' : '')); fails.push(name) }
}

// Windows: the path leaves PowerShell base64(UTF-8)-encoded so a Chinese folder
// name survives the GBK console -> UTF-8 Node decode.
const zh = 'C:\\Users\\杜世旗\\桌面\\旧项目'
check('a base64 path decodes as UTF-8, Chinese names included', decodePickStdout(Buffer.from(zh).toString('base64'), { base64: true }).path === zh)
check('CANCELED answers cancelled', decodePickStdout('CANCELED\r\n', { base64: true }).cancelled === true)
check('empty output is a cancel, not a path', decodePickStdout('', { base64: false }).cancelled === true)

const win = pickerCommand('win32')
check('Windows uses PowerShell FolderBrowserDialog', win && win.bin === 'powershell' && /FolderBrowserDialog/.test(win.args.join(' ')) && win.base64 === true, JSON.stringify(win && win.bin))
const mac = pickerCommand('darwin')
check('macOS uses osascript choose folder', mac && mac.bin === 'osascript' && /choose folder/.test(mac.args.join(' ')))
const lin = pickerCommand('linux')
check('Linux uses zenity in directory mode', lin && lin.bin === 'zenity' && lin.args.includes('--directory'))
check('an unsupported platform has no command', pickerCommand('aix') === null)

// The host process may not have System32 on PATH, so the absolute PowerShell
// path is preferred and `pwsh` is tried before the bare name.
const absWin = pickerCommands('win32', { env: { SystemRoot: 'C:\\WINDOWS' }, exists: () => true })
check('Windows prefers the absolute PowerShell path', absWin[0].bin.toLowerCase().endsWith('windows\\system32\\windowspowershell\\v1.0\\powershell.exe') && absWin[0].args.includes('-STA'), absWin[0].bin)
check('pwsh is tried before a bare powershell', absWin.map((c) => c.bin).slice(1).join(',') === 'pwsh,powershell', absWin.map((c) => c.bin).join(','))
const noAbs = pickerCommands('win32', { env: { SystemRoot: 'C:\\WINDOWS' }, exists: () => false })
check('without the absolute file the bare names are still tried', noAbs.map((c) => c.bin).join(',') === 'pwsh,powershell', noAbs.map((c) => c.bin).join(','))

const winTried = []
const winExec = (bin, args, opts, cb) => {
  winTried.push(bin)
  if (winTried.length === 1) return cb(Object.assign(new Error('nope'), { code: 'ENOENT' }))
  cb(null, 'CANCELED')
}
const winFallback = await pickFolderNative({ platform: 'win32', env: { SystemRoot: 'C:\\WINDOWS' }, exists: () => true, exec: winExec })
check('Windows falls back to pwsh when the absolute path fails', winFallback.cancelled === true && winTried.length === 2 && winTried[1] === 'pwsh', winTried.join(','))

check('loopback addresses count as local', isLoopbackAddress('127.0.0.1') && isLoopbackAddress('::1') && isLoopbackAddress('::ffff:127.0.0.1') && isLoopbackAddress(''))
check('a LAN address is not local', isLoopbackAddress('192.168.1.20') === false)
check('a proxied browser is remote', pickRequestIsRemote({ headers: { 'x-forwarded-for': '203.0.113.7' }, socket: { remoteAddress: '127.0.0.1' } }) === true)
check('a local browser is not remote', pickRequestIsRemote({ headers: {}, socket: { remoteAddress: '127.0.0.1' } }) === false)

// A fake exec keeps the suite from opening a real dialog on the developer's screen.
const fakeExec = (err, stdout, stderr = '') => (bin, args, opts, cb) => cb(err, stdout, stderr)

const ok = await pickFolderNative({ platform: 'win32', exec: fakeExec(null, Buffer.from(zh).toString('base64')) })
check('a picked Windows folder comes back as the exact path', ok.path === zh)

const cancel = await pickFolderNative({ platform: 'darwin', exec: fakeExec(Object.assign(new Error('exit 1'), { code: 1 }), '', 'execution error: User canceled. (-128)') })
check('user cancel is a cancel, not an error', cancel.cancelled === true)

const timeout = await pickFolderNative({ platform: 'linux', exec: fakeExec(Object.assign(new Error('killed'), { killed: true, signal: 'SIGKILL' })) }).then(() => null, (e) => e)
check('a chooser that never answers reports a timeout', timeout && /timed out/.test(timeout.message), timeout && timeout.message)

const missing = await pickFolderNative({ platform: 'win32', exec: fakeExec(Object.assign(new Error('nope'), { code: 'ENOENT' })) }).then(() => null, (e) => e)
check('a missing chooser binary is named', missing && /program is missing: powershell/.test(missing.message), missing && missing.message)

const calls = []
const linuxExec = (bin, args, opts, cb) => {
  calls.push(bin)
  if (bin === 'zenity') return cb(Object.assign(new Error('nope'), { code: 'ENOENT' }))
  cb(null, '/home/me/old-project\n')
}
const fallback = await pickFolderNative({ platform: 'linux', exec: linuxExec })
check('Linux falls back from zenity to kdialog', calls.join(',') === 'zenity,kdialog' && fallback.path === '/home/me/old-project', calls.join(','))

const unsupported = await pickFolderNative({ platform: 'aix', exec: fakeExec(null, '') }).then(() => null, (e) => e)
check('an unsupported system says so instead of crashing', unsupported && /no folder picker/.test(unsupported.message))
const disabled = await pickFolderNative({ platform: 'win32', env: { DSH_SWEEPER_NO_NATIVE_DIALOG: '1' }, exec: fakeExec(null, '') }).then(() => null, (e) => e)
check('an opt-out host refuses to open a dialog', disabled && /disabled/.test(disabled.message))

if (fails.length) { console.log('\n' + fails.length + ' FAILED: ' + fails.join(', ')); process.exit(1) }
console.log('pick OK')
