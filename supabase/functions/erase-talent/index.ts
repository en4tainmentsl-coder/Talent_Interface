// ═══════════════════════════════════════════════════════════════════════════
// erase-talent  —  En4tainment
// Admin-invoked PDPA s.16 erasure. Orchestrates the whole act:
// destroy the objects, then anonymise the rows.
//
// WHY THE ORDER IS OBJECTS FIRST
//   cloudinary-delete clears the database reference itself and REFUSES to
//   destroy anything unless that update matched a row — a deliberate guard,
//   added after a hole that let any authenticated user delete another user's
//   asset. anonymise_talent nulls those same references. So calling
//   anonymise_talent first would leave every image permanently live on
//   Cloudinary: the worker would match zero rows and get a 403.
//
//   Objects are therefore destroyed while their references still exist, and
//   anonymise_talent runs last. By then every reference is already null, so
//   its own queueing inserts nothing — which means a row in
//   pending_object_deletions no longer means "intended to delete" but
//   "deletion failed or never ran". public.erasure_health is then an alarm
//   rather than a progress counter.
//
// WHY AN ADMIN JWT AND NOT THE SERVICE KEY
//   r2-delete and cloudinary-delete both resolve the caller with
//   auth.getUser() and require profiles_users.role = 'admin'. A service-role
//   key carries no user, so getUser() fails and both return 401. The caller's
//   Authorization header is therefore forwarded to them unchanged.
//
// WHAT IS NOT ERASED
//   bookings, contracts, payments, payout accounts and transactions, quotes,
//   quote requests and reviews. Both privacy policies promise those are kept
//   for the period Sri Lankan tax and accounting law requires, and the talent
//   policy says reviews are retained permanently. auth.users is never deleted
//   either: profiles_users cascades to payments, payout transactions, reviews
//   and quote requests, so removing it would destroy the very records above.
//   Sign-in is disabled separately through the auth admin API.
//
//   talent_identity.kyc_legal_hold suspends the KYC half entirely: the NIC
//   objects are left in R2, the columns are left set, and the response
//   reports kyc_retained so the refusal can be explained to the data subject
//   as PDPA s.16 requires.
// ═══════════════════════════════════════════════════════════════════════════

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.0'

