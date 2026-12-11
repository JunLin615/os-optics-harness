// Documentation example for an external Magpie gateway: send one stable
// `X-Magpie-Session` header per conversation on every pi-ai model request.
//
// The pinned runtime's `headers:` field holds static values only. A per-
// conversation value comes from the runtime's `llm-pi-ai/request-headers`
// waterfall, whose request carries the Session id. Requests made outside a Session
// carry no id and get no header. Not part of the OS Optics default composition;
// add it with magpie-session-header.patch.yml only when the gateway requires it.

export const name = 'magpie-session-header'

export function apply(ctx) {
  ctx.on('llm-pi-ai/request-headers', (request, headers, next) => {
    if (request.provider === (process.env.MAGPIE_PROVIDER_ID || 'magpie') && request.sessionId !== undefined) {
      headers.set('X-Magpie-Session', String(request.sessionId))
    }
    return next()
  })
}
