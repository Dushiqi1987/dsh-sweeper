/**
 * The page reads fields off responses; the routes and view builders assemble
 * those objects by hand. A field the page reads but the server never sends is
 * `undefined` forever — the UI silently falls back to a less honest sentence
 * and no test notices. This cross-checks every such pair, without a host.
 *
 *   node test/route-fields.mjs
 */
import { readFile } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const lib = join(dirname(fileURLToPath(import.meta.url)), '..', 'lib')
const [client, index, scan, trash] = await Promise.all(
  ['client.js', 'index.js', 'scan.js', 'trash.js'].map((n) => readFile(join(lib, n), 'utf8')),
)

const fields = (src, name) =>
  [...new Set([...src.matchAll(new RegExp('\\b' + name + '\\.([A-Za-z][A-Za-z0-9]*)', 'g'))].map((m) => m[1]))]

/** Slice from a marker up to (not including) the next one. */
const between = (src, from, to) => {
  const i = src.indexOf(from)
  if (i < 0) return ''
  const j = src.indexOf(to, i + from.length)
  return src.slice(i, j < 0 ? undefined : j)
}

/** Does this object literal declare the key (shorthand or name: value)? */
const sends = (src, name) => new RegExp('\\b' + name + '\\s*[:,}]').test(src)

const reviewRoute = between(index, "route(BASE + '/review'", "route(BASE + '/deep/plan'")
const reviewPayload = reviewRoute.slice(reviewRoute.lastIndexOf('sendJSON(res, 200, {'))
const planView = between(index, 'const planView = (plan) => ({', 'const deepView = (job) => ({')
const deepView = between(index, 'const deepView = (job) => ({', 'const publish = (report) => {')
// The disk tab reads the same field names off its own view builders; a field is
// covered when either view sends it.
const diskView = between(index, 'const diskView = () => ({', "route(BASE + '/disk/roots'")
const diskJobView = between(index, 'const diskJobView = (job) => ({', "route(BASE + '/disk/roots'")
const diskReviewRoute = between(index, "route(BASE + '/disk/review'", "route(BASE + '/disk/cancel'")
const publish = between(index, 'const publish = (report) => {', '\n  const ')
const scanReport = between(scan, '  return {\n    generatedAt', '\n  }\n}')
const listBatches = between(trash, 'export async function listBatches() {', '\nexport ')
const trashRoute = between(index, "route(BASE + '/trash'", '\n    route(')
const trashPayload = trashRoute.slice(trashRoute.lastIndexOf('sendJSON(res, 200, {'))

const reportFields = fields(client, 'report')
const planFields = fields(client, 'plan')
const jobFields = fields(client, 'job')
const batchFields = fields(client, 'batch')
const trashFields = fields(client, 'trash')

// `report` is spread from the scan result and then decorated by publish();
// both halves legitimately contribute a key.
const reportSources = scanReport + publish

const fails = []
const check = (label, list, source) => {
  const missing = list.filter((name) => !sends(source, name))
  if (missing.length) fails.push('the ' + label + ' never sends: ' + missing.join(', '))
}

check('review response', fields(client, 'review'), reviewPayload + diskView + diskReviewRoute)
check('deep plan view', planFields, planView)
check('deep job view', jobFields, deepView + diskJobView)
check('report view', reportFields, reportSources)
check('quarantine batch', batchFields, listBatches)
check('trash response', trashFields, trashPayload)

console.log(fails.length ? '\nFAIL\n- ' + fails.join('\n- ') : '\nroute fields OK')
process.exitCode = fails.length ? 1 : 0
