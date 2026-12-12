// ═══════════════════════════════════════════════════════════════════════════
// withdraw-talent-edit  —  En4tainment
// The talent takes back their own pending or rejected profile edit.
// D-033 point 4. Plan task 8b. Spec: Todoist 6j45G7mfCGp29m2X.
//
// WHY THIS IS A FUNCTION AND NOT A DELETE FROM THE BROWSER. The talent already
// holds DELETE on talent_profile_edits (talent_profile_edits_own_delete) and
// ALL on their own talent_media (talent_media_manage_own), so this is NOT a
// security boundary — they could do the deletes directly. What they cannot do
// from the browser is reach Cloudinary. Withdrawing has to take the assets
// with it:
//
//   - a staged or pending IMAGE has a row, so cloudinary-delete could reach it
//     while the row exists, but not after
//   - a pending AVATAR or COVER has no row at all. Its public_id lives only
//     inside talent_profile_edits.proposed, and cloudinary-delete proves
//     ownership from a stored row, so the moment the edit is deleted that
//     asset is unreachable and bills forever
//
// Deleting the edit row by hand therefore leaks. This function is the only
// path that does not. (Revoking the direct DELETE policy would force it; left
// alone for now because the editor only calls this, and the policy is what
// makes the withdraw legitimate in the first place.)
//
// WHY IT ALSO CLEARS PENDING IMAGES WITH NO EDIT ROW. A pending image with
// nothing pending to approve is the orphan state Task 7a removed. If one is
// ever reached anyway, withdrawing clears it rather than leaving the talent
// with an invisible photo and no way back.
//
// ORDER: database rows first, Cloudinary second. The other way round leaves
// rows pointing at destroyed assets, which the editor renders as broken
// images. This way a failed destroy leaves a billable orphan — logged with
// its public_id, and recoverable by hand.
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

// DUPLICATED FROM process-upload and review-talent-edit. The three share no
// module. All mirror cloudinary-delete: the Admin API DELETE endpoint rather
// than POST /destroy, which reports "not found" for assets that demonstrably
// exist when the account is in dynamic folder mode, and an explicit check of
// the per-asset outcome, because a 200 can carry a false 'not_found'.
async function destroyCloudinaryAsset(publicId: string): Promise<boolean> {
  const cloudName = Deno.env.get('CLOUDINARY_CLOUD_NAME')
  const apiKey    = Deno.env.get('CLOUDINARY_API_KEY')
  const apiSecret = Deno.env.get('CLOUDINARY_API_SECRET')

  if (!cloudName || !apiKey || !apiSecret) {
    console.error('withdraw-talent-edit: missing Cloudinary env vars, cannot clean up', publicId)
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
      console.error('withdraw-talent-edit: Cloudinary cleanup HTTP error', res.status, publicId)
      return false
    }
    const data = await res.json()
    const outcome = data?.deleted?.[publicId] ?? 'unknown'
    if (outcome !== 'deleted') {
      console.error('withdraw-talent-edit: Cloudinary cleanup unconfirmed', outcome, publicId)
      return false
    }
    return true
  } catch (err) {
    console.error('withdraw-talent-edit: Cloudinary cleanup threw', String(err), publicId)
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

    const admin = createClient(url, serviceKey)

    // The profile comes from the verified JWT. There is no talent_id in the
    // body and there must not be: a withdraw that names its own target is a
    // way to delete someone else's pending work.
    const { data: talent } = await admin
      .from('profiles_talent')
      .select('id')
      .eq('user_id', user.id)
      .maybeSingle()

    if (!talent?.id) return json({ error: 'No talent profile for this user' }, 400)

    const { data: edit } = await admin
      .from('talent_profile_edits')
      .select('proposed, status')
      .eq('talent_id', talent.id)
      .maybeSingle()

    // Images awaiting review: staged feature photos and anything else not yet
    // approved. Approved rows are live and are not touched.
    const { data: pendingMedia } = await admin
      .from('talent_media')
      .select('id, cloudinary_public_id')
      .eq('talent_id', talent.id)
      .is('approved_at', null)

    const images = pendingMedia ?? []

    if (!edit && images.length === 0) {
      return json({ error: 'There is nothing waiting to be withdrawn.' }, 404)
    }

    // Collect every public_id BEFORE deleting the rows that carry them.
    const toDestroy: string[] = images
      .map((m: any) => m.cloudinary_public_id)
      .filter((id: unknown): id is string => typeof id === 'string' && id.length > 0)

    const proposed = (edit?.proposed ?? {}) as Record<string, unknown>
    for (const key of ['profile_photo_public_id', 'cover_photo_public_id']) {
      const value = proposed[key]
      if (typeof value === 'string' && value.length > 0) toDestroy.push(value)
    }

    if (images.length > 0) {
      const { error: mediaError } = await admin
        .from('talent_media')
        .delete()
        .eq('talent_id', talent.id)
        .is('approved_at', null)

      if (mediaError) {
        console.error('withdraw-talent-edit: could not delete pending images', mediaError.code)
        return json({ error: 'Could not withdraw the change. Please try again.' }, 500)
      }
    }

    if (edit) {
      const { error: editError } = await admin
        .from('talent_profile_edits')
        .delete()
        .eq('talent_id', talent.id)

      if (editError) {
        // The images are already gone. Say so rather than reporting a clean
        // failure: the talent's next upload will recreate the slot, but they
        // need to know the photos went.
        console.error('withdraw-talent-edit: images deleted but the edit remains',
          editError.code, talent.id)
        return json({
          error: 'Your photos were removed but the change could not be withdrawn. Please try again.',
        }, 500)
      }
    }

    let cleaned = 0
    for (const publicId of toDestroy) {
      if (await destroyCloudinaryAsset(publicId)) cleaned++
    }
    if (cleaned !== toDestroy.length) {
      console.error('withdraw-talent-edit: some assets were not destroyed',
        { expected: toDestroy.length, cleaned })
    }

    return json({
      success: true,
      removed_edit:   Boolean(edit),
      removed_images: images.length,
      assets:         toDestroy.length,
      assets_cleaned: cleaned,
    })

  } catch (err) {
    console.error('withdraw-talent-edit error:', String(err))
    return json({ error: 'Internal server error' }, 500)
  }
})
