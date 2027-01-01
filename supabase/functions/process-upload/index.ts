// ═══════════════════════════════════════════════════════════════════════════
// process-upload  —  En4tainment
// Persists upload metadata after a direct-to-Cloudinary upload.
//
// SCOPE: PUBLIC assets only (Cloudinary). Sensitive assets (kyc_front,
// kyc_back, venue_document) are handled entirely by upload-document, which
// receives the bytes, inspects them, writes to private R2, and writes the DB
// row itself in one call. Those branches lived here previously and have been
// removed — having two functions capable of writing talent_identity /
// documents was the exact drift pattern that caused repeated bugs earlier in
// this project. upload-document is now the only writer for those tables.
//
// SIZE ENFORCEMENT: cloudinary-sign never sees file bytes (the browser
// uploads directly to Cloudinary), so this is the earliest point any
// Supabase-side code can act on the actual size Cloudinary reported. If
// bytes exceeds MAX_BYTES, the asset is destroyed on Cloudinary via the
// Admin API before the DB row is written — the file must not survive on
// Cloudinary AND be un-recorded in Supabase, or it becomes an orphaned,
// billable, unreferenced, undeletable-by-normal-means asset.
//
// NOTE: bytes is client-reported (Cloudinary's own upload response, relayed
// by the browser). This is a product-level backstop against accidental
// oversized uploads, not a hard security boundary — a deliberately malicious
// client could misreport bytes. It does not carry the same guarantee as
// upload-document's server-side magic-byte/size check on actual bytes.
//
// The caller's identity always comes from the verified JWT, never the body.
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

const CLOUDINARY_TYPES = [
  'talent_avatar', 'talent_cover', 'talent_portfolio',
  'client_avatar', 'venue_avatar',
]

// Single source of truth for the size cap on this path. Matches
// upload-document's MAX_BYTES by product decision (one number, all
// categories) — the two constants are independent because the two functions
// have no shared module, so if either changes, check the other.
const MAX_BYTES = 5 * 1024 * 1024 // 5 MiB

// ── Staging slot for a feature photo awaiting review ───────────────────────
// A replacement feature photo is stored at 100 + slot, so the live photo keeps
// its slot and stays public until the replacement is approved.
// uq_talent_media_slot is UNIQUE (talent_id, sort_order), so the two cannot
// share a slot — and deleting the live one first is exactly what used to leave
// the public profile with a blank.
//
// DUPLICATED IN record_talent_edit_review (Audience-Interface migration
// 20261212053000), which subtracts the offset on approval. The two have no
// shared module. If it changes there, change it here in the same PR.
const STAGING_OFFSET    = 100
const FEATURE_SLOT_COUNT = 3

// ── Caller namespace ───────────────────────────────────────────────────────
// cloudinary-sign generates public_id as `<prefix>_<uuid>` where prefix is an
// HMAC of the caller's auth uid, and Cloudinary returns it folder-qualified as
// `<folder>/<prefix>_<uuid>`. Recomputing the prefix from the verified JWT
// proves the public_id being recorded is the one issued to this caller.
//
// Without this check any public_id is accepted, and because cloudinary-delete
// treats the stored row as proof of ownership, a caller could write another
// user's public_id into their own row and then delete that user's asset.
//
// DUPLICATED VERBATIM FROM cloudinary-sign. The two functions share no module.
// If PREFIX_LEN, the separator, the hash, or the secret name changes there,
// change it here in the same PR or every upload will fail verification.
const PREFIX_LEN = 16

async function callerPrefix(userId: string, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(userId))
  return Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
    .slice(0, PREFIX_LEN)
}

// talent_media.resource_type enum: image | video | raw | audio.
// chk_media_resource_type permits only image | video | raw — cloudinary-sign
// no longer returns 'auto' for anything, so in practice this always resolves
// to 'image' now. Kept general rather than hardcoded in case that changes.
function toResourceType(mime?: string, hint?: string): string {
  if (hint && ['image', 'video', 'raw'].includes(hint)) return hint
  if (mime?.startsWith('image/')) return 'image'
  if (mime?.startsWith('video/')) return 'video'
  return 'raw'
}

