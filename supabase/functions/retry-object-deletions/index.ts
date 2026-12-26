// ═══════════════════════════════════════════════════════════════════════════
// retry-object-deletions  —  En4tainment
// Retries every outstanding row in pending_object_deletions and records what
// happened. Admin-invoked, on demand.
//
// WHY THIS EXISTS
//   A row in pending_object_deletions means "this object survived an erasure".
//   Nothing read that table — no cron job, no function, no view anyone runs.
//   A failed deletion sat there indefinitely while the file stayed live. For a
//   NIC image that is precisely what PDPA s.16 is about.
//
//   Nothing wrote attempts, last_error or deleted_at either, so two of
//   monitoring.erasure_poll()'s numbers could never move: stuck (attempts >= 3)
//   and completed (deleted_at not null) were permanently zero whatever the real
//   state was. This function is what makes them mean something.
//
// WHY IT DOES NOT CALL cloudinary-delete
//   cloudinary-delete clears the database reference FIRST and refuses to
//   destroy anything unless that update matched a row — a deliberate guard
//   against one user deleting another's asset. By the time an object reaches
//   this queue its reference is already gone, so every call would 403.
//
//   The queue row IS the authorisation here: it was written under service_role
//   during a verified erasure, with no user involved. Forcing it through a
//   user-ownership guard would be a category error, so the destroy is done
//   directly. One side effect is worth knowing: this is the only path that can
//   remove a non-image asset at all, because cloudinary-delete hardcodes
//   /resources/image/upload and cannot delete a portfolio video.
//
// WHY IT DOES CALL r2-delete
//   r2-delete touches storage only and leaves the database to its caller, so
//   it works unchanged on a queued row. It already HEADs before and after the
//   delete, which is exactly the evidence this function needs to record.
//
// EVIDENCE, NOT ASSUMPTION
//   A row is closed only when the object is confirmed absent by a read AFTER
//   the delete. "Already absent" closes it too — the queue exists to end with
//   the file gone, and a verified 404 is that. Anything else increments
//   attempts, writes last_error, and leaves the row outstanding and visible.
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

const cloudName = Deno.env.get('CLOUDINARY_CLOUD_NAME')!
const apiKey    = Deno.env.get('CLOUDINARY_API_KEY')!
const apiSecret = Deno.env.get('CLOUDINARY_API_SECRET')!
const authBasic = btoa(`${apiKey}:${apiSecret}`)

const R2_BUCKET = Deno.env.get('R2_BUCKET') ?? ''

type QueueRow = {
  id: number
  store: string
  object_key: string
  bucket: string | null
  resource_type: string | null
  subject_kind: string
  subject_id: string
  attempts: number
}

type RowResult = {
  id: number
  store: string
  key: string
  status: 'deleted' | 'already_absent' | 'failed' | 'skipped'
  detail?: string
}

// Cloudinary has three resource types: image, video and raw. Audio is stored
// under 'video'. talent_media's enum has a fourth value, 'audio', which must be
// mapped rather than passed through or the Admin API 404s on a file that exists.
function cloudinaryResourceType(dbType: string | null): string {
  const t = (dbType ?? 'image').toLowerCase()
  if (t === 'audio') return 'video'
  if (t === 'video' || t === 'raw' || t === 'image') return t
  return 'image'
}

// Public ids routinely contain folder slashes. Encoding the whole string would
// turn those into %2F and address a different object, so each segment is
// encoded separately and the slashes are left as path separators.
function encodePublicId(publicId: string): string {
  return publicId.split('/').map(encodeURIComponent).join('/')
}

// true = present, false = verified absent, null = could not tell.
// null is never treated as absence: guessing here would close an erasure row
// for a file that is still live.
async function cloudinaryExists(type: string, publicId: string): Promise<boolean | null> {
  try {
    const url = `https://api.cloudinary.com/v1_1/${cloudName}/resources/${type}/upload/${encodePublicId(publicId)}`
    const res = await fetch(url, { headers: { Authorization: `Basic ${authBasic}` } })
    if (res.status === 200) return true
    if (res.status === 404) return false
    console.error('Cloudinary existence check returned', res.status, 'for', publicId)
    return null
  } catch (e) {
    console.error('Cloudinary existence check threw:', String(e))
    return null
  }
}

