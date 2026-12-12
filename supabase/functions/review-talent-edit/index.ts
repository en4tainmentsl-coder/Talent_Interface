// ═══════════════════════════════════════════════════════════════════════════
// review-talent-edit  —  En4tainment
// The reviewer's approve/reject action on a PENDING PROFILE EDIT.
// D-033 point 4. Plan task 6. Spec: Todoist 6j45G7mfCGp29m2X.
//
// Sibling of review-talent, which reviews a profile for the FIRST time. This
// one reviews a change to a profile that is already approved and already
// public. The two are deliberately separate functions calling separate
// database functions, because the gates are different:
//
//   review-talent       first approval. Checks the NIC images were opened,
//                       checks profile completeness, promotes the profile.
//   review-talent-edit  a change to a live profile. No KYC check (Praveen,
//                       2026-12-10: identity is not re-verified for an edit,
//                       and the identity fields cannot change at all). The
//                       live profile stays approved and public throughout.
//
// Called by the edit-review Directus extension using the reviewer's own
// SUPABASE session, the same way kyc-document-review calls review-talent. The
// reviewer's identity comes from that session and NEVER from the request body:
// a panel that could name its own approver is a panel that can forge the
// second signature.
//
// WHY THERE IS NO EMAIL HERE, unlike review-talent. Whether the talent is told
// their edit was approved or rejected is an open product call (design doc,
// 2026-12-10). The templates that exist say "your profile is approved", which
// is wrong for an edit and would read as a second approval of the whole
// profile. Until that call is made and a template written, the talent sees the
// state in En410 instead. Nothing here silently emails the wrong thing.
//
// WHY THE REASON LIST IS THE FULL ENUM. documents_unclear and
// identity_mismatch make little sense for an edit, but this function is a thin
// faithful wrapper: it must not refuse a value the database would accept. The
// Directus panel offers the sensible subset; that is a UX choice and it lives
// in the panel.
// ═══════════════════════════════════════════════════════════════════════════

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.0'

