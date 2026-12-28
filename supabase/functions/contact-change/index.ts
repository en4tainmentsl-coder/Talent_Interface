// ═══════════════════════════════════════════════════════════════════════════
// contact-change  —  En4tainment
// Confirms a change of contact email or mobile from the OLD email address.
// Todoist 6j4gJ3F4v6fq53VX. Database side: Audience-Interface migration
// 20261228133000, which refuses a direct write once a profile is submitted.
//
//   action   who                      does
//   request  the signed-in performer  opens the change, emails the old address
//   view     whoever holds the link   shows what would change; changes nothing
//   confirm  whoever holds the link   applies it, tells the old and new address
//   refuse   whoever holds the link   drops it, alerts En4tainment
//
// OPENING THE LINK NEVER CONFIRMS. Mail scanners open links, so the page has
// to be read and a button pressed.
//
// The link holder may not be signed in, so the token is the proof. It is 32
// random bytes, works once, lasts 24 hours, and only its SHA-256 is stored.
//
// verify_jwt = true like every other function: a signed-out visitor's request
// carries the public key, which passes the gateway.
//
// New details are masked on the page and in every email. The old inbox may by
// now belong to someone else, and they need to recognise a change, not learn a
// phone number.
// ═══════════════════════════════════════════════════════════════════════════

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.0'

const PAGE_URL = 'https://app.en4tainment.com/confirm-contact'

const ALLOWED_ORIGINS = [
  'https://app.en4tainment.com',
  'https://talent-interface.en4tainment-sl.workers.dev',
  'http://localhost:5173',
  'http://localhost:3000',
]

function cors(req: Request): Record<string, string> {
  const origin = req.headers.get('Origin') ?? ''
  const allowed = ALLOWED_ORIGINS.includes(origin)
  return {
    'Access-Control-Allow-Origin': allowed ? origin : ALLOWED_ORIGINS[0],
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Vary': 'Origin',
  }
}

// Same rule as the talent_contact_changes_email_format CHECK.
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const TOKEN_RE = /^[0-9a-f]{64}$/

const hex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')

async function sha256(text: string): Promise<string> {
  return hex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))))
}

function maskEmail(email: string): string {
  const at = email.lastIndexOf('@')
  return `${email.slice(0, 1)}•••${email.slice(at)}`
}

function maskMobile(mobile: string): string {
  return `••• ${mobile.slice(-3)}`
}

type Change = {
  outcome: string
  talent_id: string
  stage_name: string | null
  old_email: string
  old_mobile: string | null
  new_email: string
  new_mobile: string
}

// null means "not changing", so the page and emails list only what is.
function describe(c: Change) {
  return {
    new_email:  c.new_email !== c.old_email ? maskEmail(c.new_email) : null,
    new_mobile: c.new_mobile !== c.old_mobile ? maskMobile(c.new_mobile) : null,
  }
}

Deno.serve(async (req: Request) => {
  const corsHeaders = cors(req)
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })

  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })

  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405)

  try {
    const url        = Deno.env.get('SUPABASE_URL')!
    const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
    const admin      = createClient(url, serviceKey)

    const send = async (template: string, to: string | null, data: Record<string, unknown>) => {
      try {
        const res = await fetch(`${url}/functions/v1/send-email`, {
          method: 'POST',
          headers: { 'Authorization': `Bearer ${serviceKey}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ template, to, data }),
        })
        if (!res.ok) {
          console.error('contact-change: send-email failed', template, res.status)
          return false
        }
        return true
      } catch (e) {
        console.error('contact-change: send-email threw', template, String(e))
        return false
      }
    }

    const body = await req.json().catch(() => null) as Record<string, unknown> | null
    const action = body?.action

    // ── request ────────────────────────────────────────────────────────────
    if (action === 'request') {
      const userClient = createClient(url, Deno.env.get('SUPABASE_ANON_KEY')!, {
        global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } },
      })
      const { data: { user }, error: authError } = await userClient.auth.getUser()
      if (authError || !user) return json({ error: 'Please sign in again.' }, 401)

      const email  = typeof body?.email === 'string' ? body.email.trim() : ''
      const mobile = typeof body?.mobile === 'string' ? body.mobile.trim() : ''
      if (!EMAIL_RE.test(email) || email.length > 254) return json({ error: 'Enter a valid email address.' }, 400)
      if (mobile.length < 8 || mobile.length > 30) return json({ error: 'Enter a valid mobile number.' }, 400)

      const token = hex(crypto.getRandomValues(new Uint8Array(32)))
      const { data, error } = await admin.rpc('request_contact_change', {
        p_user_id: user.id, p_email: email, p_mobile: mobile, p_token_hash: await sha256(token),
      })
      if (error) {
        console.error('request_contact_change failed:', error.code, error.message)
        // 42501 messages are written for the performer.
        if (error.code === '42501') return json({ error: error.message }, 409)
        return json({ error: 'Could not start the change. Please try again.' }, 500)
      }

      const change = data as Change
      if (change.outcome === 'unchanged') return json({ outcome: 'unchanged' })
      if (change.outcome === 'too_soon') {
        return json({ error: 'We just sent a link. Please wait a minute before asking for another.' }, 429)
      }
      if (change.outcome === 'too_many') {
        return json({ error: 'Too many links have been sent today. Please try again tomorrow, or contact support@en4tainment.com.' }, 429)
      }

      const sent = await send('contact_change_confirm', change.old_email, {
        stage_name: change.stage_name,
        ...describe(change),
        link: `${PAGE_URL}?token=${token}`,
      })
      if (!sent) {
        // A change nobody can confirm would sit there for a day.
        const { error: undoError } = await admin
          .from('talent_contact_changes').delete().eq('talent_id', change.talent_id)
        if (undoError) console.error('contact-change: could not undo', undoError.code)
        return json({ error: 'We could not send the confirmation email, so nothing was changed. Please try again.' }, 502)
      }
      return json({ outcome: 'sent' })
    }

    // ── view, confirm, refuse ──────────────────────────────────────────────
    if (action === 'view' || action === 'confirm' || action === 'refuse') {
      const token = body?.token
      if (typeof token !== 'string' || !TOKEN_RE.test(token)) return json({ outcome: 'invalid' })

      const { data, error } = await admin.rpc('resolve_contact_change', {
        p_token_hash: await sha256(token), p_decision: action,
      })
      if (error) {
        console.error('resolve_contact_change failed:', error.code, error.message)
        return json({ error: 'Something went wrong. Please try again.' }, 500)
      }

      const change = data as Change
      if (change.outcome !== 'ok') return json({ outcome: 'invalid' })
      const shown = describe(change)

      // The decision is already stored, so a failed notice is logged by send()
      // and does not turn a completed change into an error.
      if (action === 'confirm') {
        const recipients = new Set([change.old_email, change.new_email])
        await Promise.all([...recipients].map((to) =>
          send('contact_change_done', to, { stage_name: change.stage_name, ...shown })))
      }
      if (action === 'refuse') {
        const alerted = await send('contact_change_refused_admin', null, {
          stage_name: change.stage_name, talent_id: change.talent_id, ...shown,
        })
        if (!alerted) console.error('CONTACT CHANGE REFUSED, ALERT NOT DELIVERED for', change.talent_id)
      }
      return json({ outcome: 'ok', ...shown })
    }

    return json({ error: 'Unknown action' }, 400)
  } catch (err) {
    console.error('contact-change error:', err)
    return json({ error: 'Something went wrong. Please try again.' }, 500)
  }
})
