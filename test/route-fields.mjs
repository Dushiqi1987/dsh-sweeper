/**
 * The page reads fields off the review response; the route builds that object
 * by hand. A field the page reads but the route never sends is `undefined`
 * forever — the UI silently falls back to a less honest sentence. This checks
 * both sides agree, without starting a host.
 *
 *   node test/route-fields.mjs
 */
import { readFile } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const lib = join(dirname(fileURLToPath(import.meta.url)), '..', 'lib')
const client = await readFile(join(lib, 'client.js'), 'utf8')
const index = await readFile(join(lib, 'index.js'), 'utf8')

const read = [...new Set([...client.matchAll(/\breview\.([A-Za-z][A-Za-z0-9]*)/g)].map((m) => m[1]))]
const start = index.indexOf("route(BASE + '/review'")
const end = index.indexOf("route(BASE + '/deep/plan'")
const seg = index.slice(start, end)
const payload = seg.slice(seg.lastIndexOf('sendJSON(res, 200, {'))

const missing = read.filter((name) => !new RegExp('\\b' + name + '\\s*[:,}]').test(payload))
const fails = []
if (missing.length) fails.push('the review response never sends: ' + missing.join(', '))

console.log(fails.length ? '\nFAIL\n- ' + fails.join('\n- ') : '\nroute fields OK')
process.exitCode = fails.length ? 1 : 0
