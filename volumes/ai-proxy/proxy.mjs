import { createServer } from 'node:http'
import { Readable } from 'node:stream'

const PORT = Number(process.env.PORT || 8787)
const UPSTREAM = process.env.UPSTREAM_URL || 'https://opencode.ai/zen/go/v1'

// Studio sends fixed OpenAI model ids. Map them to OpenCode Go model ids.
const MODEL_MAP = {
  'gpt-5.4-nano': 'deepseek-v4-flash',
  'gpt-5.3-codex': 'deepseek-v4-pro',
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost')

  if (req.method === 'GET' && url.pathname === '/health') {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ ok: true }))
    return
  }

  let rawBody = ''
  for await (const chunk of req) rawBody += chunk

  let payload = null
  if (rawBody) {
    try {
      payload = JSON.parse(rawBody)
      if (payload && typeof payload.model === 'string' && MODEL_MAP[payload.model]) {
        payload.model = MODEL_MAP[payload.model]
      }
      if (payload && Array.isArray(payload.messages)) {
        const before = payload.messages.length
        payload.messages = payload.messages.filter(
          (m) =>
            !m ||
            m.role !== 'assistant' ||
            Boolean(m.content) ||
            (Array.isArray(m.tool_calls) && m.tool_calls.length > 0)
        )
        if (payload.messages.length !== before) {
          console.log(
            `ai-proxy: dropped ${before - payload.messages.length} empty assistant message(s)`
          )
        }
      }
    } catch {
      // Non-JSON body: forward as-is
    }
  }

  const headers = new Headers()
  for (const name of ['authorization', 'content-type', 'accept', 'openai-organization', 'openai-project']) {
    const value = req.headers[name]
    if (value) headers.set(name, value)
  }
  headers.set('user-agent', 'supabase-studio-ai-proxy/1.0')

  // Studio is configured with OPENAI_BASE_URL=<proxy>/v1, so strip the /v1 prefix
  const path = url.pathname.replace(/^\/v1/, '') || '/'
  const upstreamUrl = `${UPSTREAM}${path}${url.search}`

  const roles = payload?.messages?.map((m) => m.role).join(',') || ''
  console.log(
    `ai-proxy: ${req.method} ${url.pathname} model=${payload?.model ?? '-'} messages=[${roles}]`
  )

  let upstreamRes
  try {
    upstreamRes = await fetch(upstreamUrl, {
      method: req.method,
      headers,
      body: payload !== null ? JSON.stringify(payload) : rawBody || undefined,
    })
  } catch (err) {
    res.writeHead(502, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ error: { message: `ai-proxy: upstream request failed: ${err.message}` } }))
    return
  }

  const respHeaders = new Headers(upstreamRes.headers)
  respHeaders.delete('content-encoding')
  respHeaders.delete('content-length')
  respHeaders.delete('transfer-encoding')

  console.log(`ai-proxy: upstream status=${upstreamRes.status} ${req.method} ${url.pathname}`)

  if (upstreamRes.status >= 400) {
    let errBody = ''
    for await (const chunk of upstreamRes.body) errBody += chunk
    console.log(`ai-proxy: upstream error body: ${errBody.slice(0, 500)}`)
    res.writeHead(upstreamRes.status, Object.fromEntries(respHeaders))
    res.end(errBody)
    return
  }

  if (upstreamRes.body) {
    const nodeStream = Readable.fromWeb(upstreamRes.body)
    nodeStream.pipe(res)
    req.on('close', () => nodeStream.destroy())
  } else {
    res.end()
  }
})

server.listen(PORT, '0.0.0.0', () => {
  console.log(`ai-proxy listening on :${PORT} -> ${UPSTREAM}`)
})
