// ═══════════════════════════════════════════════════════════════════════════
// expire-profiles  —  En4tainment
// Once a day: warns performers whose profile was rejected or never submitted,
// and erases those that have been idle for 14 days. Nobody calls it by hand.
//
// WHO IS DUE IS DECIDED IN THE DATABASE
//   talent_expiry_plan() says who gets what today, and expire_talent() checks
//   again under a lock before erasing. This function only does what SQL cannot:
//   send email, delete files and close sign-ins. See migration
//   20270103050000_expire_unfinished_profiles.sql.
//
// WHY NOT erase-talent
//   erase-talent needs a signed-in admin, because r2-delete and
//   cloudinary-delete do. A scheduled job has nobody signed in. Both paths end
//   in the same anonymise_talent(), so the database half cannot drift apart.
//
// WHY THE ROWS GO FIRST HERE
//   anonymise_talent queues every file it still finds a reference to. That
//   queue is then worked through at once, and a file is ticked off only when a
//   read after the delete says it is gone. Whatever is left stays in
//   pending_object_deletions, where the existing alarm and
//   retry-object-deletions already look.
//
// verify_jwt = FALSE. The database calls with its own key instead, checked
// below. Deploy with --no-verify-jwt every time. If that is forgotten the
// gateway refuses the call, no heartbeat is written, and the Telegram alarm goes
// off within 26 hours.
// ═══════════════════════════════════════════════════════════════════════════

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.0'
import { AwsClient } from 'https://esm.sh/aws4fetch@1.0.20'

// More than this in one day is a fault, not a busy day. Nothing is erased, and
// the missing heartbeat raises the alarm. Raise it when sign-ups justify it.
const MAX_ERASURES = 10

type Planned = {
  talent_id: string
  user_id: string
  stage_name: string | null
  account_email: string | null
  was_rejected: boolean
  keeps_record: boolean
  last_activity: string
  deadline: string
  action: 'first_warning' | 'final_warning' | 'erase' | null
}

type Queued = {
  id: number
  store: string
  object_key: string
  bucket: string | null
  resource_type: string | null
  attempts: number
}

// ── Cloudinary. Same approach as retry-object-deletions. ───────────────────
const CLOUDINARY = `https://api.cloudinary.com/v1_1/${Deno.env.get('CLOUDINARY_CLOUD_NAME')}/resources`
const CLOUDINARY_AUTH = `Basic ${btoa(`${Deno.env.get('CLOUDINARY_API_KEY')}:${Deno.env.get('CLOUDINARY_API_SECRET')}`)}`

async function deleteFromCloudinary(key: string, dbType: string | null): Promise<string | null> {
  // Cloudinary keeps audio under 'video'.
  const t = (dbType ?? 'image').toLowerCase()
  const type = t === 'audio' ? 'video' : ['video', 'raw'].includes(t) ? t : 'image'

  const url = new URL(`${CLOUDINARY}/${type}/upload`)
  url.searchParams.append('public_ids[]', key)
  await fetch(url.toString(), { method: 'DELETE', headers: { Authorization: CLOUDINARY_AUTH } })

  const path = key.split('/').map(encodeURIComponent).join('/')
  const after = await fetch(`${CLOUDINARY}/${type}/upload/${path}`, { headers: { Authorization: CLOUDINARY_AUTH } })
  return after.status === 404 ? null : `Cloudinary answered ${after.status} after the delete`
}

// ── R2. Same address rules as r2-delete. ───────────────────────────────────
const R2_BUCKET = Deno.env.get('R2_BUCKET')!
const R2_JURISDICTION = Deno.env.get('R2_JURISDICTION') ?? ''
if (!['', 'eu'].includes(R2_JURISDICTION)) throw new Error("R2_JURISDICTION must be 'eu' or unset")
const R2 = `https://${Deno.env.get('R2_ACCOUNT_ID')}${R2_JURISDICTION && `.${R2_JURISDICTION}`}.r2.cloudflarestorage.com/${R2_BUCKET}`

const aws = new AwsClient({
  accessKeyId: Deno.env.get('R2_ACCESS_KEY_ID')!,
  secretAccessKey: Deno.env.get('R2_SECRET_ACCESS_KEY')!,
  service: 's3',
  region: 'auto',
})

async function deleteFromR2(key: string, bucket: string | null): Promise<string | null> {
  if (bucket && bucket !== R2_BUCKET) return `queued for bucket '${bucket}', not '${R2_BUCKET}'`
  await aws.fetch(`${R2}/${key}`, { method: 'DELETE' })
  const after = await aws.fetch(`${R2}/${key}`, { method: 'HEAD' })
  return after.status === 404 ? null : `R2 answered ${after.status} after the delete`
}

// Everything in the performer's NIC folder, whether or not a row points to it.
// null means the listing could not be trusted, never "empty".
async function nicFolder(talentId: string): Promise<string[] | null> {
  const prefix = `en410/kyc/${talentId}/`
  const url = new URL(R2)
  url.searchParams.set('list-type', '2')
  url.searchParams.set('prefix', prefix)
  const res = await aws.fetch(url.toString())
  const xml = await res.text()
  if (!res.ok || !xml.includes('<ListBucketResult') || /<IsTruncated>true</.test(xml)) return null
  const keys = [...xml.matchAll(/<Key>([^<]+)<\/Key>/g)].map((m) => m[1])
  return keys.every((k) => k.startsWith(prefix)) ? keys : null
}

