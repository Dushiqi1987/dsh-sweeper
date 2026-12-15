/**
 * dsh-sweeper · host-side folder picker.
 *
 * The disk page needs the same "choose a folder" dialog an installer shows.
 * A web page never learns the absolute path of a folder it picks (the File
 * System Access API hands out handles, not paths), so the HOST opens the
 * dialog on its own display and the path comes back over the route.
 *
 * Two ways, preferred first:
 *   1. the host's own DSH capability: `ctx.get('directoryPicker')` →
 *      `.capability()` with `kind: 'native'` (DSH Desktop's dialog);
 *   2. our own child process — PowerShell FolderBrowserDialog on Windows,
 *      osascript on macOS, zenity/kdialog on Linux — the same approach
 *      dsh-remote's local picker uses, including the base64 stdout contract so
 *      a Chinese folder name survives the GBK console.
 *
 * A dialog is painted on the HOST's display. A browser behind a tunnel, proxy
 * or on another machine would sit waiting for a panel it cannot see, so such
 * requests are refused before anything spawns.
 */

import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'

export const PICK_TIMEOUT_MS = 120000

/** Addresses that mean "the browser is on this host". Unknown counts as local. */
const LOOPBACK = /^(?:127(?:\.\d{1,3}){3}|::1|0:0:0:0:0:0:0:1|::ffff:127(?:\.\d{1,3}){3})$/i

export function isLoopbackAddress(value) {
  const address = String(value || '').trim()
  if (!address) return true
  return LOOPBACK.test(address)
}

/** Whether the request comes from a browser that cannot see the host's screen. */
export function pickRequestIsRemote(req, env = process.env) {
  if (String(env.DSH_SWEEPER_ALLOW_REMOTE_DIALOG || '') && env.DSH_SWEEPER_ALLOW_REMOTE_DIALOG !== '0') return false
  const headers = (req && req.headers) || {}
  const hops = [
    headers['cf-connecting-ip'],
    headers['true-client-ip'],
    headers['x-real-ip'],
    ...String(headers['x-forwarded-for'] || '').split(','),
  ].map((hop) => String(hop || '').trim()).filter(Boolean)
  if (hops.some((hop) => !isLoopbackAddress(hop))) return true
  const peer = req && req.socket && req.socket.remoteAddress
  return !isLoopbackAddress(peer)
}

/** Decode the chooser child's stdout into { path } | { cancelled }. */
export function decodePickStdout(stdout, { base64 = false } = {}) {
  let p = String(stdout || '').replace(/[\r\n]+$/, '').trim()
  if (base64 && p && p !== 'CANCELED') {
    try { p = Buffer.from(p, 'base64').toString('utf8') } catch { /* keep raw */ }
  }
  return p === 'CANCELED' ? { cancelled: true } : (p ? { path: p } : { cancelled: true })
}

/** Windows one-liner: prints base64(UTF-8) of the chosen path or CANCELED. */
export function win32FolderPickScript() {
  return (
    `Add-Type -AssemblyName System.Windows.Forms;` +
    `$f = New-Object System.Windows.Forms.FolderBrowserDialog;` +
    `$f.Description = 'Select Folder to Clean';` +
    `if ($f.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($f.SelectedPath)) } else { 'CANCELED' }`
  )
}

const WIN32_ARGS = ['-NoProfile', '-STA', '-Command']

/**
 * Every PowerShell we can try, best first. The host process may run with a
 * PATH that lacks System32 (Electron launchers often do), and a bare
 * `powershell` then fails with ENOENT even on a normal Windows install — so
 * the absolute path from %SystemRoot% comes first, then PowerShell 7 (`pwsh`),
 * then the bare name as a last resort.
 */
export function windowsPickCommands({ env = process.env, exists = existsSync } = {}) {
  const root = String(env.SystemRoot || env.windir || 'C:\\Windows').replace(/[\\/]+$/, '')
  const absolute = [root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'].join('\\')
  const script = win32FolderPickScript()
  const out = []
  if (exists(absolute)) out.push({ bin: absolute, args: [...WIN32_ARGS, script], base64: true })
  out.push({ bin: 'pwsh', args: [...WIN32_ARGS, script], base64: true })
  out.push({ bin: 'powershell', args: [...WIN32_ARGS, script], base64: true })
  return out
}

/** All commands to try for a platform, best first. */
export function pickerCommands(platform, opts = {}) {
  if (platform === 'win32') return windowsPickCommands(opts)
  const one = pickerCommand(platform)
  return one ? [one] : []
}

/** The native command for a platform, or null when there is none. */
export function pickerCommand(platform) {
  if (platform === 'win32') {
    return { bin: 'powershell', args: [...WIN32_ARGS, win32FolderPickScript()], base64: true }
  }
  if (platform === 'darwin') {
    return { bin: 'osascript', args: ['-e', 'set selectedFolder to choose folder with prompt "Select Folder to Clean"', '-e', 'POSIX path of selectedFolder'] }
  }
  if (platform === 'linux') {
    return { bin: 'zenity', args: ['--file-selection', '--directory', '--title=Select Folder to Clean'] }
  }
  return null
}

/** Run one chooser child and map its exit into { path } / { cancelled } / Error. */
export function runPick({ bin, args, base64, timeoutMs = PICK_TIMEOUT_MS, exec = execFile }) {
  return new Promise((resolve, reject) => {
    // SIGKILL on timeout: a chooser that ignores SIGTERM would keep its modal
    // panel on the host's screen after the request is gone.
    exec(bin, args, { timeout: timeoutMs, killSignal: 'SIGKILL', maxBuffer: 1 << 20 }, (err, stdout, stderr) => {
      const msg = String(stderr || '')
      if (err) {
        if (err.code === 1 && /(?:user canceled|-128)/i.test(msg)) return resolve({ cancelled: true })
        if (err.signal || err.killed) return reject(new Error('the folder dialog timed out'))
        if (err.code === 'ENOENT') return reject(new Error('the folder picker program is missing: ' + bin))
        return reject(new Error('the folder dialog could not open'))
      }
      resolve(decodePickStdout(stdout, { base64 }))
    })
  })
}

/** Open the OS folder dialog on this host; resolves with then chosen path. */
export async function pickFolderNative({ platform = process.platform, env = process.env, exists = existsSync, exec = execFile } = {}) {
  if (String(env.DSH_SWEEPER_NO_NATIVE_DIALOG || '') && env.DSH_SWEEPER_NO_NATIVE_DIALOG !== '0') {
    return Promise.reject(new Error('the folder dialog is disabled on this host'))
  }
  if (platform === 'linux') {
    const cmd = pickerCommand('linux')
    return runPick({ ...cmd, exec }).catch((err) => {
      if (err && /program is missing/.test(err.message)) {
        return runPick({ bin: 'kdialog', args: ['--getexistingdirectory', '.', '--title', 'Select Folder to Clean'], exec })
      }
      throw err
    })
  }
  const cmds = pickerCommands(platform, { env, exists })
  if (!cmds.length) return Promise.reject(new Error('this system has no folder picker'))
  let last = cmds[cmds.length - 1]
  for (const cmd of cmds) {
    last = cmd
    try {
      return await runPick({ ...cmd, exec })
    } catch (err) {
      if (!/program is missing/.test(String((err && err.message) || ''))) throw err
    }
  }
  throw new Error('the folder picker program is missing: ' + last.bin)
}
