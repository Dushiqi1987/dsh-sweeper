import { mkdirSync, writeFileSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { scanRoots } from '../../lib/disk.js'
const d = mkdtempSync(join(tmpdir(), 'nm-'))
function mk(p, n){ mkdirSync(p,{recursive:true}); const f=join(p,'x.bin'); writeFileSync(f, Buffer.alloc(8192)); utimesSync(f,new Date('2026-01-01'),new Date('2026-01-01')); return f }
function mkdtempSync(){ return join(tmpdir(), 'nm-' + Math.random().toString(36).slice(2)) }
const a = mk(join(d,'node_modules'))
const out = await scanRoots([join(d,'node_modules')], { maxEntries: 100 })
console.log(JSON.stringify({ rows: out.rows.length, warnings: out.warnings, deeper: out.deeper }))
