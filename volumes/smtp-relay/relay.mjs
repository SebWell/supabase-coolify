// BeForBuild — SMTP relay → Cloudflare Email Sending
//
// GoTrue (Supabase Auth) envoie ses emails transactionnels via SMTP. CF Email
// Sending n'expose PAS de SMTP (binding Workers `env.EMAIL.send()`). Ce relais
// reçoit le SMTP sur le réseau docker interne et forwarde chaque email vers
// l'endpoint `/functions/v1/send-email` du worker beforbuild-api (mode raw).
//
// Zéro dépendance tierce au runtime hors `smtp-server` (pur JS) ; l'envoi
// réel est 100% CF Email Sending.
//
// Env :
//   PORT            port SMTP à écouter (défaut 2525)
//   UPSTREAM_URL    endpoint worker (défaut https://api.beforbuild.com)
//   UPSTREAM_SECRET INTERNAL_WEBHOOK_SECRET pour /functions/v1/send-email
//   MAIL_FROM       expéditeur CF (défaut no-reply@beforbuild.com)

import { SMTPServer } from 'smtp-server'
import { createServer } from 'node:http'

const PORT = Number(process.env.PORT || 2525)
const HEALTH_PORT = Number(process.env.HEALTH_PORT || 8788)
const UPSTREAM = (process.env.UPSTREAM_URL || 'https://api.beforbuild.com').replace(/\/$/, '')
const SECRET = process.env.UPSTREAM_SECRET || ''
const MAIL_FROM = process.env.MAIL_FROM || 'no-reply@beforbuild.com'

async function forward(to, subject, html) {
  const res = await fetch(`${UPSTREAM}/functions/v1/send-email`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-internal-secret': SECRET,
    },
    body: JSON.stringify({ raw: true, to_email: to, subject, html }),
  })
  if (!res.ok) {
    const body = await res.text().catch(() => '')
    throw new Error(`send-email upstream ${res.status}: ${body.slice(0, 200)}`)
  }
}

// Décode le quoted-printable (retours de ligne mous + séquences =XX).
function decodeQuotedPrintable(str) {
  return str
    .replace(/=\r?\n/g, '')
    .replace(/=([0-9A-Fa-f]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
}

// Extrait (subject, html) d'un message RFC 5322 brut.
// GoTrue envoie parfois du HTML SIMPLE (sans boundary) : dans ce cas le corps
// suit directement les en-têtes. S'il y a une boundary (multipart), on prend la
// partie text/html. Le message brut (avec en-têtes) ne doit JAMAIS être utilisé
// comme corps HTML.
function parseMessage(raw) {
  const sepMatch = /\r?\n\r?\n/.exec(raw)
  const sepIdx = sepMatch ? sepMatch.index : -1
  const headers = sepIdx >= 0 ? raw.slice(0, sepIdx) : raw
  const body = sepIdx >= 0 ? raw.slice(sepIdx + sepMatch[0].length) : ''

  const mSubj = /^Subject:\s*(.*)$/im.exec(headers)
  const subject = mSubj ? mSubj[1].trim() : ''

  let html = body
  const boundaryMatch = /boundary="?([A-Za-z0-9_\-\.'\(\)\+,\/:?= ]+)"?/i.exec(headers)
  if (boundaryMatch) {
    const boundary = boundaryMatch[1]
    const esc = boundary.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const partRe = new RegExp(
      'Content-Type:\\s*text\\/html[\\s\\S]*?\\r?\\n\\r?\\n([\\s\\S]*?)(?:\\r?\\n)?--' + esc,
      'm',
    )
    const m = partRe.exec(raw)
    if (m) html = m[1].trim()
  }

  if (/quoted-printable/i.test(headers)) {
    html = decodeQuotedPrintable(html)
  }

  return { subject, html }
}

const server = new SMTPServer({
  secure: false,
  authOptional: true,
  disabledCommands: ['STARTTLS'],
  onData(stream, session, callback) {
    const chunks = []
    let size = 0
    stream.on('data', (c) => {
      chunks.push(c)
      size += c.length
    })
    stream.on('end', async () => {
      const raw = Buffer.concat(chunks).toString('utf8')
      const { subject, html } = parseMessage(raw)
      const to = (session.envelope.rcptTo || []).map((r) => r.address).filter(Boolean)
      try {
        if (to.length === 0) throw new Error('no recipients')
        await Promise.all(to.map((addr) => forward(addr, subject, html)))
        callback()
      } catch (err) {
        callback(new Error(`relay failed: ${String(err)}`))
      }
    })
    stream.on('error', (err) => callback(err))
  },
})

server.listen(PORT, '0.0.0.0', () => {
  console.log(`[smtp-relay] listening on :${PORT} → ${UPSTREAM}/functions/v1/send-email`)
})

// Healthcheck HTTP séparé du port SMTP (docker healthcheck)
createServer((_req, res) => {
  res.writeHead(200, { 'content-type': 'text/plain' })
  res.end('ok')
}).listen(HEALTH_PORT, '0.0.0.0', () => {
  console.log(`[smtp-relay] health on :${HEALTH_PORT}`)
})