Deno.serve(async (req: Request) => {
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405)

  const url        = Deno.env.get('SUPABASE_URL')!
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
  const admin      = createClient(url, serviceKey)

  const { data: allowed, error: keyError } = await admin
    .rpc('check_profile_expiry_key', { p_key: req.headers.get('x-expiry-key') ?? '' })
  if (keyError) {
    console.error('expire-profiles: key check failed:', keyError.code)
    return json({ error: 'Could not check the caller' }, 500)
  }
  if (allowed !== true) return json({ error: 'Forbidden' }, 403)

  const problems: string[] = []
  const problem = (what: string) => {
    problems.push(what)
    console.error('expire-profiles:', what)
  }

  try {
    const { data, error } = await admin.rpc('talent_expiry_plan')
    if (error) throw new Error(`talent_expiry_plan: ${error.code} ${error.message}`)
    const plan = (data ?? []) as Planned[]

    // ── Warnings ───────────────────────────────────────────────────────────
    // Recorded only once the email is accepted. No final warning, no erasure.
    let warned = 0
    for (const p of plan) {
      if (p.action !== 'first_warning' && p.action !== 'final_warning') continue
      if (!p.account_email) { problem(`no email address for ${p.talent_id}`); continue }

      const res = await fetch(`${url}/functions/v1/send-email`, {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${serviceKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          template: 'profile_expiring',
          to: p.account_email,
          data: {
            stage_name: p.stage_name, deadline: p.deadline, final: p.action === 'final_warning',
            was_rejected: p.was_rejected, keeps_record: p.keeps_record,
          },
        }),
      }).catch((e) => { console.error(String(e)); return null })
      if (!res?.ok) { problem(`warning not sent to ${p.talent_id} (${res?.status ?? 'no answer'})`); continue }

      const { error: recordError } = await admin.rpc('record_talent_expiry_warning', {
        p_talent_id: p.talent_id, p_last_activity: p.last_activity, p_final: p.action === 'final_warning',
      })
      if (recordError) { problem(`warning not recorded for ${p.talent_id}: ${recordError.code}`); continue }
      warned++
    }

    // ── Erasures ───────────────────────────────────────────────────────────
    const due = plan.filter((p) => p.action === 'erase')
    let erased = 0
    let filesLeft = 0
    if (due.length > MAX_ERASURES) {
      problem(`${due.length} profiles are due for erasure today, more than ${MAX_ERASURES}. None were erased.`)
    } else {
      for (const p of due) {
        const { data: done, error: eraseError } = await admin.rpc('expire_talent', { p_talent_id: p.talent_id })
        if (eraseError) { problem(`${p.talent_id} not erased: ${eraseError.code} ${eraseError.message}`); continue }
        if (!done?.length) continue  // They came back in the last few seconds.
        erased++

        // Files nothing points to, so anonymise_talent could not queue them.
        const loose = await nicFolder(p.talent_id).catch(() => null)
        if (loose === null) problem(`NIC folder of ${p.talent_id} could not be listed`)
        for (const key of loose ?? []) {
          const { error: queueError } = await admin.from('pending_object_deletions').insert({
            store: 'r2', object_key: key, bucket: R2_BUCKET,
            subject_kind: 'talent', subject_id: p.talent_id, reason: 'Expired: found in the NIC folder',
          })
          // 23505: already queued from its own reference.
          if (queueError && queueError.code !== '23505') problem(`could not queue a file of ${p.talent_id}: ${queueError.code}`)
        }

        const { data: queue, error: queueReadError } = await admin
          .from('pending_object_deletions')
          .select('id, store, object_key, bucket, resource_type, attempts')
          .eq('subject_id', p.talent_id)
          .is('deleted_at', null)
        if (queueReadError) problem(`could not read the files of ${p.talent_id}: ${queueReadError.code}`)

        for (const row of (queue ?? []) as Queued[]) {
          let failure: string | null
          try {
            failure = row.store === 'r2'
              ? await deleteFromR2(row.object_key, row.bucket)
              : await deleteFromCloudinary(row.object_key, row.resource_type)
          } catch (e) {
            failure = String(e)
          }
          if (failure) { filesLeft++; console.error('expire-profiles: file survives, queue row', row.id, failure) }
          await admin.from('pending_object_deletions')
            .update(failure
              ? { attempts: row.attempts + 1, last_error: failure }
              : { deleted_at: new Date().toISOString(), last_error: null })
            .eq('id', row.id)
        }
      }
    }

    // ── Sign-ins ───────────────────────────────────────────────────────────
    // `true` makes it a SOFT delete. Without it, every record the law requires us
    // to keep would go with the account. See erase-talent.
    const { data: open, error: openError } = await admin.rpc('erased_accounts_still_open')
    if (openError) problem(`could not list open accounts: ${openError.code}`)
    for (const { user_id } of (open ?? []) as { user_id: string }[]) {
      const { error: closeError } = await admin.auth.admin.deleteUser(user_id, true)
      if (closeError) problem(`sign-in of ${user_id} not closed: ${closeError.message}`)
    }

    const detail = `${warned} warned, ${erased} erased, ${filesLeft} files left for retry`
    if (problems.length === 0) {
      const { error: beatError } = await admin.rpc('record_profile_expiry_run', { p_detail: detail })
      if (beatError) problem(`heartbeat not recorded: ${beatError.code}`)
    }
    console.log('expire-profiles:', detail, problems.length ? `${problems.length} problem(s)` : 'ok')
    return json({ success: problems.length === 0, warned, erased, files_left: filesLeft, problems },
      problems.length ? 500 : 200)
  } catch (err) {
    console.error('expire-profiles error:', String(err))
    return json({ error: 'Internal server error' }, 500)
  }
})
