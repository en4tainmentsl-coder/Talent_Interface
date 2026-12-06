// ═══════════════════════════════════════════════════════════════════════════
// record-consent  —  En4tainment
// Records that the calling user accepted specific versions of specific legal
// documents. Called by both apps: En410 for the talent documents, Audience for
// the client/venue ones.
//
// WHAT THIS FUNCTION DOES NOT ACCEPT
//   * A user id. Taken from the verified JWT. A client-supplied one would let
//     anyone record consent on anyone's behalf.
//   * An IP address or user agent. Both are read from the request headers
//     here. Evidence the client controls is not evidence — and PDPA
//     Schedule III(a) requires the controller to DEMONSTRATE consent, which a
//     forgeable record cannot do.
//
// Accepting the same version twice is not an error. The unique constraint on
// (user_id, document, document_version) makes a repeat a no-op rather than a
// second fact, so a double-submit or a retry is harmless.
//
// This function does not decide WHICH documents are required or what the
// current version is. The documents live in the repos, so each app knows its
// own current versions and this records what was accepted.
// ═══════════════════════════════════════════════════════════════════════════

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.0'

const ALLOWED_ORIGINS = [
  'https://www.en4tainment.com',
  'https://en4tainment.com',
  'https://app.en4tainment.com',
  'https://talent-interface.en4tainment-sl.workers.dev',
  'https://audience-interface.en4tainment-sl.workers.dev',
  'http://localhost:5173',
  'http://localhost:3000',
];

function cors(req: Request): Record<string, string> {
  const origin = req.headers.get('Origin') ?? '';
  const allowed = ALLOWED_ORIGINS.includes(origin);
  return {
    'Access-Control-Allow-Origin': allowed ? origin : ALLOWED_ORIGINS[0],
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Vary': 'Origin',
  };
}

// Must match the public.consent_document enum exactly. A value not in this
// list is refused here rather than reaching Postgres as a 22P02.
const DOCUMENTS = [
  'talent_privacy_policy',
  'talent_terms',
  'client_venue_privacy_policy',
  'client_venue_terms',
  'client_venue_cookie_policy',
] as const;

// Matches the user_consents_version_format CHECK.
const VERSION_RE = /^v[0-9]+\.[0-9]+$/
const MAX_ITEMS = 5
const USER_AGENT_MAX = 500

// x-forwarded-for is a comma-separated chain; the first entry is the client.
// Returns null rather than a guess when there is nothing usable — a wrong IP
// in an evidence record is worse than an absent one.
function clientIp(req: Request): string | null {
  const chain = req.headers.get('x-forwarded-for')
  if (!chain) return null
  const first = chain.split(',')[0]?.trim()
  return first && first.length > 0 && first.length <= 45 ? first : null
}

Deno.serve(async (req: Request) => {
  const corsHeaders = cors(req);
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })

  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })

  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405)

  try {
    const authHeader = req.headers.get('Authorization')
    if (!authHeader) return json({ error: 'Missing authorization header' }, 401)

    const userClient = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_ANON_KEY')!,
      { global: { headers: { Authorization: authHeader } } },
    )

    const { data: { user }, error: authError } = await userClient.auth.getUser()
    if (authError || !user) return json({ error: 'Unauthorized' }, 401)

    const body = await req.json().catch(() => null)
    if (!body || typeof body !== 'object') return json({ error: 'A JSON body is required' }, 400)

    const { consents } = body as Record<string, unknown>
    if (!Array.isArray(consents) || consents.length === 0) {
      return json({ error: 'consents must be a non-empty array' }, 400)
    }
    if (consents.length > MAX_ITEMS) {
      return json({ error: `At most ${MAX_ITEMS} documents per call` }, 400)
    }

    const rows: Array<Record<string, unknown>> = []
    const ip = clientIp(req)
    const ua = (req.headers.get('User-Agent') ?? '').slice(0, USER_AGENT_MAX) || null

    for (const item of consents) {
      if (!item || typeof item !== 'object') {
        return json({ error: 'Each consent must be an object' }, 400)
      }
      const { document, version } = item as Record<string, unknown>

      if (typeof document !== 'string' || !DOCUMENTS.includes(document as typeof DOCUMENTS[number])) {
        return json({ error: `Unknown document: ${String(document)}` }, 400)
      }
      if (typeof version !== 'string' || !VERSION_RE.test(version)) {
        return json({ error: `Invalid version for ${document}` }, 400)
      }

      rows.push({
        user_id: user.id,
        document,
        document_version: version,
        ip_address: ip,
        user_agent: ua,
      })
    }

    const admin = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
    )

    // ignoreDuplicates makes a repeat acceptance a no-op. The row that already
    // exists keeps its original accepted_at, which is the honest record of when
    // consent was actually given.
    const { error: insertError } = await admin
      .from('user_consents')
      .upsert(rows, {
        onConflict: 'user_id,document,document_version',
        ignoreDuplicates: true,
      })

    if (insertError) {
      console.error('record-consent insert failed', insertError)
      return json({ error: 'Could not record consent' }, 500)
    }

    return json({ recorded: rows.length })
  } catch (err) {
    console.error('record-consent unexpected error', err)
    return json({ error: 'Unexpected error' }, 500)
  }
})