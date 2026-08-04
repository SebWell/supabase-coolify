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
      // Extraction minimaliste sujet + HTML (mail brut RFC 5322)
      let subject = ''
      let html = raw
      const headers = raw.split(/\r?\n\r?\n/, 1)[0]
      const mSubj = /^Subject:\s*(.*)$/im.exec(headers || '')
      if (mSubj) subject = mSubj[1]
      // GoTrue envoie du HTML multipart — on garde la partie text/html
      const htmlMatch = /Content-Type:\s*text\/html[\s\S]*?\r?\n\r?\n([\s\S]*?)--/.exec(raw)
      if (htmlMatch) html = htmlMatch[1].trim()
      const to = (session.envelope.rcptTo || []).map((r) => r.address).filter(Boolean)
      try {
        if (to.length === 0) throw new Error('no recipients')
        await Promise.all(to.map((addr) => forward(addr, subject, html)))
        console.log(`[smtp-relay] forwarded → ${to.join(', ')} subject="${subject.slice(0, 60)}"`)
        callback()
      } catch (err) {
        console.error(`[smtp-relay] FAILED → ${to.join(', ')}: ${String(err)}`)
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
  res.writeHead(200, { 'content-type': 'application/json' })
  res.end(JSON.stringify({ ok: true }))
}).listen(HEALTH_PORT, '0.0.0.0', () => {
  console.log(`[smtp-relay] health on :${HEALTH_PORT}`)
})
