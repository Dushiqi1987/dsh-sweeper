/**
 * The host reports a provider failure as the last chunk of an otherwise
 * normal stream:
 *
 *   { type: 'finish', reason: { kind: 'error', failure: { message, code } } }
 *
 * It is not a thrown exception and there is no `error` chunk type. A reader
 * that only collects deltas ends up with an empty (or, worse, partial) answer
 * and mistakes a failed, already-billed call for a successful one. Every
 * streaming reader must pass chunks through here and throw what it returns.
 */
export function terminalFailure(chunk) {
  if (!chunk || typeof chunk !== 'object' || chunk.type !== 'finish') return null
  const reason = chunk.reason
  if (!reason || typeof reason !== 'object') return null
  if (reason.kind !== 'error' && reason.kind !== 'aborted') return null
  const failure = reason.failure && typeof reason.failure === 'object' ? reason.failure : {}
  let detail = typeof failure.message === 'string' ? failure.message.trim() : ''
  if (!detail) {
    if (typeof failure.code === 'string' && failure.code.trim()) detail = failure.code.trim()
    else if (typeof failure.status === 'number') detail = 'HTTP ' + failure.status
    else detail = reason.kind === 'aborted' ? 'the model call was aborted' : 'the model call failed'
  }
  const err = new Error('model call failed: ' + detail.replace(/\s+/g, ' ').slice(0, 500))
  err.streamReason = reason.kind
  if (typeof failure.code === 'string' && failure.code) err.failureCode = failure.code
  if (typeof failure.status === 'number') err.failureStatus = failure.status
  if (typeof failure.requestId === 'string' && failure.requestId) err.requestId = failure.requestId
  return err
}