async function cloudinaryDestroy(type: string, publicId: string) {
  const url = new URL(`https://api.cloudinary.com/v1_1/${cloudName}/resources/${type}/upload`)
  url.searchParams.append('public_ids[]', publicId)
  const res  = await fetch(url.toString(), {
    method: 'DELETE',
    headers: { Authorization: `Basic ${authBasic}` },
  })
  const data = await res.json().catch(() => ({}))
  return {
    ok: res.ok,
    status: res.status,
    outcome: data?.deleted?.[publicId] ?? 'unknown',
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

    const { data: roleRow } = await admin
      .from('profiles_users').select('role').eq('id', user.id).maybeSingle()
    if ((roleRow?.role ?? '').toLowerCase() !== 'admin') {
      return json({ error: 'Forbidden' }, 403)
    }

    // Bounded by default. Each row costs two or three outbound requests, and an
    // unbounded run on a large queue would hit the function wall clock and leave
    // the tail silently unprocessed — which looks identical to success.
    const body = await req.json().catch(() => ({}))
    const limit = Math.min(Math.max(Number(body?.limit ?? 25), 1), 100)

    const { data: rows, error: readError } = await admin
      .from('pending_object_deletions')
      .select('id, store, object_key, bucket, resource_type, subject_kind, subject_id, attempts')
      .is('deleted_at', null)
      .order('requested_at', { ascending: true })
      .limit(limit)

    if (readError) {
      console.error('could not read the queue:', readError.code, readError.message)
      return json({ error: 'Could not read the deletion queue' }, 500)
    }

    const queue = (rows ?? []) as QueueRow[]
    const results: RowResult[] = []

    const close = async (row: QueueRow) => {
      const { error } = await admin
        .from('pending_object_deletions')
        .update({ deleted_at: new Date().toISOString(), last_error: null })
        .eq('id', row.id)
      if (error) console.error('could not close queue row', row.id, error.code, error.message)
    }

    const fail = async (row: QueueRow, detail: string) => {
      const { error } = await admin
        .from('pending_object_deletions')
        .update({ attempts: row.attempts + 1, last_error: detail })
        .eq('id', row.id)
      if (error) console.error('could not mark queue row', row.id, error.code, error.message)
    }

    // A skip is not a failure and must not inflate attempts, or a held row would
    // climb into 'stuck' and read as something going wrong.
    const skip = async (row: QueueRow, detail: string) => {
      const { error } = await admin
        .from('pending_object_deletions')
        .update({ last_error: detail })
        .eq('id', row.id)
      if (error) console.error('could not mark queue row', row.id, error.code, error.message)
    }

    for (const row of queue) {
      if (row.store === 'cloudinary') {
        const type   = cloudinaryResourceType(row.resource_type)
        const before = await cloudinaryExists(type, row.object_key)

        if (before === null) {
          await fail(row, 'Cloudinary existence check failed; not retried')
          results.push({ id: row.id, store: row.store, key: row.object_key, status: 'failed',
                         detail: 'existence check failed' })
          continue
        }

        if (before === false) {
          await close(row)
          results.push({ id: row.id, store: row.store, key: row.object_key, status: 'already_absent' })
          continue
        }

        const d     = await cloudinaryDestroy(type, row.object_key)
        const after = await cloudinaryExists(type, row.object_key)

        if (after === false) {
          await close(row)
          results.push({ id: row.id, store: row.store, key: row.object_key, status: 'deleted' })
        } else {
          const detail = `destroy outcome ${d.outcome} (status ${d.status}); object still present`
          await fail(row, detail)
          results.push({ id: row.id, store: row.store, key: row.object_key, status: 'failed', detail })
        }
        continue
      }

      if (row.store === 'r2') {
        // erase-talent suspends the KYC half entirely under a legal hold, so a
        // held talent produces no rows. A hold placed AFTER a failed delete is
        // the case this guards: without it, the retry would destroy the very
        // objects the hold exists to keep.
        if (row.subject_kind === 'talent') {
          const { data: identity } = await admin
            .from('talent_identity')
            .select('kyc_legal_hold')
            .eq('talent_id', row.subject_id)
            .maybeSingle()
          if (identity?.kyc_legal_hold === true) {
            await skip(row, 'kyc_legal_hold is set; not retried')
            results.push({ id: row.id, store: row.store, key: row.object_key, status: 'skipped',
                           detail: 'kyc_legal_hold' })
            continue
          }
        }

        // r2-delete addresses the bucket in its own R2_BUCKET env var and ignores
        // any bucket passed to it. They agree today. If they ever diverge, a
        // retry would check the wrong bucket and could report a deletion that
        // never happened, so the mismatch stops the row instead.
        if (row.bucket && R2_BUCKET && row.bucket !== R2_BUCKET) {
          const detail = `queued bucket '${row.bucket}' is not r2-delete's bucket '${R2_BUCKET}'`
          await fail(row, detail)
          results.push({ id: row.id, store: row.store, key: row.object_key, status: 'failed', detail })
          continue
        }

        let payload: Record<string, unknown> = {}
        let status  = 0
        try {
          const res = await fetch(`${url}/functions/v1/r2-delete`, {
            method: 'POST',
            headers: { 'Authorization': authHeader, 'Content-Type': 'application/json' },
            body: JSON.stringify({ object_key: row.object_key }),
          })
          status  = res.status
          payload = await res.json().catch(() => ({}))
        } catch (e) {
          payload = { error: String(e) }
        }

        if (payload?.verified_absent === true) {
          await close(row)
          results.push({ id: row.id, store: row.store, key: row.object_key, status: 'deleted' })
        } else {
          const detail = String(payload?.error ?? `r2-delete returned status ${status}`)
          await fail(row, detail)
          results.push({ id: row.id, store: row.store, key: row.object_key, status: 'failed', detail })
        }
        continue
      }

      const detail = `unknown store '${row.store}'`
      await fail(row, detail)
      results.push({ id: row.id, store: row.store, key: row.object_key, status: 'failed', detail })
    }

    const count = (s: RowResult['status']) => results.filter((r) => r.status === s).length

    return json({
      success: true,
      examined:       results.length,
      deleted:        count('deleted'),
      already_absent: count('already_absent'),
      failed:         count('failed'),
      skipped:        count('skipped'),
      limit,
      results,
    })

  } catch (err) {
    console.error('retry-object-deletions error:', String(err))
    return json({ error: 'Internal server error' }, 500)
  }
})