// Deletes an asset that already landed on Cloudinary but must not be kept.
// Mirrors cloudinary-delete's proven pattern exactly:
//   - Admin API DELETE /resources/image/upload, not POST /image/destroy —
//     destroy returns {"result":"not found"} for assets that demonstrably
//     exist when the account is in dynamic folder mode.
//   - resource_type is hardcoded to 'image', matching cloudinary-sign, which
//     never issues anything else today.
//   - The per-asset outcome in the response body is checked explicitly.
//     res.ok alone is not enough — Cloudinary can return 200 with a false
//     'not_found' for an asset that is still live, and treating that as
//     success would silently leave the oversized asset in place.
async function destroyCloudinaryAsset(publicId: string): Promise<boolean> {
  const cloudName = Deno.env.get('CLOUDINARY_CLOUD_NAME')
  const apiKey    = Deno.env.get('CLOUDINARY_API_KEY')
  const apiSecret = Deno.env.get('CLOUDINARY_API_SECRET')

  if (!cloudName || !apiKey || !apiSecret) {
    console.error('process-upload: missing Cloudinary env vars, cannot clean up', publicId)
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
      console.error('process-upload: Cloudinary cleanup DELETE HTTP error', res.status, publicId)
      return false
    }

    const data = await res.json()
    const outcome = data?.deleted?.[publicId] ?? 'unknown'

    if (outcome !== 'deleted') {
      console.error('process-upload: Cloudinary cleanup did not confirm deletion', outcome, publicId)
      return false
    }
    return true
  } catch (err) {
    console.error('process-upload: Cloudinary cleanup DELETE threw', String(err), publicId)
    return false
  }
}

// Refused by the database too (Audience-Interface migration 20270101040000).
// Checked here first so the performer is told why.
const UNDER_REVIEW =
  'Your profile is being reviewed, so photos cannot be changed until the review is finished.'