const ALLOWED_ORIGINS = [
  'https://admin.en4tainment.com',
  'https://www.en4tainment.com',
  'https://en4tainment.com',
  'https://app.en4tainment.com',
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

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const REASONS = ['documents_unclear', 'identity_mismatch', 'incomplete_profile',
                 'unsuitable_content', 'duplicate_account', 'other']

// Destroys a Cloudinary asset that no row points at any more.
//
// DUPLICATED FROM process-upload, which uses the identical call to clean up
// after a refused upload. The two functions share no module. Both mirror
// cloudinary-delete's proven pattern: the Admin API DELETE endpoint rather
// than POST /destroy, which returns "not found" for assets that demonstrably
// exist when the account is in dynamic folder mode; and the per-asset outcome
// in the body is checked, because Cloudinary can return 200 with a false
// 'not_found' for an asset that is still live.
async function destroyCloudinaryAsset(publicId: string): Promise<boolean> {
  const cloudName = Deno.env.get('CLOUDINARY_CLOUD_NAME')
  const apiKey    = Deno.env.get('CLOUDINARY_API_KEY')
  const apiSecret = Deno.env.get('CLOUDINARY_API_SECRET')

  if (!cloudName || !apiKey || !apiSecret) {
    console.error('review-talent-edit: missing Cloudinary env vars, cannot clean up', publicId)
    return false
  }

  const authBasic = btoa(`${apiKey}:${apiSecret}`)
  const url = new URL(`https://api.cloudinary.com/v1_1/${cloudName}/resources/image/upload`)
  url.searchParams.append('public_ids[]', publicId)

  try {
    const res = await fetch(url.toString(), {
      method: 'DELETE',
      headers: { Authorization: `Basic ${authBasic}` },
    })
    if (!res.ok) {
      console.error('review-talent-edit: Cloudinary cleanup HTTP error', res.status, publicId)
      return false
    }
    const data = await res.json()
    const outcome = data?.deleted?.[publicId] ?? 'unknown'
    if (outcome !== 'deleted') {
      console.error('review-talent-edit: Cloudinary cleanup unconfirmed', outcome, publicId)
      return false
    }
    return true
  } catch (err) {
    console.error('review-talent-edit: Cloudinary cleanup threw', String(err), publicId)
    return false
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

  try {
    const authHeader = req.headers.get('Authorization')
    if (!authHeader) return json({ error: 'Missing authorization header' }, 401)

    const url        = Deno.env.get('SUPABASE_URL')!
    const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!

    const userClient = createClient(url, Deno.env.get('SUPABASE_ANON_KEY')!, {
      global: { headers: { Authorization: authHeader } },
    })
    const { data: { user }, error: authError } = await userClient.auth.getUser()
    if (authError || !user) return json({ error: 'Unauthorized' }, 401)

    const { talent_id, decision, reason, note } = await req.json()

    if (typeof talent_id !== 'string' || !UUID_RE.test(talent_id)) {
      return json({ error: 'A valid talent_id is required' }, 400)
    }
    if (decision !== 'approve' && decision !== 'reject') {
      return json({ error: 'decision must be "approve" or "reject"' }, 400)
    }
    if (decision === 'reject') {
      if (typeof reason !== 'string' || !REASONS.includes(reason)) {
        return json({ error: 'A valid rejection reason is required' }, 400)
      }
      if ((reason === 'other' || reason === 'incomplete_profile') &&
          (typeof note !== 'string' || note.trim().length === 0)) {
        return json({ error: `A note is required for "${reason}"` }, 400)
      }
    }
    if (note != null && typeof note !== 'string') {
      return json({ error: 'note must be a string' }, 400)
    }
    if (typeof note === 'string' && note.length > 1000) {
      return json({ error: 'note is too long (1000 characters maximum)' }, 400)
    }

    const admin = createClient(url, serviceKey)

    // record_talent_edit_review independently re-checks everything that
    // matters: that the caller is a named, unrevoked reviewer; that a pending
    // edit exists and has not already been decided; that the profile is
    // approved and therefore in the edit path at all; and that the edit's
    // fields are all review-tier, read from the live guard trigger rather than
    // from a list duplicated here. It is revoked from anon and authenticated,
    // so it is reachable only through this service-role client.
    const { data, error: rpcError } = await admin.rpc('record_talent_edit_review', {
      p_talent_id: talent_id,
      p_approver:  user.id,
      p_decision:  decision,
      p_reason:    decision === 'reject' ? reason : null,
      p_note:      typeof note === 'string' && note.trim() ? note.trim() : null,
    })

    if (rpcError) {
      // Every message below is written for the reviewer to read, so they are
      // surfaced as-is rather than replaced with a generic string. 42704 has
      // two meanings here — no such talent, or no pending edit for them — and
      // the reviewer needs to know which.
      console.error('record_talent_edit_review failed:', rpcError.code, rpcError.message)
      switch (rpcError.code) {
        case '42501': return json({ error: rpcError.message }, 403)
        case '22023': return json({ error: rpcError.message }, 400)
        case '23505': return json({ error: rpcError.message }, 409)
        case '23514': return json({ error: rpcError.message }, 409)
        case '42704': return json({ error: rpcError.message }, 404)
        // The review-tier column list could not be read, which means the
        // guard trigger on profiles_talent is missing or renamed. Not the
        // reviewer's fault and not retryable — say so plainly.
        case '55000': return json({ error: rpcError.message }, 500)
        default:      return json({ error: 'Could not record the decision. Please try again.' }, 500)
      }
    }

    const row = Array.isArray(data) ? data[0] : data
    if (!row || typeof row.approvals_required !== 'number') {
      console.error('record_talent_edit_review returned no row')
      return json({ error: 'Could not record the decision. Please try again.' }, 500)
    }

        const applied = row.applied === true

    // A staged feature photo that took its slot displaced the photo that was
    // there, and that row is now deleted — so nothing can reach its Cloudinary
    // asset any more. record_talent_edit_review reports those ids because
    // Postgres cannot call Cloudinary; this is the only place that can act on
    // them.
    //
    // The decision is already recorded and the profile already updated. A
    // failed cleanup must not undo any of that, but it must not be silent
    // either — the response says how many were destroyed, and each failure is
    // logged with its public_id so it can be removed by hand.
    const superseded: string[] = Array.isArray(row.superseded_public_ids)
      ? row.superseded_public_ids
      : []
    let destroyed = 0
    for (const publicId of superseded) {
      if (await destroyCloudinaryAsset(publicId)) destroyed++
    }
    if (destroyed !== superseded.length) {
      console.error('review-talent-edit: some superseded assets were not destroyed',
        { expected: superseded.length, destroyed })
    }

    return json({
      success:            true,
      decision,
      approvals_now:      Number(row.approvals_now ?? 0),
      approvals_required: Number(row.approvals_required ?? 2),
      // true only on the signature that took it over the line. On that call
      // the edit has already been applied to the live profile and deleted, so
      // the panel should refresh rather than keep showing it.
      applied,
      superseded_assets:  superseded.length,
      superseded_cleaned: destroyed,
    })

  } catch (err) {
    console.error('review-talent-edit error:', err)
    return json({ error: 'Internal server error' }, 500)
  }
})
