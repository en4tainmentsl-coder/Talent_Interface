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
//
// CLOSING THE SIGN-IN
//   Last step, and a SOFT delete: deleteUser(id, true). Supabase keeps the row,
//   so nothing cascades, but hashes the email, empties the Google identity and
//   ends every session. The person can then sign up again as someone new.
//   NEVER drop the `true`: without it this is the hard delete described above.
//   anonymise_talent decides whether the account may be closed (talent only,
//   not an admin, reviewer, client or venue). If closing fails, `complete` is
//   false in the response and it is safe to run the whole erasure again.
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

// DUPLICATED FROM process-upload, withdraw-talent-edit and review-talent-edit.
// Used only for photos on a pending edit: cloudinary-delete needs a reference
// on the live row, and these never had one. A 200 can carry 'not_found', so the
// per-asset outcome is checked.
async function destroyCloudinaryAsset(publicId: string): Promise<boolean> {
  const cloudName = Deno.env.get('CLOUDINARY_CLOUD_NAME')
  const apiKey    = Deno.env.get('CLOUDINARY_API_KEY')
  const apiSecret = Deno.env.get('CLOUDINARY_API_SECRET')
  if (!cloudName || !apiKey || !apiSecret) return false

  const url = new URL(`https://api.cloudinary.com/v1_1/${cloudName}/resources/image/upload`)
  url.searchParams.append('public_ids[]', publicId)
  try {
    const res = await fetch(url.toString(), {
      method: 'DELETE',
      headers: { Authorization: `Basic ${btoa(`${apiKey}:${apiSecret}`)}` },
    })
    if (!res.ok) return false
    const data = await res.json()
    return data?.deleted?.[publicId] === 'deleted'
  } catch (err) {
    console.error('erase-talent: Cloudinary delete threw', String(err))
    return false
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
      .select('cloudinary_public_id, resource_type')
      .eq('talent_id', talent_id)

    const { data: identity, error: identityError } = await admin
      .from('talent_identity')
      .select('nic_front_public_id, nic_back_public_id, kyc_legal_hold, nic_storage_bucket')
      .eq('talent_id', talent_id)
      .maybeSingle()

    // A failed read looks exactly like "no legal hold". Stop before anything is
    // destroyed rather than assume there is none.
    if (identityError) {
      console.error('talent_identity read failed:', identityError.code)
      return json({ error: 'Could not read the identity record. Nothing was erased.' }, 500)
    }

    const { data: edit } = await admin
      .from('talent_profile_edits')
      .select('proposed')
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

    // Photos on an edit still awaiting review. Keys confirmed gone are removed
    // from the edit, so anonymise_talent queues only the ones that survived.
    if (edit?.proposed) {
      const remaining = { ...(edit.proposed as Record<string, unknown>) }
      let changed = false
      for (const column of ['profile_photo_public_id', 'cover_photo_public_id']) {
        const key = remaining[column]
        if (typeof key !== 'string' || key === '') continue
        const ok = await destroyCloudinaryAsset(key)
        if (ok) {
          delete remaining[column]
          changed = true
        } else {
          console.error('pending-edit photo delete failed:', key)
        }
        outcomes.push({
          store: 'cloudinary',
          key,
          ok,
          detail: ok ? undefined : 'not confirmed deleted at Cloudinary',
        })
      }
      if (changed) {
        const { error: editError } = await admin
          .from('talent_profile_edits')
          .update({ proposed: remaining })
          .eq('talent_id', talent_id)
        // Harmless: the key is queued, and the retry finds the file absent.
        if (editError) console.error('could not clear pending-edit photos:', editError.code)
      }
    }

    // R2 next. r2-delete deliberately does NOT touch the database, so the
    // columns are cleared here and only for objects verified absent — a key
    // left set is what makes anonymise_talent queue it for retry.
    //
    // The clears are collected and written as ONE update after the loop,
    // together with kyc_deletion_requested_at, rather than one column at a
    // time inside it. A lone null fails talent_identity's
    // complete_when_submitted CHECK for any talent above kyc_status 'pending':
    // the status is not 'pending', the deletion flag is not set until
    // anonymise_talent runs, and one field has just gone null, so none of the
    // CHECK's three arms holds. That silently defeated the retry design for
    // every verified talent — the keys stayed set, so anonymise_talent queued
    // deletions for objects already gone, and the only trace was a
    // console.error. Setting the flag in the same statement satisfies the
    // CHECK's second arm. Do not split this back out into the loop.
    if (!kycHold && identity) {
      const nicTargets: Array<{ column: string; key: string }> = []
      if (identity.nic_front_public_id) {
        nicTargets.push({ column: 'nic_front_public_id', key: identity.nic_front_public_id })
      }
      if (identity.nic_back_public_id) {
        nicTargets.push({ column: 'nic_back_public_id', key: identity.nic_back_public_id })
      }

      const clearedColumns: string[] = []

      for (const t of nicTargets) {
        const r = await call('r2-delete', { object_key: t.key })
        const ok = r.ok && r.payload?.verified_absent === true
        if (ok) {
          clearedColumns.push(t.column)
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

      if (clearedColumns.length > 0) {
        const now = new Date().toISOString()
        const patch: Record<string, string | null> = {
          kyc_deletion_requested_at: now,
          updated_at: now,
        }
        for (const column of clearedColumns) {
          patch[column] = null
        }
        const { error: clearError } = await admin
          .from('talent_identity')
          .update(patch)
          .eq('talent_id', talent_id)
        if (clearError) {
          console.error(
            'could not clear NIC references:',
            clearedColumns.join(', '),
            clearError.code,
            clearError.message,
          )
        }
      }
    }

    // Then whatever else is in this performer's NIC folder. Until 2027-01-01 a
    // replaced photo stayed there with nothing pointing to it.
    let nicFolderEmpty = kycHold
    if (!kycHold) {
      const r = await call('r2-delete', { kyc_folder_of: talent_id })
      nicFolderEmpty = r.ok && r.payload?.verified_empty === true
      const known = new Set(outcomes.map((o) => o.key))
      for (const key of r.payload?.deleted ?? []) {
        if (!known.has(key)) outcomes.push({ store: 'r2', key, ok: true })
      }
      for (const key of r.payload?.surviving ?? []) {
        if (!known.has(key)) {
          outcomes.push({ store: 'r2', key, ok: false, detail: 'still in the folder after delete' })
        }
      }
      if (!nicFolderEmpty) {
        console.error('NIC folder not confirmed empty for', talent_id, r.status, JSON.stringify(r.payload))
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

    // ── Record every object that survived ─────────────────────────────────
    // Until now a failed delete was counted, logged to the console and
    // returned in the response, then forgotten. Nothing durable recorded it.
    //
    // anonymise_talent queues an object whose database reference is STILL SET.
    // That catches a failed R2 delete, because the block above clears NIC
    // columns only for objects verified absent. It does NOT catch a failed
    // Cloudinary delete: cloudinary-delete clears the reference BEFORE
    // destroying, and both of its storage-failure exits return
    // db_reference_cleared: true. By the time anonymise_talent looks there is
    // no reference left to queue from, so the surviving file is recorded
    // nowhere at all. That is the gap this closes.
    //
    // The overlap with anonymise_talent's own insert is harmless: the partial
    // unique index pending_object_deletions_outstanding_unique rejects the
    // duplicate with 23505 and it is ignored. This cannot be an .upsert() —
    // PostgREST's on_conflict takes column names and cannot express the
    // index's WHERE deleted_at IS NULL predicate.
    if (failed.length > 0) {
      console.error('ERASURE INCOMPLETE for', talent_id, '-', failed.length, 'object(s) survive')

      const mediaTypeByKey = new Map<string, string>()
      for (const m of media ?? []) {
        if (m.cloudinary_public_id) {
          mediaTypeByKey.set(m.cloudinary_public_id, m.resource_type ?? 'image')
        }
      }

      for (const o of failed) {
        const queueRow: Record<string, unknown> = {
          store:        o.store,
          object_key:   o.key,
          subject_kind: 'talent',
          subject_id:   talent_id,
          reason:       `PDPA s.16 erasure - delete failed: ${o.detail ?? 'unknown'}`,
        }
        if (o.store === 'r2') {
          queueRow.bucket = identity?.nic_storage_bucket ?? null
        } else {
          queueRow.resource_type = mediaTypeByKey.get(o.key) ?? 'image'
        }

        const { error: queueError } = await admin
          .from('pending_object_deletions')
          .insert(queueRow)

        // 23505 is the unique index doing its job — anonymise_talent already
        // queued this one. Anything else has to be visible: a queue row that
        // fails to write is a surviving file with no record anywhere.
        if (queueError && queueError.code !== '23505') {
          console.error(
            'could not queue failed deletion:',
            o.store, o.key, queueError.code, queueError.message,
          )
        }
      }
    }

    // ── Close the sign-in ─────────────────────────────────────────────────
    // The second argument makes this a SOFT delete. See the header.
    let accountClosed = false
    if (row?.account_erasable === true && row.user_id !== user.id) {
      const { error: closeError } = await admin.auth.admin.deleteUser(row.user_id, true)
      accountClosed = !closeError
      if (closeError) {
        console.error('ERASURE INCOMPLETE for', talent_id, '- sign-in not closed:', closeError.message)
      }
    }

    return json({
      success: true,
      // False means run it again, or look at what is listed below.
      complete: failed.length === 0 && nicFolderEmpty &&
        (accountClosed || row?.account_erasable !== true),
      talent_id,
      anonymised: true,
      account_closed: accountClosed,
      account_shared: row?.account_erasable !== true,
      nic_folder_empty: !kycHold && nicFolderEmpty,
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
