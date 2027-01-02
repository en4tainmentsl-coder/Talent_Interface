// ═══════════════════════════════════════════════════════════════════════════
// submit-nic  —  En4tainment
// Accepts a raw NIC number, hashes it server-side with an HMAC key held in
// Vault, and stores only the hash plus the last four digits.
//
// The raw number is never persisted and never logged. Hashing must happen
// here rather than in the browser: a client-computed hash proves nothing,
// since the client could send any value it likes.
//
// Duplicate NICs are rejected — one identity card, one talent account.
//
// So is a number that disagrees with the date of birth on the profile. This is
// the only place the two can be compared, because the raw number goes no
// further. The reviewers are told at alerts@, at most once a day per performer,
// without the number or the date.
// ═══════════════════════════════════════════════════════════════════════════

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.0'

const ALLOWED_ORIGINS = [
  'https://www.en4tainment.com',
  'https://en4tainment.com',
  'https://app.en4tainment.com',
  'http://localhost:5173',
  'http://localhost:3000',
];

// Origin allowlist rather than '*'. Every caller of this function sends a JWT
// in the Authorization header and a hostile origin cannot read a Supabase
// session out of localStorage, so the wildcard was not an open door -- but it
// is defence in depth, and the three Cloudinary functions already do this.
// Kept byte-identical to the implementation in cloudinary-sign.
//
// Falls back to the canonical origin rather than echoing an unknown one, so an
// unlisted origin gets a response the browser refuses instead of a permissive
// one. Vary: Origin stops a cache serving one origin's response to another.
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

// Sri Lankan NIC: 9 digits + V/X (old), or 12 digits (new).
const NIC_OLD = /^[0-9]{9}[VXvx]$/
const NIC_NEW = /^[0-9]{12}$/

function normaliseNic(raw: string): string | null {
  const s = raw.replace(/[\s-]/g, '').toUpperCase()
  if (NIC_OLD.test(s) || NIC_NEW.test(s)) return s
  return null
}

// One card, one code. An old number and its 12-digit form belong to the same
// person: 851234567V is 198512304567. Hashed as typed, they would count as two
// people and one NIC could open two accounts. The old format was only ever issued
// to people born in the 1900s.
//
// Changing this changes every code made from an old number.
function canonicalNic(nic: string): string {
  return nic.length === 12 ? nic : `19${nic.slice(0, 5)}0${nic.slice(5, 9)}`
}

// Does a Sri Lankan NIC number agree with a date of birth?
//
//   Old, 9 digits + V/X   YY DDD ....    123456789V
//   New, 12 digits        YYYY DDD ....  199012345678
//
// DDD is the day of the year, with 500 added for women. The card counts every
// year as if it had 29 February, so 1 March is always day 61.
//
// Published descriptions disagree about that in years without a 29 February:
// some count 1 March as day 60. Both are accepted from March onwards in those
// years. Being one day too lenient is harmless; refusing an honest performer
// is not.
//
// An old number holds only two digits of the year, so only those are compared.

const MONTH_DAYS = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]

type NicCheck = 'match' | 'mismatch' | 'invalid'

/** `nic` already normalised by submit-nic. `dob` is YYYY-MM-DD. */
function checkNicBirthDate(nic: string, dob: string): NicCheck {
  const isNew = nic.length === 12
  const nicYear = Number(nic.slice(0, isNew ? 4 : 2))
  const code    = Number(nic.slice(isNew ? 4 : 2, isNew ? 7 : 5))
  const nicDay  = code > 500 ? code - 500 : code
  if (nicDay < 1 || nicDay > 366) return 'invalid'

  const [year, month, day] = dob.split('-').map(Number)
  if (nicYear !== (isNew ? year : year % 100)) return 'mismatch'

  const expected = MONTH_DAYS.slice(0, month - 1).reduce((a, b) => a + b, 0) + day
  if (nicDay === expected) return 'match'

  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0
  return !leap && month > 2 && nicDay === expected - 1 ? 'match' : 'mismatch'
}

async function hmacHex(key: string, message: string): Promise<string> {
  const enc = new TextEncoder()
  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    enc.encode(key),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const sig = await crypto.subtle.sign('HMAC', cryptoKey, enc.encode(message))
  return Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
}

const ALERT_EVERY_MS = 24 * 60 * 60 * 1000

// Counts the refusal and tells the reviewers. Never changes the answer the
// performer gets: a failure here is logged and the NIC is refused all the same.
// deno-lint-ignore no-explicit-any
async function reportMismatch(admin: any, talent: { id: string; stage_name: string | null }) {
  const { data: row, error: readError } = await admin
    .from('talent_identity')
    .select('nic_dob_mismatch_count, nic_dob_alerted_at')
    .eq('talent_id', talent.id)
    .maybeSingle()
  if (readError) console.error('submit-nic: mismatch read failed:', readError.code)

  const count = (row?.nic_dob_mismatch_count ?? 0) + 1
  const due = !row?.nic_dob_alerted_at ||
    Date.now() - new Date(row.nic_dob_alerted_at).getTime() >= ALERT_EVERY_MS

  let sent = false
  if (due) {
    try {
      const res = await fetch(`${Deno.env.get('SUPABASE_URL')}/functions/v1/send-email`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          template: 'nic_dob_mismatch_admin',
          data: { stage_name: talent.stage_name, talent_id: talent.id, attempts: count },
        }),
      })
      sent = res.ok
      if (!res.ok) console.error('submit-nic: mismatch alert failed', res.status)
    } catch (e) {
      console.error('submit-nic: mismatch alert threw', String(e))
    }
  }

  // Marked as told only if it was sent, so a failed email is tried again.
  const { error: writeError } = await admin
    .from('talent_identity')
    .upsert({
      talent_id:              talent.id,
      nic_dob_mismatch_count: count,
      ...(sent ? { nic_dob_alerted_at: new Date().toISOString() } : {}),
    }, { onConflict: 'talent_id' })
  if (writeError) console.error('submit-nic: mismatch count failed:', writeError.code)
}

