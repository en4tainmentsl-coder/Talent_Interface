// ═══════════════════════════════════════════════════════════════════════════
// upload-document  —  En4tainment
// Proxy upload for SENSITIVE assets (KYC, venue documents) into private R2.
//
// Replaces r2-sign-upload. A presigned PUT can only pin the *declared*
// Content-Type header, not the actual bytes, so it cannot support hard-block.
// This function receives the bytes, inspects them, and only then writes to R2.
//
// ORDER OF OPERATIONS (hard-block: nothing is stored until every gate passes)
//   1. authenticate via JWT
//   2. resolve ownership from the JWT  — client-sent ids are ignored
//   3. size check against ACTUAL received bytes
//   4. magic-byte check against ACTUAL content — declared mime is ignored
//   5. PUT to R2
//   6. write the DB row; on failure, delete the R2 object (no orphans)
//   7. KYC only: delete the photo this one replaced. Nothing points to it any
//      more, so if it cannot be deleted now it is queued for
//      retry-object-deletions. A legal hold keeps it.
// ═══════════════════════════════════════════════════════════════════════════

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";
import { AwsClient } from "https://esm.sh/aws4fetch@1.0.20";

const ALLOWED_ORIGINS = [
  "https://www.en4tainment.com",
  "https://en4tainment.com",
  "https://app.en4tainment.com",
  "http://localhost:5173",
  "http://localhost:3000",
];

// Origin allowlist rather than "*". Every caller of this function sends a JWT
// in the Authorization header and a hostile origin cannot read a Supabase
// session out of localStorage, so the wildcard was not an open door -- but it
// is defence in depth, and the three Cloudinary functions already do this.
// Kept byte-identical to the implementation in cloudinary-sign.
//
// Falls back to the canonical origin rather than echoing an unknown one, so an
// unlisted origin gets a response the browser refuses instead of a permissive
// one. Vary: Origin stops a cache serving one origin"s response to another.
function cors(req: Request): Record<string, string> {
  const origin = req.headers.get("Origin") ?? "";
  const allowed = ALLOWED_ORIGINS.includes(origin);
  return {
    "Access-Control-Allow-Origin": allowed ? origin : ALLOWED_ORIGINS[0],
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
  };
}

const R2_ACCOUNT_ID        = Deno.env.get("R2_ACCOUNT_ID")!;
const R2_ACCESS_KEY_ID     = Deno.env.get("R2_ACCESS_KEY_ID")!;
const R2_SECRET_ACCESS_KEY = Deno.env.get("R2_SECRET_ACCESS_KEY")!;
const R2_BUCKET            = Deno.env.get("R2_BUCKET")!;
// A bucket fixed to a jurisdiction is only reachable at that jurisdiction's own
// address. Unset means an ordinary bucket. Change this together with R2_BUCKET
// and both keys. Same three lines in upload-document, r2-deliver and r2-delete.
const R2_JURISDICTION = Deno.env.get("R2_JURISDICTION") ?? "";
if (!["", "eu"].includes(R2_JURISDICTION)) throw new Error("R2_JURISDICTION must be 'eu' or unset");
const R2_ENDPOINT = `https://${R2_ACCOUNT_ID}${R2_JURISDICTION && `.${R2_JURISDICTION}`}.r2.cloudflarestorage.com`;

// Single source of truth for the size cap.
const MAX_BYTES = 5 * 1024 * 1024; // 5 MiB

const PREFIX: Record<string, string> = {
  kyc_front:      "en410/kyc",
  kyc_back:       "en410/kyc",
  venue_document: "en4tainment/documents",
};

// ── Magic-byte detection ───────────────────────────────────────────────────
// Deliberately hand-rolled for exactly four formats. The client's declared
// content-type is never consulted; the return value of this function is the
// only thing that decides what the file is.
type Detected = { mime: string; ext: string } | null;

function detect(bytes: Uint8Array): Detected {
  const at = (i: number) => bytes[i];
  const ascii = (start: number, len: number) =>
    String.fromCharCode(...bytes.slice(start, start + len));

  // PDF: "%PDF-"
  if (bytes.length >= 5 && ascii(0, 5) === "%PDF-") {
    return { mime: "application/pdf", ext: "pdf" };
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes.length >= 8 &&
    at(0) === 0x89 && at(1) === 0x50 && at(2) === 0x4e && at(3) === 0x47 &&
    at(4) === 0x0d && at(5) === 0x0a && at(6) === 0x1a && at(7) === 0x0a
  ) {
    return { mime: "image/png", ext: "png" };
  }
  // JPEG: FF D8 FF
  if (bytes.length >= 3 && at(0) === 0xff && at(1) === 0xd8 && at(2) === 0xff) {
    return { mime: "image/jpeg", ext: "jpg" };
  }
  // WebP: "RIFF" ....  "WEBP"
  if (bytes.length >= 12 && ascii(0, 4) === "RIFF" && ascii(8, 4) === "WEBP") {
    return { mime: "image/webp", ext: "webp" };
  }
  return null;
}