const ALLOWED_ORIGINS = [
  'https://www.en4tainment.com',
  'https://en4tainment.com',
  'https://app.en4tainment.com',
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

type Outcome = {
  store: 'cloudinary' | 'r2'
  key: string
  ok: boolean
  detail?: string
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

    const admin = createClient(url, serviceKey)

    const { data: roleRow } = await admin
      .from('profiles_users').select('role').eq('id', user.id).maybeSingle()
    if ((roleRow?.role ?? '').toLowerCase() !== 'admin') {
      return json({ error: 'Forbidden' }, 403)
    }

    const { talent_id } = await req.json()
    if (!talent_id || typeof talent_id !== 'string') {
      return json({ error: 'talent_id is required' }, 400)
    }

    // ── Read every object reference BEFORE anything is destroyed ──────────
    const { data: talent, error: talentError } = await admin
      .from('profiles_talent')
      .select('id, stage_name, deletion_requested_at, profile_photo_public_id, cover_photo_public_id')
      .eq('id', talent_id)
      .maybeSingle()

    if (talentError) {
      console.error('profiles_talent read failed:', talentError.code)
      return json({ error: 'Could not read the profile' }, 500)
    }
    if (!talent) return json({ error: 'No talent profile with that id' }, 404)

    const { data: media } = await admin
      .from('talent_media')
      .select('cloudinary_public_id')
      .eq('talent_id', talent_id)

    const { data: identity } = await admin
      .from('talent_identity')
      .select('nic_front_public_id, nic_back_public_id, kyc_legal_hold')
      .eq('talent_id', talent_id)
      .maybeSingle()

    const kycHold = identity?.kyc_legal_hold === true

    // ── Destroy objects, forwarding the admin's JWT ───────────────────────
    // Both helpers verify the caller is an admin themselves, so this is not a
    // trust shortcut: it is the only credential they accept.
    const call = async (slug: string, body: unknown) => {
      try {
        const res = await fetch(`${url}/functions/v1/${slug}`, {
          method: 'POST',
          headers: {
            'Authorization': authHeader,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(body),
        })
        const payload = await res.json().catch(() => ({}))
        return { ok: res.ok, status: res.status, payload }
      } catch (e) {
        return { ok: false, status: 0, payload: { error: String(e) } }
      }
    }

    const outcomes: Outcome[] = []

    // Cloudinary first, while profiles_talent and talent_media still carry the
    // public_ids. cloudinary-delete clears each reference itself on success.
    const cloudinaryTargets: Array<{ asset_type: string; public_id: string }> = []
    if (talent.profile_photo_public_id) {
      cloudinaryTargets.push({ asset_type: 'talent_avatar', public_id: talent.profile_photo_public_id })
    }
    if (talent.cover_photo_public_id) {
      cloudinaryTargets.push({ asset_type: 'talent_cover', public_id: talent.cover_photo_public_id })
    }
    for (const m of media ?? []) {
      if (m.cloudinary_public_id) {
        cloudinaryTargets.push({ asset_type: 'talent_portfolio', public_id: m.cloudinary_public_id })
      }
    }

    for (const t of cloudinaryTargets) {
      const r = await call('cloudinary-delete', t)
      // cloudinary-delete treats 'not_found' as failure on purpose: reporting it
      // as success would mark an erasure complete while the file is still live.
      const ok = r.ok && r.payload?.success === true
      if (!ok) console.error('cloudinary-delete failed:', t.public_id, r.status, JSON.stringify(r.payload))
      outcomes.push({
        store: 'cloudinary',
        key: t.public_id,
        ok,
        detail: ok ? undefined : (r.payload?.error ?? `status ${r.status}`),
      })
    }

    // R2 next. r2-delete deliberately does NOT touch the database, so each
    // column is cleared here and only after the object is verified absent —
    // a key left set is what makes anonymise_talent queue it for retry.
    if (!kycHold && identity) {
      const nicTargets: Array<{ column: string; key: string }> = []
      if (identity.nic_front_public_id) {
        nicTargets.push({ column: 'nic_front_public_id', key: identity.nic_front_public_id })
      }
      if (identity.nic_back_public_id) {
        nicTargets.push({ column: 'nic_back_public_id', key: identity.nic_back_public_id })
      }

      for (const t of nicTargets) {
        const r = await call('r2-delete', { object_key: t.key })
        const ok = r.ok && r.payload?.verified_absent === true
        if (ok) {
          const { error: clearError } = await admin
            .from('talent_identity')
            .update({ [t.column]: null, updated_at: new Date().toISOString() })
            .eq('talent_id', talent_id)
          if (clearError) {
            console.error('could not clear', t.column, clearError.code)
          }
        } else {
          console.error('r2-delete failed:', t.key, r.status, JSON.stringify(r.payload))
        }
        outcomes.push({
          store: 'r2',
          key: t.key,
          ok,
          detail: ok ? undefined : (r.payload?.error ?? `status ${r.status}`),
        })
      }
    }

    // ── Anonymise the rows ────────────────────────────────────────────────
    // Runs last and regardless of object outcomes. A failed object delete must
    // not block the database erasure: the reference stays set, anonymise_talent
    // queues it, and erasure_health surfaces it for retry. Refusing to
    // anonymise would leave the person's name and bio live as well.
    const { data: result, error: rpcError } = await admin
      .rpc('anonymise_talent', {
        p_talent_id:    talent_id,
        p_performed_by: user.id,
        p_reason:       'PDPA s.16 erasure, actioned by admin',
      })

    if (rpcError) {
      console.error('anonymise_talent failed:', rpcError.code, rpcError.message)
      return json({
        error: 'Objects were processed but the profile was not anonymised.',
        object_outcomes: outcomes,
      }, 500)
    }

    const row = Array.isArray(result) ? result[0] : result
    const failed = outcomes.filter((o) => !o.ok)

    if (failed.length > 0) {
      console.error('ERASURE INCOMPLETE for', talent_id, '-', failed.length, 'object(s) survive')
    }

    return json({
      success: true,
      talent_id,
      anonymised: true,
      kyc_retained: row?.kyc_retained ?? kycHold,
      had_deletion_request: talent.deletion_requested_at !== null,
      objects_attempted: outcomes.length,
      objects_failed: failed.length,
      objects_queued_for_retry: row?.objects_queued ?? 0,
      object_outcomes: outcomes,
    })

  } catch (err) {
    console.error('erase-talent error:', String(err))
    return json({ error: 'Internal server error' }, 500)
  }
})