Deno.serve(async (req: Request) => {
  const corsHeaders = cors(req);
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })

  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })

  try {
    // ── Authenticate ───────────────────────────────────────────────────────
    const authHeader = req.headers.get('Authorization')
    if (!authHeader) return json({ error: 'Missing authorization header' }, 401)

    const userClient = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_ANON_KEY')!,
      { global: { headers: { Authorization: authHeader } } },
    )

    const { data: { user }, error: authError } = await userClient.auth.getUser()
    if (authError || !user) return json({ error: 'Unauthorized' }, 401)

    const admin = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
    )

    // ── Validate ───────────────────────────────────────────────────────────
    const { nic_number } = await req.json()

    if (!nic_number || typeof nic_number !== 'string') {
      return json({ error: 'nic_number is required' }, 400)
    }

    const nic = normaliseNic(nic_number)
    if (!nic) {
      return json({
        error: 'Invalid NIC format. Expected 12 digits, or 9 digits followed by V or X.',
      }, 400)
    }

    // ── Resolve the caller's talent profile ────────────────────────────────
    const { data: talentRow } = await admin
      .from('profiles_talent')
      .select('id, stage_name, date_of_birth')
      .eq('user_id', user.id)
      .maybeSingle()

    if (!talentRow) return json({ error: 'No talent profile for this user' }, 400)

    // ── Compare with the date of birth ─────────────────────────────────────
    if (!talentRow.date_of_birth) {
      return json({ error: 'Enter your date of birth before your NIC number.' }, 400)
    }

    const check = checkNicBirthDate(nic, talentRow.date_of_birth)
    if (check === 'invalid') {
      return json({ error: 'That is not a valid NIC number. Check it and type it again.' }, 400)
    }
    if (check === 'mismatch') {
      await reportMismatch(admin, talentRow)
      return json({
        code:  'dob_mismatch',
        error: 'Your NIC number and date of birth don\'t match. Check both and correct the one that is wrong. If both are right, email support@en4tainment.com.',
      }, 422)
    }

    // ── Hash ───────────────────────────────────────────────────────────────
    const { data: key, error: keyError } = await admin.rpc('get_nic_hmac_key')
    if (keyError || !key) {
      console.error('vault key lookup failed:', keyError)
      return json({ error: 'Server misconfiguration' }, 500)
    }

    const canonical = canonicalNic(nic)
    const nicHash = await hmacHex(key, canonical)

    // The same four digits end both forms of a number.
    const lastFour = canonical.slice(-4)

    // ── Duplicate check ────────────────────────────────────────────────────
    const { data: existing } = await admin
      .from('talent_identity')
      .select('talent_id')
      .eq('nic_hash', nicHash)
      .maybeSingle()

    if (existing && existing.talent_id !== talentRow.id) {
      // Deliberately vague: confirming which account holds it would leak
      // that a specific NIC is registered.
      return json({
        error: 'This identity document is already associated with another account. Please contact support.',
      }, 409)
    }

    // ── Persist ────────────────────────────────────────────────────────────
    const { error: upsertError } = await admin
      .from('talent_identity')
      .upsert({
        talent_id:     talentRow.id,
        nic_hash:      nicHash,
        nic_last_four: lastFour,
        nic_checked_dob: talentRow.date_of_birth,
        updated_at:    new Date().toISOString(),
      }, { onConflict: 'talent_id' })

    if (upsertError) {
      console.error('talent_identity upsert failed:', upsertError.code)
      if (upsertError.code === '23505') {
        return json({
          error: 'This identity document is already associated with another account. Please contact support.',
        }, 409)
      }
      return json({ error: 'Failed to save identity details' }, 500)
    }

    // ── Advance status if KYC is now complete ──────────────────────────────
    const { data: row } = await admin
      .from('talent_identity')
      .select('nic_hash, nic_last_four, nic_front_public_id, nic_back_public_id, kyc_status')
      .eq('talent_id', talentRow.id)
      .single()

    const complete = !!(
      row?.nic_hash &&
      row?.nic_last_four &&
      row?.nic_front_public_id &&
      row?.nic_back_public_id
    )

    // 'rejected' too: a corrected number should stop reading as refused.
    if (complete && ['pending', 'rejected'].includes(row?.kyc_status ?? '')) {
      await admin
        .from('talent_identity')
        .update({ kyc_status: 'submitted', updated_at: new Date().toISOString() })
        .eq('talent_id', talentRow.id)
    }

    return json({
      success:       true,
      nic_last_four: lastFour,
      nic_checked_dob: talentRow.date_of_birth,
      kyc_status:    complete ? 'submitted' : 'pending',
    })

  } catch (err) {
    console.error('submit-nic error:', err)
    return json({ error: 'Internal server error' }, 500)
  }
})