Deno.serve(async (req: Request) => {
  const corsHeaders = cors(req);
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });

  let uploadedKey: string | null = null;
  let aws: AwsClient | null = null;

  try {
    // ── 1. Authenticate ──────────────────────────────────────────────────
    const authHeader = req.headers.get("Authorization");
    if (!authHeader) return json({ error: "Missing authorization header" }, 401);

    const userClient = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_ANON_KEY")!,
      { global: { headers: { Authorization: authHeader } } },
    );

    const { data: { user }, error: authError } = await userClient.auth.getUser();
    if (authError || !user) return json({ error: "Unauthorized" }, 401);

    const admin = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );

    // ── Parse multipart ──────────────────────────────────────────────────
    let form: FormData;
    try {
      form = await req.formData();
    } catch {
      return json({ error: "Expected multipart/form-data" }, 400);
    }

    const asset_type = String(form.get("asset_type") ?? "");
    const file = form.get("file");

    if (!PREFIX[asset_type]) {
      return json({
        error: `Unsupported asset_type. Expected one of: ${Object.keys(PREFIX).join(", ")}`,
      }, 400);
    }
    if (!(file instanceof File)) return json({ error: "file part is required" }, 400);

    // ── 2. Resolve ownership from the JWT. Client-sent ids are ignored. ──
    let ownerId: string;
    let venueId: string | null = null;

    if (asset_type === "venue_document") {
      const related_entity_id = String(form.get("related_entity_id") ?? "");
      if (!related_entity_id) return json({ error: "related_entity_id is required" }, 400);

      const { data: venueRow } = await admin
        .from("profiles_venues")
        .select("id")
        .eq("id", related_entity_id)
        .eq("user_id", user.id)
        .maybeSingle();

      if (!venueRow) return json({ error: "Not authorised for this venue" }, 403);
      venueId = venueRow.id;
      ownerId = venueRow.id;
    } else {
      const { data: talentRow } = await admin
        .from("profiles_talent")
        .select("id")
        .eq("user_id", user.id)
        .maybeSingle();

      if (!talentRow) return json({ error: "No talent profile for this user" }, 403);
      ownerId = talentRow.id;
    }

    // ── 3. Size check on ACTUAL bytes ────────────────────────────────────
    const buf = new Uint8Array(await file.arrayBuffer());
    if (buf.byteLength === 0) return json({ error: "Empty file" }, 400);
    if (buf.byteLength > MAX_BYTES) {
      return json({
        error: `File exceeds the ${Math.round(MAX_BYTES / 1048576)}MB limit`,
        max_bytes: MAX_BYTES,
        received_bytes: buf.byteLength,
      }, 413);
    }

    // ── 4. Magic-byte check. Declared mime is not consulted. ─────────────
    const kind = detect(buf);
    if (!kind) {
      return json({
        error: "File content is not a recognised JPEG, PNG, WebP or PDF",
      }, 415);
    }

    // ── 5. PUT to R2 ─────────────────────────────────────────────────────
    aws = new AwsClient({
      accessKeyId: R2_ACCESS_KEY_ID,
      secretAccessKey: R2_SECRET_ACCESS_KEY,
      service: "s3",
      region: "auto",
    });

    const objectKey = `${PREFIX[asset_type]}/${ownerId}/${crypto.randomUUID()}.${kind.ext}`;

    const putRes = await aws.fetch(`${R2_ENDPOINT}/${R2_BUCKET}/${objectKey}`, {
      method: "PUT",
      body: buf,
      headers: { "content-type": kind.mime },
    });

    if (!putRes.ok) {
      console.error("R2 PUT failed:", putRes.status);
      return json({ error: "Storage write failed" }, 502);
    }
    uploadedKey = objectKey;

    // ── 6. Write the DB row ──────────────────────────────────────────────
    if (asset_type === "venue_document") {
      const file_name = String(form.get("file_name") ?? file.name ?? "document");

      const { error } = await admin.from("documents").insert({
        related_entity_type: "venue",
        related_entity_id:   venueId,
        file_name,
        storage_bucket:      R2_BUCKET,
        file_path:           objectKey,
        uploaded_by_user_id: user.id,
      });

      if (error) {
        console.error("documents insert failed:", error.code);
        throw new Error("db_write_failed");
      }

      return json({
        success: true,
        asset_type,
        object_key: objectKey,
        storage_bucket: R2_BUCKET,
        bytes: buf.byteLength,
        detected_type: kind.mime,
      });
    }

    // KYC. Status stays 'pending' here — advancing it before the set is
    // complete violates talent_identity_complete_when_submitted_check.
    const col = asset_type === "kyc_front" ? "nic_front_public_id" : "nic_back_public_id";

    // What this photo replaces. Read before the write below overwrites it, and
    // refuse if it cannot be read: carrying on would strand the old photo.
    const { data: previous, error: previousError } = await admin
      .from("talent_identity")
      .select("nic_front_public_id, nic_back_public_id, nic_storage_bucket, kyc_legal_hold")
      .eq("talent_id", ownerId)
      .maybeSingle();

    if (previousError) {
      console.error("talent_identity read failed:", previousError.code);
      throw new Error("db_write_failed");
    }

    const { error: upsertError } = await admin
      .from("talent_identity")
      .upsert({
        talent_id:          ownerId,
        [col]:              objectKey,
        nic_storage_bucket: R2_BUCKET,
        updated_at:         new Date().toISOString(),
      }, { onConflict: "talent_id" });

    if (upsertError) {
      console.error("talent_identity upsert failed:", upsertError.code);
      throw new Error("db_write_failed");
    }

    // From here the new photo is the saved one, so the catch block below must
    // not reap it if something later in this request throws.
    uploadedKey = null;

    const replaced = asset_type === "kyc_front"
      ? previous?.nic_front_public_id
      : previous?.nic_back_public_id;

    if (
      replaced && replaced !== objectKey &&
      previous?.kyc_legal_hold !== true &&
      replaced.startsWith(`${PREFIX[asset_type]}/${ownerId}/`)
    ) {
      const replacedBucket = previous?.nic_storage_bucket ?? R2_BUCKET;
      let gone = false;
      // Only this function's own bucket is reachable with these keys.
      if (replacedBucket === R2_BUCKET) {
        try {
          const url = `${R2_ENDPOINT}/${R2_BUCKET}/${replaced}`;
          await aws.fetch(url, { method: "DELETE" });
          // R2 answers 204 to DELETE either way, so absence is read back.
          gone = (await aws.fetch(url, { method: "HEAD" })).status === 404;
        } catch (deleteErr) {
          console.error("replaced NIC photo: delete threw:", String(deleteErr));
        }
      }
      if (!gone) {
        const { error: queueError } = await admin.from("pending_object_deletions").insert({
          store:        "r2",
          object_key:   replaced,
          bucket:       replacedBucket,
          subject_kind: "talent",
          subject_id:   ownerId,
          reason:       "Replaced NIC photo",
        });
        // 23505: already queued.
        if (queueError && queueError.code !== "23505") {
          console.error("replaced NIC photo: NOT deleted and NOT queued:", replaced, queueError.code);
        }
      }
    }

    // Advance to 'submitted' only when all four pieces are present, and only
    // from 'pending' or 'rejected' — so a replaced photo stops reading as
    // refused, and a verified talent is not knocked back by a re-upload.
    const { data: row } = await admin
      .from("talent_identity")
      .select("nic_hash, nic_last_four, nic_front_public_id, nic_back_public_id, kyc_status")
      .eq("talent_id", ownerId)
      .single();

    const complete = !!(
      row?.nic_hash && row?.nic_last_four &&
      row?.nic_front_public_id && row?.nic_back_public_id
    );

    if (complete && ["pending", "rejected"].includes(row?.kyc_status ?? "")) {
      const { error: statusError } = await admin
        .from("talent_identity")
        .update({ kyc_status: "submitted", updated_at: new Date().toISOString() })
        .eq("talent_id", ownerId);
      if (statusError) console.error("kyc_status advance failed:", statusError.code);
    }

    return json({
      success: true,
      asset_type,
      object_key: objectKey,
      storage_bucket: R2_BUCKET,
      bytes: buf.byteLength,
      detected_type: kind.mime,
      kyc_status: complete ? "submitted" : "pending",
    });

  } catch (err) {
    // Reap the R2 object if it landed but the DB row did not. Without this,
    // a failed write leaves an unreferenced, undeletable object in the bucket.
    if (uploadedKey && aws) {
      try {
        await aws.fetch(`${R2_ENDPOINT}/${R2_BUCKET}/${uploadedKey}`, { method: "DELETE" });
        console.error("rolled back R2 object after DB failure");
      } catch (cleanupErr) {
        console.error("R2 rollback FAILED — orphaned object:", uploadedKey, String(cleanupErr));
      }
    }

    if (err instanceof Error && err.message === "db_write_failed") {
      return json({ error: "Failed to save upload metadata" }, 500);
    }
    console.error("upload-document error:", String(err));
    return json({ error: "Internal server error" }, 500);
  }
});