Deno.serve(async (req: Request) => {
  const corsHeaders = cors(req)
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })

  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })

  try {
    // ── Authenticate ──────────────────────────────────────────────────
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

    const body = await req.json()
    const {
      asset_type,
      public_id,
      secure_url,
      content_type,
      resource_type,
      media_type,   // talent_portfolio only
      bytes,
      format,
      title,
      sort_order,   // talent_portfolio only
    } = body

    if (!asset_type)  return json({ error: 'asset_type is required' }, 400)
    if (!public_id)   return json({ error: 'public_id is required' }, 400)
    if (!secure_url)  return json({ error: 'secure_url is required' }, 400)

    if (!CLOUDINARY_TYPES.includes(asset_type)) {
      return json({
        error: `Unknown or unsupported asset_type: ${asset_type}. ` +
               `KYC and venue documents go through upload-document.`,
      }, 400)
    }

    // ── Ownership of the public_id ────────────────────────────────────
    // Runs BEFORE size enforcement on purpose. A failure here means the
    // public_id is not ours to touch, so it must not be passed to the
    // Cloudinary destroy call that oversized uploads trigger — doing so
    // would turn this check into the deletion primitive it exists to stop.
    const nsSecret = Deno.env.get('UPLOAD_NAMESPACE_SECRET')
    if (!nsSecret) {
      console.error('process-upload: UPLOAD_NAMESPACE_SECRET is not set')
      return json({ error: 'Server misconfiguration' }, 500)
    }

    // Cloudinary returns public_id folder-qualified (`<folder>/<prefix>_<uuid>`),
    // so the namespace is on the last path segment, not the start of the string.
    const expectedPrefix = await callerPrefix(user.id, nsSecret)
    const lastSegment    = String(public_id).split('/').pop() ?? ''

    if (!lastSegment.startsWith(`${expectedPrefix}_`)) {
      console.error('process-upload: public_id namespace mismatch', { asset_type })
      return json({ error: 'public_id was not issued to this caller' }, 403)
    }

    // ── secure_url sanity ─────────────────────────────────────────────
    // secure_url is client-supplied and gets rendered on public profile
    // pages. Unvalidated it can point anywhere, including an attacker
    // endpoint that logs the IP of every viewer — a PDPA problem, not just
    // a correctness one. Require a Cloudinary https URL that actually
    // refers to the public_id being recorded.
    let parsedUrl: URL
    try {
      parsedUrl = new URL(String(secure_url))
    } catch {
      return json({ error: 'secure_url is not a valid URL' }, 400)
    }

    if (
      parsedUrl.protocol !== 'https:' ||
      parsedUrl.hostname !== 'res.cloudinary.com' ||
      !parsedUrl.pathname.includes(String(public_id))
    ) {
      console.error('process-upload: secure_url did not match public_id', { asset_type })
      return json({ error: 'secure_url does not match the expected Cloudinary asset' }, 400)
    }

    // ── Size enforcement ──────────────────────────────────────────────
    // The file already landed on Cloudinary by the time this runs (direct
    // browser upload). A client-side check in uploadToCloudinary.ts stops
    // this in the common case, but that check is bypassable — this is the
    // real, server-side backstop. If oversized, destroy the Cloudinary
    // asset and reject before any DB row is written, so nothing durable
    // (billable Cloudinary asset, or an orphaned/undersized-checked DB row)
    // survives a rejected upload.
    const resolvedResourceType = toResourceType(content_type, resource_type)

    if (typeof bytes === 'number' && bytes > MAX_BYTES) {
      const cleaned = await destroyCloudinaryAsset(public_id)
      console.error(
        'process-upload: rejected oversized upload',
        { asset_type, public_id, bytes, max_bytes: MAX_BYTES, cloudinary_cleanup: cleaned },
      )
      return json({
        error: `File exceeds the ${Math.round(MAX_BYTES / 1048576)}MB limit`,
        max_bytes: MAX_BYTES,
        received_bytes: bytes,
      }, 413)
    }

    // Resolve auth uid → profile row. Never trust a client-sent profile id.
    async function resolveProfile(table: string) {
      const { data } = await admin
        .from(table).select('id').eq('user_id', user.id).maybeSingle()
      return data?.id ?? null
    }

    // ── Talent avatar / cover ─────────────────────────────────────────
    // D-033 point 4. All four of these columns are review-tier in D-060, but
    // this function writes them under the SERVICE ROLE, and
    // zx_guard_talent_review_tier returns early when auth.uid() is null —
    // checked against the deployed trigger source, 2026-12-12. So the guard
    // does not and cannot cover this path. Without the branch below, an
    // approved talent's photo change goes live with no review at all.
    if (asset_type === 'talent_avatar' || asset_type === 'talent_cover') {
      const { data: talent } = await admin
        .from('profiles_talent')
        .select('id, approval_status, profile_photo_public_id, cover_photo_public_id')
        .eq('user_id', user.id)
        .maybeSingle()

      if (!talent?.id) return json({ error: 'No talent profile for this user' }, 400)

      // A reviewer may already have signed for the photo that is there.
      if (talent.approval_status === 'pending_approval') {
        const cleaned = await destroyCloudinaryAsset(public_id)
        console.error('process-upload: photo change refused, profile under review',
          { asset_type, cloudinary_cleanup: cleaned })
        return json({ error: UNDER_REVIEW }, 409)
      }

      const patch = asset_type === 'talent_avatar'
        ? { profile_photo_url: secure_url, profile_photo_public_id: public_id }
        : { cover_photo_url:   secure_url, cover_photo_public_id:   public_id }

      // Not yet approved: nothing of this profile is public, and the initial
      // 2-of-3 review looks at the whole profile including its photos. Write
      // straight through, exactly as before this change.
      if (talent.approval_status !== 'approved') {
        const { error } = await admin
          .from('profiles_talent')
          .update({ ...patch, updated_at: new Date().toISOString() })
          .eq('id', talent.id)

        if (error) {
          const cleaned = await destroyCloudinaryAsset(public_id)
          console.error('profiles_talent update failed:', error.code, { cloudinary_cleanup: cleaned })
          // 42501: the profile was submitted between the read above and this write.
          return error.code === '42501'
            ? json({ error: UNDER_REVIEW }, 409)
            : json({ error: 'Failed to save metadata' }, 500)
        }

        // The replaced photo has no reference left, so an erasure could never
        // find it. Only destroy one issued to this caller. If that fails, queue
        // it for retry-object-deletions. Neither outcome fails the upload.
        const replaced = asset_type === 'talent_avatar'
          ? talent.profile_photo_public_id
          : talent.cover_photo_public_id

        if (
          replaced && replaced !== public_id &&
          (replaced.split('/').pop() ?? '').startsWith(`${expectedPrefix}_`) &&
          !(await destroyCloudinaryAsset(replaced))
        ) {
          const { error: queueError } = await admin.from('pending_object_deletions').insert({
            store: 'cloudinary',
            object_key: replaced,
            resource_type: 'image',
            subject_kind: 'talent',
            subject_id: talent.id,
            reason: 'Replaced profile photo',
          })
          // 23505: already queued.
          if (queueError && queueError.code !== '23505') {
            console.error('process-upload: could not queue replaced photo', queueError.code)
          }
        }
        return json({ success: true, asset_type, storage: 'cloudinary', pending_review: false })
      }

      // Approved: the change goes to review and the live photo stays put.
      // One slot per talent, and a submitted edit is frozen (2026-12-10), so
      // a photo change cannot be folded into an edit that already exists —
      // doing that would modify it. Refuse, and destroy the asset that has
      // already landed on Cloudinary, or it becomes a billable orphan nobody
      // can reach: cloudinary-delete proves ownership from a stored row, and
      // a refused upload has none.
      const { data: slot } = await admin
        .from('talent_profile_edits')
        .select('status')
        .eq('talent_id', talent.id)
        .maybeSingle()

      if (slot) {
        const cleaned = await destroyCloudinaryAsset(public_id)
        console.error('process-upload: photo change refused, slot taken',
          { slot_status: slot.status, cloudinary_cleanup: cleaned })
        return json({
          error: slot.status === 'rejected'
            ? 'You have a rejected change waiting. Clear that first, then upload a new photo.'
            : 'You already have a change awaiting review. It has to be reviewed before you can change this photo.',
          slot_status: slot.status,
        }, 409)
      }

      const { error: editError } = await admin
        .from('talent_profile_edits')
        .insert({ talent_id: talent.id, proposed: patch })

      if (editError) {
        const cleaned = await destroyCloudinaryAsset(public_id)
        // 23505 on a table keyed by talent_id means another request created
        // the slot between the read above and this insert.
        const raced = editError.code === '23505'
        console.error('talent_profile_edits insert failed:', editError.code,
          { raced, cloudinary_cleanup: cleaned })
        return raced
          ? json({ error: 'You already have a change awaiting review.' }, 409)
          : json({ error: 'Failed to submit the change for review' }, 500)
      }

      return json({ success: true, asset_type, storage: 'cloudinary', pending_review: true })
    }

        // ── Talent portfolio (feature photos + gallery) ───────────────────
    // a_set_talent_media_approval makes the row born pending when the profile
    // is approved (Task 5). A pending image needs an edit for a reviewer to
    // act on, or it sits invisible with nothing to approve — so the slot is
    // created here when there is none, and joined when a pending one exists.
    // Joining does not modify the edit, so the frozen-edit rule holds.
    //
    // On an approved profile a feature photo also goes to a staging slot, so
    // the photo it replaces stays public until two reviewers say otherwise.
    if (asset_type === 'talent_portfolio') {
      const { data: talent } = await admin
        .from('profiles_talent')
        .select('id, approval_status')
        .eq('user_id', user.id)
        .maybeSingle()

      if (!talent?.id) return json({ error: 'No talent profile for this user' }, 400)

      const resolvedMediaType = media_type ?? 'gallery'
      const requestedSlot = Number.isInteger(sort_order) ? Number(sort_order) : 0

      // Applying the offset is the server's job. A client that could send 100
      // itself would be able to park a photo outside the slots the editor
      // shows, and the apply would later move it into a slot nobody reviewed
      // it for.
      if (requestedSlot < 0 || requestedSlot >= STAGING_OFFSET) {
        return json({ error: 'sort_order is out of range' }, 400)
      }
      if (resolvedMediaType === 'profile_photo' && requestedSlot >= FEATURE_SLOT_COUNT) {
        return json({ error: `Feature photos use slots 0 to ${FEATURE_SLOT_COUNT - 1}` }, 400)
      }

      if (talent.approval_status === 'pending_approval') {
        const cleaned = await destroyCloudinaryAsset(public_id)
        console.error('process-upload: gallery photo refused, profile under review',
          { cloudinary_cleanup: cleaned })
        return json({ error: UNDER_REVIEW }, 409)
      }

      const approved = talent.approval_status === 'approved'
      const staged   = approved && resolvedMediaType === 'profile_photo'
      const slot     = staged ? STAGING_OFFSET + requestedSlot : requestedSlot

      let slotCreated = false

      if (approved) {
        const { data: edit } = await admin
          .from('talent_profile_edits')
          .select('status')
          .eq('talent_id', talent.id)
          .maybeSingle()

        // A rejected edit occupies the slot and can never be approved
        // (record_talent_edit_review refuses a status other than pending), so
        // an image joined to it would be stranded. The talent clears it first.
        if (edit?.status === 'rejected') {
          const cleaned = await destroyCloudinaryAsset(public_id)
          console.error('process-upload: portfolio upload refused, rejected edit in slot',
            { cloudinary_cleanup: cleaned })
          return json({
            error: 'You have a rejected change waiting. Clear that first, then add photos.',
            slot_status: 'rejected',
          }, 409)
        }

        // One pending version per position. A second replacement before the
        // first is reviewed would hit uq_talent_media_slot anyway — this says
        // why, instead of surfacing a constraint name.
        if (staged) {
          const { data: existingStaged } = await admin
            .from('talent_media')
            .select('id')
            .eq('talent_id', talent.id)
            .eq('sort_order', slot)
            .maybeSingle()

          if (existingStaged) {
            const cleaned = await destroyCloudinaryAsset(public_id)
            console.error('process-upload: a replacement for this slot already awaits review',
              { slot: requestedSlot, cloudinary_cleanup: cleaned })
            return json({
              error: 'A new photo for this position is already awaiting review.',
            }, 409)
          }
        }

        // The slot is created BEFORE the image row, deliberately. The other
        // order risks an invisible image with nothing to approve, which is the
        // orphan state Task 7a exists to remove. This order risks an empty
        // pending edit, which the talent can see and withdraw — and which is
        // undone below anyway.
        if (!edit) {
          const { error: editError } = await admin
            .from('talent_profile_edits')
            .insert({ talent_id: talent.id, proposed: {} })

          // 23505 means another upload created the slot first. That is the
          // join case, not a failure.
          if (editError && editError.code !== '23505') {
            const cleaned = await destroyCloudinaryAsset(public_id)
            console.error('talent_profile_edits insert failed:', editError.code,
              { cloudinary_cleanup: cleaned })
            return json({ error: 'Failed to submit the change for review' }, 500)
          }
          slotCreated = !editError
        }
      }

      const { error } = await admin
        .from('talent_media')
        .insert({
          talent_id:             talent.id,
          cloudinary_public_id:  public_id,
          cloudinary_secure_url: secure_url,
          resource_type:         resolvedResourceType,
          media_type:            resolvedMediaType,
          format:                format ?? null,
          folder:                'en410/portfolio',
          bytes:                 bytes ?? null,
          title:                 title ?? null,
          sort_order:            slot,
        })

      if (error) {
        // Undo a slot this request created, but only if nothing still needs
        // it: a concurrent upload may have joined it in the meantime, and
        // deleting it would strand that image.
        if (slotCreated) {
          const { count } = await admin
            .from('talent_media')
            .select('id', { count: 'exact', head: true })
            .eq('talent_id', talent.id)
            .is('approved_at', null)

          if ((count ?? 0) === 0) {
            const { error: undoError } = await admin
              .from('talent_profile_edits').delete().eq('talent_id', talent.id)
            if (undoError) {
              console.error('process-upload: could not undo the edit slot', undoError.code)
            }
          }
        }
        const cleaned = await destroyCloudinaryAsset(public_id)
        console.error('talent_media insert failed:', error.code, { cloudinary_cleanup: cleaned })
        return json({ error: 'Failed to save metadata' }, 500)
      }

      return json({
        success: true,
        asset_type,
        storage: 'cloudinary',
        pending_review: approved,
        // The slot the talent asked for, not the staging row's sort_order.
        // The offset is an implementation detail of the review path.
        slot: requestedSlot,
        staged,
      })
    }
    
    // Client / venue avatar
    if (asset_type === 'client_avatar' || asset_type === 'venue_avatar') {
      const table = asset_type === 'client_avatar' ? 'profiles_clients' : 'profiles_venues'

      const profileId = await resolveProfile(table)
      if (!profileId) return json({ error: `No ${table} profile for this user` }, 400)

      const { error } = await admin
        .from(table)
        .update({ avatar_url: secure_url, avatar_public_id: public_id })
        .eq('id', profileId)

      if (error) {
        console.error(`${table} update failed:`, error.code)
        return json({ error: 'Failed to save metadata' }, 500)
      }
      return json({ success: true, asset_type, storage: 'cloudinary' })
    }

    return json({ error: 'Unhandled asset_type' }, 400)

  } catch (err) {
    console.error('process-upload error:', String(err))
    return json({ error: 'Internal server error' }, 500)
  }
})
