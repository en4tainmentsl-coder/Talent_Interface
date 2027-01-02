import React, { useState, useEffect, useRef } from 'react';
import Page from './Page';
import { useNavigate } from 'react-router';
import { supabase } from '../supabase';
import type { Database } from '../database.types';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import * as z from 'zod';
import { Camera, Upload, Save, Loader2, CheckCircle2, X, Info, Image as ImageIcon, Edit3 } from 'lucide-react';
import { cn } from '../utils';
import { TALENT_TERMS_VERSION, hasAcceptedTerms, recordTermsAcceptance } from '../consent';
import TermsDialog from './TermsDialog';
import { contactChange, loadPendingContactChange, type PendingContactChange } from '../contactChange';
import ContactChangeNotice from './ContactChangeNotice';
import { motion, AnimatePresence } from 'motion/react';
import { uploadToCloudinary } from '../utils/cloudinaryUpload';
import { uploadToR2 } from '../utils/uploadToR2';
import TownAutocomplete from './TownAutocomplete';
import GenrePicker from './GenrePicker';
import SignupChecklist from './SignupChecklist';
import TalentRates, { type TalentRatesHandle } from './TalentRates';
import { cldImage } from '../utils/cloudinary';
import {
  applyProposed, diffReviewColumns, pendingControls, pendingPhotoUrl,
  LOCKED_FIELDS, type ProposedColumns, type ReviewFormValues,
} from '../utils/talentEdit';

// ═══════════════════════════════════════════════════════════════════════════
// Field mapping notes (verified against information_schema)
//
//   form field            → profiles_talent column
//   ─────────────────────────────────────────────────────────────────────────
//   trailer_link          → url_trailer_video
//   live_link             → url_live_performance_video
//   secondary_locations[] → optional_location_1 .. _4
//   genre_ids[]           → primary_/secondary_/tertiary_genre_id  (uuid FKs)
//   performance_type      → type_of_performer   (enum: solo|duo|3-piece|full band|dj)
//   ensemble_type         → type_of_ensemble
//   languages             → languages   (TEXT, not an array — joined on save)
//
// REMOVED — no column exists for these, so submitting them made every save fail:
//   • bank_* fields. Bank data is tokenised via Payable.lk into
//     talent_payout_accounts (payable_account_id + bank_account_last_4).
//     There is deliberately no full-account-number column. Collecting one
//     here and discarding it is worse than not collecting it.
//   • preferred_days. `availability` is date-range based, not a weekly
//     preference. Needs a column or table before this can be re-added.
// ═══════════════════════════════════════════════════════════════════════════

const FEATURE_SLOTS = [0, 1, 2];
const FEATURE_MEDIA_TYPE = 'profile_photo';

// A feature photo awaiting review lives at 100 + slot, so the live photo keeps
// its slot and stays public until two reviewers approve.
//
// DUPLICATED IN process-upload, which applies the offset, and in
// record_talent_edit_review (Audience-Interface migration 20261212053000),
// which removes it on approval. No shared module between any of the three.
const STAGING_OFFSET = 100;

// The latest date of birth that is still 18 or over today, as YYYY-MM-DD.
// Built from local date parts rather than toISOString(), which would shift the
// boundary by a day for anyone in Sri Lanka (UTC+5:30) near midnight.
const eighteenYearsAgo = (): string => {
  const d = new Date();
  d.setFullYear(d.getFullYear() - 18);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

interface GenreRow { id: string; genre_name: string }

interface FeaturePhoto {
  sort_order: number;
  public_id:  string;
  secure_url: string;
}

function InfoTooltip({ content }: { content: string }) {
  const [isOpen, setIsOpen] = useState(false);
  return (
    <div className="relative inline-block ml-1">
      <button
        type="button"
        onClick={() => setIsOpen(!isOpen)}
        onBlur={() => setIsOpen(false)}
        className="text-gray-400 hover:text-emerald-600 transition-colors focus:outline-none"
      >
        <Info className="w-3.5 h-3.5" />
      </button>
      <AnimatePresence>
        {isOpen && (
          <motion.div
            initial={{ opacity: 0, scale: 0.9, y: 5 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.9, y: 5 }}
            className="absolute z-50 bottom-full left-1/2 -translate-x-1/2 mb-2 w-64 p-3 bg-gray-900 text-white text-xs rounded-xl shadow-xl pointer-events-none"
          >
            {content}
            <div className="absolute top-full left-1/2 -translate-x-1/2 border-8 border-transparent border-t-gray-900" />
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

// Marks a field that check_talent_completeness_before_submission requires at
// submission. Marking only: saving a partial draft stays possible, and that
// gate remains the single place completeness is decided (see submitForApproval).
function Req() {
  return (
    <span className="text-red-500 ml-0.5">
      <span aria-hidden>*</span>
      <span className="sr-only">(required before you can submit for review)</span>
    </span>
  );
}

// The one line a talent sees under a field they have changed. It deliberately
// says "public profile": the point is that clients still see the old version,
// not that the edit is in limbo somewhere.
function PendingNote({ show }: { show: boolean }) {
  if (!show) return null;
  return (
    <p className="text-xs text-amber-700 flex items-start gap-1 mt-1">
      <span aria-hidden>⏳</span>
      <span>Awaiting review — your public profile still shows the previous version.</span>
    </p>
  );
}

const profileSchema = z.object({
  stage_name:          z.string().min(2, 'Stage name is required'),
  full_name:           z.string().min(2, 'Full name is required'),
  // Self-declared. The 18+ rule is enforced in the database at submission too
  // (migration 20260921210300) - a form check alone is advisory, since PostgREST
  // is reachable directly with any signed-in session.
  date_of_birth:       z.string().min(1, 'Date of birth is required')
                         .refine((v) => v <= eighteenYearsAgo(),
                                 'You must be 18 or over to be listed'),
  email:               z.string().email('Invalid email'),
  mobile:              z.string().min(8, 'Mobile number is required'),
  trailer_link:        z.string().url('Invalid URL').or(z.string().length(0)),
  live_link:           z.string().url('Invalid URL').or(z.string().length(0)),
  primary_location:    z.string().min(2, 'Primary location is required'),
  // Chosen from TownAutocomplete. base_latitude / base_longitude are derived from
  // it by a database trigger (migration 20260921100000) and never sent from here.
  base_town_id:        z.number({ error: 'Choose your town from the list' }).int().nullable()
                         .refine((v) => v !== null, 'Choose your town from the list'),
  secondary_locations: z.array(z.string()).length(4),
  languages:           z.string().min(2, 'Enter at least one language'),
  performance_type:    z.enum(['solo', 'duo', '3-piece', 'full band', 'dj']),
  ensemble_type:       z.string().min(2, 'Required'),
  // Genres are uuid foreign keys into `genres`. Primary is NOT NULL in the DB.
  genre_ids: z.tuple([
    z.string().uuid('Select a primary genre'),
    z.string().uuid().or(z.string().length(0)),
    z.string().uuid().or(z.string().length(0)),
  ])
    // Mirrors profiles_talent_genres_distinct_check. The picker makes both
    // structurally unreachable — picks fill the first empty slot, removals
    // compact, and chosen genres leave the list — but a profile written before
    // this UI existed can still load in a state the database would reject.
    .refine(([, s, t]) => !t || !!s, {
      message: 'Choose a second genre before adding a third',
    })
    .refine((ids) => {
      const picked = ids.filter(Boolean);
      return new Set(picked).size === picked.length;
    }, { message: 'Each genre must be different' }),
  // Optional on load: the raw NIC is never returned from the server, so the
  // field starts empty even when one is already on file.
  national_id_number: z.string().min(5, 'Required').or(z.string().length(0)),
  // Shown as the description on artist cards (Home, Artists, ArtistDetail in
  // Audience-Interface). Required before a profile can be submitted for review.
  short_bio: z.string().min(20, 'Short bio should be at least 20 characters')
               .max(200, 'Short bio should be 200 characters or fewer'),
  bio: z.string().min(10, 'Bio should be at least 10 characters'),
});

type ProfileFormValues = z.infer<typeof profileSchema>;

// The same sentences as talent_rejected in supabase/functions/send-email, so the
// app and the email never say different things. Change both. 'other' has none:
// its note carries the explanation.
const REJECTION_SENTENCES: Record<string, string> = {
  documents_unclear:
    "We couldn't read your NIC images clearly enough to verify them. This usually happens when the photo is blurry, too dark, or part of the card is cut off. Please upload both sides again, with the whole card visible and in good light.",
  identity_mismatch:
    "The details on your profile don't match the NIC you uploaded. This is often a typo in a name or date of birth rather than anything serious. Please check both and correct whichever is wrong.",
  incomplete_profile:
    'We need a bit more detail on your profile before we can list you.',
  unsuitable_content:
    "Some of the photos, videos or text on your profile don't meet our listing guidelines. Please review and replace anything that isn't suitable for a public booking profile.",
  duplicate_account:
    "It looks like you already have a profile with us. We don't list the same performer twice.",
};

export default function ProfileEditor() {
  const navigate = useNavigate();
  const [loading, setLoading]                 = useState(true);
  const [saving, setSaving]                   = useState(false);
  const [talentId, setTalentId]               = useState<string | null>(null);
  const [deletionRequestedAt, setDeletionRequestedAt] = useState<string | null>(null);
  const [rejection, setRejection]             = useState({ reason: '', note: '' });
  const [avatarUrl, setAvatarUrl]             = useState<string>('');
  const [coverUrl, setCoverUrl]               = useState<string>('');
  const [features, setFeatures]               = useState<FeaturePhoto[]>([]);
  const [kycData, setKycData]                 = useState<any>(null);
  const [genresList, setGenresList]           = useState<GenreRow[]>([]);
  const [user, setUser]                       = useState<any>(null);
  const [showAgreement, setShowAgreement]     = useState(false);
  const [agreementError, setAgreementError]   = useState<string | null>(null);
  // What to carry on with once the terms are accepted.
  const [pendingSave, setPendingSave] = useState<{
    values: ProfileFormValues;
    then:   'save' | 'submit';
  } | null>(null);
  const [approvalStatus, setApprovalStatus]   = useState<string | null>(null);
  const ratesRef = useRef<TalentRatesHandle>(null);
  const [submitting, setSubmitting]   = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [isEditing, setIsEditing]             = useState(false);
  const [uploadingTarget, setUploadingTarget] = useState<string | null>(null);


  // The talent's one pending edit, if any. `proposed` carries the submitted
  // field values; null means nothing is awaiting review.
  const [pendingEdit, setPendingEdit] = useState<{
    proposed: ProposedColumns;
    status:   string;
  } | null>(null);
  // What profiles_talent holds right now, for diffing on save.
  const [liveValues, setLiveValues] = useState<ReviewFormValues | null>(null);
  // Feature photos awaiting review, keyed by the slot they will take (0-2),
  // not by the staging sort_order they are stored at.
  const [stagedFeatures, setStagedFeatures] = useState<FeaturePhoto[]>([]);
  const [withdrawing, setWithdrawing] = useState(false);
  // What talent_contact holds now, and any change waiting to be confirmed.
  const [liveContact, setLiveContact] = useState<{ email: string; mobile: string } | null>(null);
  const [pendingContact, setPendingContact] = useState<PendingContactChange | null>(null);
  const [draftRestored, setDraftRestored] = useState(false);
  // A failed read must not look like "no profile yet": that would greet an
  // approved performer with the new-starter checklist.
  const [loadFailed, setLoadFailed] = useState(false);
  // The checklist opens by itself only while no profile row exists. That is
  // server state, so it survives a change of phone, unlike a browser flag.
  const [checklistDone, setChecklistDone] = useState(false);
  const [checklistOpen, setChecklistOpen] = useState(false);

  const { register, handleSubmit, reset, setValue, setError, watch, formState: { errors } } =
    useForm<ProfileFormValues>({
      resolver: zodResolver(profileSchema),
      defaultValues: {
        base_town_id: null,
        secondary_locations: ['', '', '', ''],
        genre_ids: ['', '', ''],
        languages: '',
      },
    });

  // primary_location and base_town_id are driven by TownAutocomplete through
  // setValue rather than a native input, so register them explicitly.
  useEffect(() => {
    register('primary_location');
    register('base_town_id');
    register('genre_ids');
  }, [register]);

  useEffect(() => {
    async function getInitialData() {
      const { data: { user } } = await supabase.auth.getUser();
      setUser(user);

      // genre_name, not name. Ordered by display_order, active only.
      const { data: genresData } = await supabase
        .from('genres')
        .select('id, genre_name')
        .eq('is_active', true)
        .order('display_order');
      if (genresData) setGenresList(genresData as GenreRow[]);

      if (user) {
        const { data: p, error: profileLoadError } = await supabase
          .from('profiles_talent')
          .select('*')
          .eq('user_id', user.id)
          .maybeSingle();

        if (profileLoadError) {
          setLoadFailed(true);
          setLoading(false);
          return;
        }

        // Before the first save there is no row, and this is exactly when a
        // lost draft costs the most: everything typed so far.
        if (!p) {
          try {
            const raw = localStorage.getItem(`en4:profile-draft:${user.id}`);
            const draft = raw ? JSON.parse(raw) : null;
            if (draft?.values) {
              reset({ ...draft.values, national_id_number: '' });
              setDraftRestored(true);
            }
          } catch {
            // Corrupt or unreadable draft: start with an empty form.
          }
        }

        if (p) {
          setTalentId(p.id);
          setApprovalStatus(p.approval_status ?? null);
          setDeletionRequestedAt(p.deletion_requested_at ?? null);
          setRejection({ reason: p.rejection_reason ?? '', note: p.rejection_note ?? '' });
          setAvatarUrl(p.profile_photo_url ?? '');
          setCoverUrl(p.cover_photo_url ?? '');

          const contactRes = await supabase
            .from('talent_contact')
            .select('email, mobile')
            .eq('talent_id', p.id)
            .maybeSingle();
          const contactSubmitted = p.approval_status !== 'draft';
          if (contactRes.data) {
            setLiveContact({ email: contactRes.data.email ?? '', mobile: contactRes.data.mobile ?? '' });
          }
          if (contactSubmitted) {
            // Not worth failing the page over: the change still works from the
            // email, and only the notice is missing.
            loadPendingContactChange(p.id).then(setPendingContact)
              .catch((e) => console.error('Could not load the pending contact change:', e));
          }

          const [kycRes, mediaRes, editRes] = await Promise.all([
            supabase.from('talent_identity').select('*').eq('talent_id', p.id).maybeSingle(),
            supabase
              .from('talent_media')
              .select('sort_order, cloudinary_public_id, cloudinary_secure_url')
              .eq('talent_id', p.id)
              .eq('media_type', FEATURE_MEDIA_TYPE)
              .order('sort_order'),
            supabase
              .from('talent_profile_edits')
              .select('proposed, status')
              .eq('talent_id', p.id)
              .maybeSingle(),
          ]);

          // A feature photo awaiting review is stored at 100 + slot, so the
          // live one keeps its place (migration 20261212053000). Split them:
          // the live ones fill the three slots, the staged ones overlay them
          // with a note.
          const media = mediaRes.data ?? [];
          setFeatures(
            media
              .filter((m: any) => m.sort_order < STAGING_OFFSET)
              .map((m: any) => ({
                sort_order: m.sort_order,
                public_id:  m.cloudinary_public_id,
                secure_url: m.cloudinary_secure_url,
              })),
          );
          setStagedFeatures(
            media
              .filter((m: any) => m.sort_order >= STAGING_OFFSET)
              .map((m: any) => ({
                sort_order: m.sort_order - STAGING_OFFSET,
                public_id:  m.cloudinary_public_id,
                secure_url: m.cloudinary_secure_url,
              })),
          );

          const edit = editRes.data
            ? {
                proposed: (editRes.data.proposed ?? {}) as ProposedColumns,
                status:   editRes.data.status as string,
              }
            : null;
          setPendingEdit(edit);

          // What profiles_talent actually holds. Kept so a save can work out
          // which review-tier fields changed instead of submitting all
          // seventeen every time.
          const live: ReviewFormValues = {
            stage_name:        p.stage_name ?? '',
            trailer_link:      p.url_trailer_video ?? '',
            live_link:         p.url_live_performance_video ?? '',
            primary_location:  p.primary_location ?? '',
            base_town_id:      p.base_town_id ?? null,
            secondary_locations: [
              p.optional_location_1 ?? '',
              p.optional_location_2 ?? '',
              p.optional_location_3 ?? '',
              p.optional_location_4 ?? '',
            ],
            languages:        p.languages ?? '',
            performance_type: p.type_of_performer ?? 'solo',
            ensemble_type:    p.type_of_ensemble ?? '',
            genre_ids: [
              p.primary_genre_id ?? '',
              p.secondary_genre_id ?? '',
              p.tertiary_genre_id ?? '',
            ],
            short_bio: p.short_bio ?? '',
            bio:       p.bio ?? '',
          };
          setLiveValues(live);

          // A field the talent already submitted shows what THEY sent, not
          // what is still public. The live value under an "awaiting review"
          // note would read as though the edit had been lost.
          const shown = applyProposed(live, edit?.proposed ?? null);

          const formValues: ProfileFormValues = {
            stage_name:          shown.stage_name,
            full_name:           p.full_name ?? '',
            date_of_birth:       p.date_of_birth ?? '',
            email:               contactRes.data?.email ?? '',
            mobile:              contactRes.data?.mobile ?? '',
            trailer_link:        shown.trailer_link,
            live_link:           shown.live_link,
            primary_location:    shown.primary_location,
            base_town_id:        shown.base_town_id,
            secondary_locations: shown.secondary_locations,
            languages:           shown.languages,
            performance_type:    shown.performance_type as ProfileFormValues['performance_type'],
            ensemble_type:       shown.ensemble_type,
            genre_ids:           shown.genre_ids as [string, string, string],
            national_id_number:  '',
            short_bio:           shown.short_bio,
            bio:                 shown.bio,
          };

          // An unsaved draft wins over the server values, because it is what
          // the talent last typed. national_id_number is forced back to ''
          // whatever a draft claims -- it is never written to one, and this
          // is the second place that is enforced.
          let restored = false;
          try {
            const raw = localStorage.getItem(`en4:profile-draft:${user.id}`);
            const draft = raw ? JSON.parse(raw) : null;
            if (draft?.values) {
              // A stored draft can hold contact details from before a confirmed
              // change. Restoring them would ask to change back.
              const { email, mobile } = formValues;
              Object.assign(formValues, draft.values, { national_id_number: '' },
                contactSubmitted ? { email, mobile } : {});
              restored = true;
            }
          } catch {
            // Corrupt or unreadable draft: fall through to the server values.
          }

          reset(formValues);
          setDraftRestored(restored);

          if (kycRes.data) setKycData(kycRes.data);
        }
      }
      setLoading(false);
    }
    getInitialData();
  }, [reset]);

  // Draft persistence -- Todoist 6j45FmGJ29V6rrj5.
  //
  // The profile form is the longest in the product and a talent can
  // reasonably spend twenty minutes in it. registerType: 'autoUpdate' means a
  // newly activated worker reloads the page without asking, and a closed tab,
  // a crash or a phone call do the same thing and always could. This does not
  // prevent the reload; it makes it survivable.
  //
  // national_id_number is DELIBERATELY NOT DRAFTED. An identity number left
  // in browser storage on a shared or borrowed device undoes the protections
  // around it everywhere else, so it is retyped instead. Do not add it.
  useEffect(() => {
    if (loading || !user) return;
    const key = `en4:profile-draft:${user.id}`;
    const sub = watch((values) => {
      const safe: Record<string, unknown> = { ...values };
      delete safe.national_id_number;
      try {
        localStorage.setItem(key, JSON.stringify({ at: Date.now(), values: safe }));
      } catch {
        // Quota, private mode, storage disabled: drafting is a convenience
        // and must never block the form.
      }
    });
    return () => sub.unsubscribe();
  }, [loading, user, watch]);

  // The terms are asked for once, not on every save. Published terms are asked
  // for until user_consents holds an acceptance of the current version, checked
  // at the moment of saving because TermsGate may have recorded one since this
  // page loaded. Draft terms cannot be recorded, so they show on a first save.
  const mustAcceptTerms = async () =>
    TALENT_TERMS_VERSION ? (await hasAcceptedTerms(user.id)) !== true : !talentId;

  // The NIC number is NOT required to save. It is the last step of the form,
  // and nothing can be uploaded until the first save. A profile without one
  // cannot be submitted: check_talent_completeness_before_submission refuses
  // it and names 'NIC number' as what is missing.
  const requestSave = async (values: ProfileFormValues, then: 'save' | 'submit') => {
    if (!user || saving || submitting) return;
    setSubmitError(null);
    setSaving(true);
    const ask = await mustAcceptTerms();
    setSaving(false);
    if (ask) {
      setPendingSave({ values, then });
      setAgreementError(null);
      setShowAgreement(true);
      return;
    }
    await runSave(values, then);
  };

  const onSubmit = (values: ProfileFormValues) => requestSave(values, 'save');

  const handleAgreement = async () => {
    if (!pendingSave) return;
    setSaving(true);
    setAgreementError(null);
    try {
      // Before the save, not after: nothing may be saved under terms whose
      // acceptance was not recorded.
      await recordTermsAcceptance();
    } catch (e: any) {
      setAgreementError(e.message);
      setSaving(false);
      return;
    }
    setShowAgreement(false);
    const { values, then } = pendingSave;
    setPendingSave(null);
    await runSave(values, then);
  };

  const runSave = async (values: ProfileFormValues, then: 'save' | 'submit') => {
    const saved = await saveProfile(values, then);
    if (saved && then === 'submit') await submitForApproval();
  };

  /** Returns true only when everything saved, rates included. */
  const saveProfile = async (v: ProfileFormValues, then: 'save' | 'submit'): Promise<boolean> => {
    if (!user) return false;
    setSaving(true);

    try {
      const isApproved = approvalStatus === 'approved';
      let sentForReview = false;
      const isFirstSave = !talentId;
      let savedId = talentId;

      if (isApproved) {
        // ── Approved: review-tier changes go to review, not to the live row.
        // Every profiles_talent column this form writes is either `review` or
        // `locked` (D-060), so there is nothing left to write directly — the
        // upsert below is skipped entirely rather than trimmed. Attempting it
        // would hit zx_guard_talent_review_tier and surface a bare 42501.
        if (!talentId || !liveValues) throw new Error('Your profile is still loading. Try again in a moment.');

        // A submitted edit is frozen (2026-12-10) and there is one slot per
        // talent, so the review-tier fields are locked while one exists and
        // there is nothing to diff. Saving still runs: contact details are
        // `secure` and rates are `free` in D-060, and neither is held up by a
        // pending review.
        if (!pendingEdit) {
          const proposed = diffReviewColumns(liveValues, v);

          if (Object.keys(proposed).length > 0) {
            const { error: editError } = await supabase
              .from('talent_profile_edits')
              .insert({ talent_id: talentId, proposed });

            if (editError) {
              throw new Error(
                editError.code === '23505'
                  ? 'You already have a change awaiting review.'
                  : 'Could not submit your changes for review. Please try again.',
              );
            }
            setPendingEdit({ proposed, status: 'pending' });
            sentForReview = true;
          }
        }
      } else {
        // ── Not yet approved: nothing of this profile is public, and the
        // initial 2-of-3 review looks at the whole thing. Write through.
        //
        // Explicit column mapping. Never spread form values into an upsert —
        // PostgREST rejects the whole statement if any key is not a column.
        const row: Database['public']['Tables']['profiles_talent']['Insert'] = {
          user_id:                   user.id,
          stage_name:                v.stage_name,
          full_name:                 v.full_name,
          date_of_birth:             v.date_of_birth,
          url_trailer_video:         v.trailer_link || null,
          url_live_performance_video: v.live_link || null,
          primary_location:          v.primary_location,
          base_town_id:              v.base_town_id,
          optional_location_1:       v.secondary_locations[0] || null,
          optional_location_2:       v.secondary_locations[1] || null,
          optional_location_3:       v.secondary_locations[2] || null,
          optional_location_4:       v.secondary_locations[3] || null,
          languages:                 v.languages,
          type_of_performer:         v.performance_type,
          type_of_ensemble:          v.ensemble_type,
          primary_genre_id:          v.genre_ids[0],
          secondary_genre_id:        v.genre_ids[1] || null,
          tertiary_genre_id:         v.genre_ids[2] || null,
          short_bio:                 v.short_bio,
          bio:                       v.bio,
          updated_at:                new Date().toISOString(),
        };
        if (talentId) row.id = talentId;

        const { data: saved, error: profileError } = await supabase
          .from('profiles_talent')
          .upsert(row, { onConflict: 'user_id' })
          .select('id, approval_status')
          .single();
        if (profileError) throw profileError;
        // Kept locally as well as in state: state does not change until the
        // next render, and the contact details below need the id now. Without
        // it a first save dropped the email and mobile without saying so.
        savedId = saved.id;
        setTalentId(saved.id);
        setApprovalStatus(saved.approval_status);
      }

      // Contact details live on talent_contact, not profiles_talent — that row
      // carries a public SELECT policy. D-060 puts email and mobile in
      // `secure`, not `review`, so they save the same way whatever the
      // profile's state. Separate statement, so a failure here leaves the
      // profile saved and the contact unsaved; the error is surfaced rather
      // than swallowed.
      //
      // Only a draft writes them directly. Once submitted, a change waits to be
      // confirmed from the current email, and guard_talent_contact_change
      // refuses a direct write (Audience-Interface migration 20261228133000).
      const contactId = savedId;
      const contactSubmitted = approvalStatus !== null && approvalStatus !== 'draft';
      let contactNote: string | null = null;
      let contactProblem: string | null = null;
      if (contactId && contactSubmitted) {
        if (!liveContact) {
          contactProblem = 'Your email and mobile could not be loaded, so they were not saved. Reload the page and try again.';
        } else if (v.email.trim() !== liveContact.email || v.mobile.trim() !== liveContact.mobile) {
          try {
            const { outcome: result } = await contactChange({ action: 'request', email: v.email, mobile: v.mobile });
            if (result === 'sent') {
              contactNote = `To finish changing your contact details, open the link we sent to ${liveContact.email}.`;
              setPendingContact(await loadPendingContactChange(contactId).catch(() => null));
            }
            // Back to what is in use, so saving again does not ask again.
            setValue('email', liveContact.email);
            setValue('mobile', liveContact.mobile);
          } catch (e: any) {
            contactProblem = `Your email and mobile were not changed: ${e.message}`;
          }
        }
      } else if (contactId) {
        const { error: contactError } = await supabase
          .from('talent_contact')
          .upsert(
            { talent_id: contactId, email: v.email, mobile: v.mobile },
            { onConflict: 'talent_id' },
          );
        if (contactError) throw contactError;
        setLiveContact({ email: v.email, mobile: v.mobile });
      }

      // NIC is hashed server-side by submit-nic — the raw number is never
      // written to the database or logged. Blank means "no change".
      //
      // Skipped once approved: D-060 locks every talent_identity field,
      // because replacing a NIC after approval invalidates the verification
      // as surely as changing the number. A genuine change goes through
      // En4tainment out of band.
      if (!isApproved && v.national_id_number) {
        const { data: nicData, error: nicError } = await supabase.functions.invoke(
          'submit-nic',
          { body: { nic_number: v.national_id_number } },
        );
        // invoke() reports a refusal as `error` with a generic message. The one
        // written for the talent, such as an invalid or duplicate NIC, is in
        // the unread body.
        if (nicError || nicData?.error) {
          let message = nicData?.error;
          let code = nicData?.code;
          try {
            const refusal = await (nicError as any)?.context?.json?.();
            message ??= refusal?.error;
            code ??= refusal?.code;
          } catch { /* not JSON */ }
          if (code === 'dob_mismatch') {
            // The save itself succeeded, so mark the two fields that disagree.
            setError('national_id_number', { type: 'server', message });
            setError('date_of_birth', { type: 'server', message: 'This does not match your NIC number.' });
          }
          throw new Error(message ?? 'Could not save your NIC number. Please try again.');
        }
        setKycData((prev: any) => ({
          ...prev,
          nic_last_four: nicData?.nic_last_four,
          nic_checked_dob: nicData?.nic_checked_dob,
          kyc_status:    nicData?.kyc_status ?? prev?.kyc_status,
        }));
        setValue('national_id_number', '');
      }

      // Rates are a separate table with its own RLS and its own cooldown, so
      // they save after everything else. D-060 puts them in `free`, so they
      // are never held up by a pending review. A rejected rate change reports
      // itself without discarding what else just saved.
      const rateError = await ratesRef.current?.save();

      const outcome = isFirstSave
        ? 'Step 1 saved. You can now add your photos, videos, rates and NIC.'
        : !isApproved
        ? 'Profile saved successfully!'
        : sentForReview
          ? 'Your changes have been sent for review. Your public profile keeps showing the previous version until two reviewers approve them.'
          : contactNote || contactProblem ? 'Everything else is saved.' : 'Saved. Nothing needed review.';

      if (then === 'submit') {
        // Everything else saved. Submitting now would send a profile whose
        // rates are not the ones on screen.
        const problems = [contactProblem, rateError && `Some rates were not saved: ${rateError}`].filter(Boolean);
        if (problems.length) setSubmitError(problems.join(' '));
      } else {
        alert([
          outcome, contactNote, contactProblem,
          rateError && `Some rates were not saved: ${rateError}`,
        ].filter(Boolean).join('\n\n'));
      }
      // Stay on the form if the contact change failed, so it can be retried.
      if (!contactProblem) setIsEditing(false);
      // Saved: the draft has served its purpose and must not outlive it, or
      // the next visit restores values the talent already committed.
      if (user) {
        try { localStorage.removeItem(`en4:profile-draft:${user.id}`); } catch { /* nothing to do */ }
      }
      setDraftRestored(false);
      return !rateError && !contactProblem;
    } catch (error: any) {
      const message = error.message ?? 'Could not save profile';
      if (then === 'submit') setSubmitError(message);
      else alert(message);
      return false;
    } finally {
      setSaving(false);
    }
  };

  // Nothing in the app could previously set pending_approval, so the four
  // database gates — completeness, talent DOB, client DOB, and at least one
  // category rate — guarded a transition nothing could trigger.
  //
  // This deliberately does NOT pre-validate. The completeness gate alone checks
  // sixteen fields across three tables; replicating that here would duplicate
  // logic that then drifts. The gates' messages are written for a talent and
  // name exactly what is missing, so we attempt the transition and show what
  // comes back.
  const submitForApproval = async () => {
    if (!talentId) return;
    setSubmitting(true);
    setSubmitError(null);
    try {
      // enforce_talent_trust_fields SILENTLY COERCES a disallowed transition
      // back to the old value rather than raising, so a successful response
      // does not mean the status changed. Read back what was actually stored.
      const { data, error } = await supabase
        .from('profiles_talent')
        .update({ approval_status: 'pending_approval' })
        .eq('id', talentId)
        .select('approval_status')
        .single();

      if (error) { setSubmitError(error.message); return; }

      if (data?.approval_status !== 'pending_approval') {
        setSubmitError('Your profile could not be submitted. Please try again, or email info@en4tainment.com.');
        return;
      }

      setApprovalStatus('pending_approval');
    } catch (e: any) {
      setSubmitError(e?.message ?? 'Could not submit your profile for approval.');
    } finally {
      setSubmitting(false);
    }
  };

  // Takes back the whole pending edit: the field changes, any staged photos,
  // and their Cloudinary assets. One button, not one per field — the edit
  // covers everything at once.
  //
  // This goes through withdraw-talent-edit rather than deleting the row
  // directly. The talent holds the DELETE policy and could do it from here,
  // but a pending avatar or cover has no row at all — its public_id lives
  // only inside proposed — so deleting the edit from the browser would strand
  // that Cloudinary asset permanently.
  const handleWithdraw = async () => {
    if (!window.confirm(
      'Withdraw this change? Your submitted edits and any new photos will be discarded. Your public profile is unaffected.',
    )) return;

    setWithdrawing(true);
    try {
      const { data, error } = await supabase.functions.invoke('withdraw-talent-edit', {
        body: {},
      });
      if (error) {
        let message = error.message;
        try {
          const body = await (error as any).context?.json?.();
          if (body?.error) message = body.error;
        } catch { /* not JSON; keep the generic message */ }
        throw new Error(message);
      }
      if (data?.error) throw new Error(data.error);

      // Reload rather than patching state by hand: the withdraw may have
      // removed staged photos, field changes, or both, and the live values
      // are what the form should show again.
      window.location.reload();
    } catch (e: any) {
      alert(e?.message ?? 'Could not withdraw the change.');
      setWithdrawing(false);
    }
  };

  // Persist public asset metadata. No direct-DB fallback: process-upload is
  // the server-side checkpoint, and a client-side write that fires precisely
  // when that checkpoint rejects an upload is a bypass, not a fallback.
    const persistUpload = async (
    assetType: string,
    publicId: string,
    secureUrl: string,
    bytes: number,
    extra: Record<string, unknown> = {},
  ) => {
    const { data, error } = await supabase.functions.invoke('process-upload', {
      body: {
        asset_type:    assetType,
        public_id:     publicId,
        secure_url:    secureUrl,
        resource_type: 'image',
        bytes,
        ...extra,
      },
    });

    // invoke() reports a non-2xx as `error`, not as `data`, and error.message
    // is only ever "Edge Function returned a non-2xx status code". The message
    // written for the talent is in the unread response body on error.context.
    // Without this, every refusal — awaiting review, file too large — reads to
    // them as a crash.
    if (error) {
      let message = error.message;
      try {
        const body = await (error as any).context?.json?.();
        if (body?.error) message = body.error;
      } catch { /* not JSON; keep the generic message */ }
      throw new Error(message);
    }
    if (data?.error) throw new Error(data.error);

    return data as { pending_review?: boolean; staged?: boolean; slot?: number } | null;
  };
  
  const handleFileUpload = async (
    event: React.ChangeEvent<HTMLInputElement>,
    uploadTarget: 'avatar' | 'cover' | 'feature' | 'nic_front' | 'nic_back',
    featureIndex?: number,
  ) => {
    const file = event.target.files?.[0];
    if (!file || !user) return;

    event.target.value = '';
    setUploadingTarget(uploadTarget === 'feature' ? `feature-${featureIndex}` : uploadTarget);

    try {
      // ── Sensitive: NIC images go to private R2, never Cloudinary ─────────
      if (uploadTarget === 'nic_front' || uploadTarget === 'nic_back') {
        if (!talentId) {
          throw new Error('Please save your profile before uploading identity documents.');
        }

        const assetType = uploadTarget === 'nic_front' ? 'kyc_front' : 'kyc_back';
        const r2 = await uploadToR2({ file, assetType });
        if (!r2.success) throw new Error(r2.error ?? 'Upload failed');

        const idColumn = uploadTarget === 'nic_front'
          ? 'nic_front_public_id'
          : 'nic_back_public_id';

        setKycData((prev: any) => ({
          ...prev,
          [idColumn]: r2.objectKey,
          // Status comes from the server: it decides whether this upload
          // completed the set (both images + NIC number).
          kyc_status: r2.kycStatus ?? prev?.kyc_status ?? 'pending',
        }));

        alert('Identity document uploaded securely.');
        return;
      }

      if (!talentId) throw new Error('Please save your profile before uploading images.');

      // ── Public: Cloudinary ───────────────────────────────────────────────
            if (uploadTarget === 'avatar') {
        const r = await uploadToCloudinary(file, 'en410_avatars');
        const res = await persistUpload('talent_avatar', r.public_id, r.secure_url, r.bytes);
        setAvatarUrl(r.secure_url);
        // On an approved profile this went to review, not to the live row.
        // process-upload refuses the upload outright when an edit already
        // exists, so pending_review here means the edit is exactly this.
        if (res?.pending_review) {
          setPendingEdit({
            status: 'pending',
            proposed: {
              profile_photo_url:       r.secure_url,
              profile_photo_public_id: r.public_id,
            },
          });
        }

      } else if (uploadTarget === 'cover') {
        const r = await uploadToCloudinary(file, 'en410_artist_profile');
        const res = await persistUpload('talent_cover', r.public_id, r.secure_url, r.bytes);
        setCoverUrl(r.secure_url);
        if (res?.pending_review) {
          setPendingEdit({
            status: 'pending',
            proposed: {
              cover_photo_url:       r.secure_url,
              cover_photo_public_id: r.public_id,
            },
          });
        }

      } else if (uploadTarget === 'feature') {
        if (featureIndex === undefined) throw new Error('featureIndex required');

        const approved = approvalStatus === 'approved';

        // Delete the existing photo first ONLY when the profile is not live.
        // On an approved profile that photo is public, and removing it to
        // make room would blank the slot until the replacement is approved —
        // the going-dark outcome this whole feature exists to prevent. The
        // replacement goes to a staging slot instead and the old one stays
        // put until two reviewers approve (migration 20261212053000).
        if (!approved) {
          const existing = features.find((f) => f.sort_order === featureIndex);
          if (existing) {
            const { data: delData, error: delError } = await supabase.functions.invoke(
              'cloudinary-delete',
              { body: { asset_type: 'talent_portfolio', public_id: existing.public_id } },
            );
            if (delError || delData?.error) {
              throw new Error(delData?.error ?? delError?.message ?? 'Could not replace the existing photo');
            }
            setFeatures((prev) => prev.filter((f) => f.sort_order !== featureIndex));
          }
        }

        const r = await uploadToCloudinary(file, 'en410_artist_portfolio');
        const res = await persistUpload('talent_portfolio', r.public_id, r.secure_url, r.bytes, {
          media_type: FEATURE_MEDIA_TYPE,
          sort_order: featureIndex,
        });

        if (res?.staged) {
          // Awaiting review. The live photo in this slot is untouched.
          setStagedFeatures((prev) => [
            ...prev.filter((f) => f.sort_order !== featureIndex),
            { sort_order: featureIndex, public_id: r.public_id, secure_url: r.secure_url },
          ]);
          // process-upload creates the edit slot when there was none. Keep
          // any field changes already sitting in it.
          setPendingEdit((prev) => prev ?? { status: 'pending', proposed: {} });
        } else {
          setFeatures((prev) => [
            ...prev.filter((f) => f.sort_order !== featureIndex),
            { sort_order: featureIndex, public_id: r.public_id, secure_url: r.secure_url },
          ]);
        }
      }
      
      alert('Uploaded successfully!');
    } catch (error: any) {
      console.error('handleFileUpload error:', error);
      alert(`Upload failed: ${error.message}`);
    } finally {
      setUploadingTarget(null);
    }
  };

  const featureUrl = (idx: number) =>
    features.find((f) => f.sort_order === idx)?.secure_url ?? '';

  if (loading) {
    return <div className="flex items-center justify-center h-screen"><Loader2 className="animate-spin" /></div>;
  }

  if (!user) {
    return (
      <div className="flex flex-col items-center justify-center h-screen">
        <p className="text-gray-500">Please sign in to continue.</p>
      </div>
    );
  }

  if (loadFailed) {
    return (
      <Page width="narrow">
        <div role="alert" className="p-8 bg-white shadow-xl rounded-3xl text-center space-y-4">
          <h1 className="text-2xl font-bold">We couldn&apos;t load your profile</h1>
          <p className="text-gray-500">Check your connection and try again. Nothing has been lost.</p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="px-6 py-3 rounded-xl bg-emerald-600 text-white font-semibold hover:bg-emerald-700 transition-colors"
          >
            Try again
          </button>
        </div>
      </Page>
    );
  }

  // Which controls carry the awaiting-review note, and whether the
  // review-tier fields are frozen. A submitted edit cannot be changed
  // (2026-12-10) and there is one slot per talent, so leaving the form
  // editable would let the talent type a change, save, and collect a bare
  // 42501 from the guard with nothing explaining it.
  const pending        = pendingControls(pendingEdit?.proposed ?? null);
  const reviewLocked   = Boolean(pendingEdit);
  // Identity fields are `locked` in D-060 once a profile is approved: a
  // reviewer cannot re-verify them, so they are not editable through the app
  // at all. A genuine legal-name change goes through En4tainment out of band.
  const identityLocked = approvalStatus === 'approved';
  // The NIC on file was checked against a different date of birth, or never
  // checked. The number itself is not kept, so it has to be typed again;
  // trg_require_nic_dob_match refuses the submission until it is.
  const nicNeedsRecheck = Boolean(kycData?.nic_last_four)
    && kycData.nic_checked_dob !== watch('date_of_birth');
  // A pending photo is shown in its tile, with the note under it. The live
  // one is what the public still sees.
  const pendingAvatar  = pendingPhotoUrl(pendingEdit?.proposed ?? null, 'avatar');
  const pendingCover   = pendingPhotoUrl(pendingEdit?.proposed ?? null, 'cover');
  const avatarShown    = pendingAvatar ?? avatarUrl;
  const coverShown     = pendingCover ?? coverUrl;

  const contactNotice = talentId && pendingContact && (
    <ContactChangeNotice
      talentId={talentId}
      change={pendingContact}
      currentMobile={liveContact?.mobile ?? ''}
      onCancelled={() => setPendingContact(null)}
    />
  );

  // Ahead of every other screen: the profile is already hidden, whatever its
  // approval status still says. Fourteen days is what the confirmation email
  // promises (deletion_requested_talent in send-email).
  if (deletionRequestedAt) {
    const eraseBy = new Date(new Date(deletionRequestedAt).getTime() + 14 * 24 * 60 * 60 * 1000)
      .toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Colombo' });
    return (
      <Page width="narrow">
      <div className="p-10 bg-white shadow-xl rounded-3xl text-center space-y-4">
        <Info className="w-12 h-12 text-amber-500 mx-auto" />
        <h1 className="text-3xl font-bold">Deletion requested</h1>
        <p className="text-gray-500">Your profile is hidden from the public, and no new quote requests can reach you. Your personal information will be erased by {eraseBy}.</p>
        <p className="text-gray-500">Changed your mind? Reply to the confirmation email we sent you before that date.</p>
      </div>
      </Page>
    );
  }

  if (approvalStatus === 'approved' && !isEditing) {
    return (
      <Page width="narrow">
      <div className="p-10 bg-white shadow-xl rounded-3xl text-center space-y-4">
        <CheckCircle2 className="w-12 h-12 text-emerald-500 mx-auto" />
        <h1 className="text-3xl font-bold">Your profile is live</h1>
        <p className="text-gray-500">Your talent profile has been approved and is published on the public site.</p>

        {contactNotice}

        {pendingEdit && (
          <div className="text-left bg-amber-50 border border-amber-200 rounded-2xl p-4 space-y-3">
            <p className="text-sm text-amber-900">
              {pendingEdit.status === 'rejected'
                ? 'A change you submitted was not approved. Clear it to make a new one.'
                : 'You have a change awaiting review. Your public profile keeps showing the approved version until two reviewers approve it.'}
            </p>
            {pendingEdit.status === 'rejected' && (
              <p className="text-sm text-amber-900">
                Open your profile to see what the reviewers said.
              </p>
            )}
            <button
              onClick={handleWithdraw}
              disabled={withdrawing}
              className="inline-flex items-center gap-2 px-4 py-2 border border-amber-300 text-amber-900 rounded-full hover:bg-amber-100 transition-colors disabled:opacity-50"
            >
              {withdrawing ? <Loader2 className="animate-spin w-4 h-4" /> : <X className="w-4 h-4" />}
              {withdrawing ? 'Withdrawing...' : 'Withdraw this change'}
            </button>
          </div>
        )}

        <button
          onClick={() => setIsEditing(true)}
          className="inline-flex items-center gap-2 px-6 py-3 bg-emerald-600 text-white rounded-full hover:bg-emerald-700 transition-colors"
        >
          <Edit3 className="w-4 h-4" />
          {pendingEdit ? 'View Details' : 'Edit Details'}
        </button>
      </div>
      </Page>
    );
  }

  if (approvalStatus === 'pending_approval') {
    return (
      <Page width="narrow">
      <div className="p-10 bg-white shadow-xl rounded-3xl text-center space-y-4">
        <Loader2 className="w-12 h-12 text-gray-400 mx-auto" />
        <h1 className="text-3xl font-bold">Under review</h1>
        <p className="text-gray-500">Your profile has been submitted and is awaiting admin approval. We'll email you once it's reviewed.</p>
        {contactNotice}
      </div>
      </Page>
    );
  }

  // After the approved and under-review screens, so it can never appear once a
  // profile has been submitted.
  if (!talentId && !checklistDone) {
    return (
      <Page width="narrow">
        <SignupChecklist
          onContinue={() => { setChecklistDone(true); window.scrollTo(0, 0); }}
        />
      </Page>
    );
  }

  // Steps guide someone filling this in for the first time. An approved
  // performer editing one field is not following them.
  const step = (n: number, title: string) =>
    approvalStatus === 'approved' ? title : `Step ${n}: ${title}`;
  // Uploads and rates hang off the profile row, so there is nothing to attach
  // them to until step 1 has been saved once.
  const needsFirstSave = !talentId;

  return (
    <Page>
      {checklistOpen && (
        <SignupChecklist
          returning
          onContinue={() => { setChecklistOpen(false); window.scrollTo(0, 0); }}
        />
      )}
      {/* Hidden, not unmounted, while the checklist is open: TalentRates keeps
          unsaved rates in its own state, and unmounting would lose them. */}
      <div className={cn('p-8 bg-white shadow-xl rounded-3xl', checklistOpen && 'hidden')}>
      {draftRestored && (
        <div className="mb-6 flex items-start gap-2 rounded-xl bg-amber-50 border border-amber-200 p-3 text-sm text-amber-800">
          <Info className="w-4 h-4 mt-0.5 shrink-0" />
          <span>
            Unsaved changes from your last visit have been restored. Your NIC number
            is not kept in a draft, so re-enter it if you were changing it.
          </span>
        </div>
      )}
      <div className="flex items-center justify-between mb-8">
        <div>
          <h1 className="text-4xl font-bold tracking-tight">Artist Profile</h1>
          <p className="text-gray-500">
            {approvalStatus === 'rejected'
              ? 'Make the changes we asked for, then submit it again.'
              : 'Complete your details to start receiving bookings.'}
          </p>
          {approvalStatus !== 'approved' && (
            <button
              type="button"
              onClick={() => { setChecklistOpen(true); window.scrollTo(0, 0); }}
              className="mt-2 text-sm font-medium text-emerald-700 underline"
            >
              What you need
            </button>
          )}
        </div>
        <button
          onClick={handleSubmit(onSubmit)}
          disabled={saving}
          className="flex items-center gap-2 px-6 py-3 bg-emerald-600 text-white rounded-full hover:bg-emerald-700 transition-colors disabled:opacity-50"
        >
          {saving ? <Loader2 className="animate-spin w-4 h-4" /> : <Save className="w-4 h-4" />}
          {saving ? 'Saving...' : 'Save Profile'}
        </button>
      </div>

      {approvalStatus === 'rejected' && (
        <div className="mb-8 bg-amber-50 border border-amber-200 rounded-2xl p-4 space-y-2 text-sm text-amber-900">
          <p className="font-bold">We couldn&apos;t approve your profile yet</p>
          {REJECTION_SENTENCES[rejection.reason] && <p>{REJECTION_SENTENCES[rejection.reason]}</p>}
          {rejection.note && (
            <p className="whitespace-pre-line break-words border-l-4 border-amber-300 pl-3">{rejection.note}</p>
          )}
          <p>
            {rejection.reason === 'duplicate_account'
              ? 'Reply to the email we sent you and we will help you get back into your original profile.'
              : 'When you have made the changes, press Submit for approval at the bottom of this page.'}
          </p>
        </div>
      )}

      {/* Save stays enabled on purpose. The review-tier fields are locked, but
          contact details are `secure` and rates are `free` in D-060 — neither
          is held up by a pending review, and both still save from here. */}
      {pendingEdit && (
        <div className="mb-8 bg-amber-50 border border-amber-200 rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center gap-3 justify-between">
          <p className="text-sm text-amber-900">
            {pendingEdit.status === 'rejected'
              ? 'A change you submitted was not approved. Clear it to make a new one — your public profile was never affected.'
              : 'You have a change awaiting review. The fields below are locked until two reviewers approve it, and your public profile keeps showing the approved version.'}
          </p>
          <button
            type="button"
            onClick={handleWithdraw}
            disabled={withdrawing}
            className="shrink-0 inline-flex items-center gap-2 px-4 py-2 border border-amber-300 text-amber-900 rounded-full hover:bg-amber-100 transition-colors disabled:opacity-50"
          >
            {withdrawing ? <Loader2 className="animate-spin w-4 h-4" /> : <X className="w-4 h-4" />}
            {withdrawing ? 'Withdrawing...' : 'Withdraw this change'}
          </button>
        </div>
      )}

      {contactNotice && <div className="mb-8">{contactNotice}</div>}

      <form className="space-y-12">
        <section className="space-y-8">
          <h2 className="text-2xl font-bold border-b pb-2">{step(1, 'You and your act')}</h2>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          <div className="space-y-2">
            <label className="text-sm font-medium flex items-center">
              Stage Name<Req />
              <InfoTooltip content="The name displayed publicly on your Web profile. It can be your real name or your artist alias." />
            </label>
            <input {...register('stage_name')} disabled={reviewLocked} className="w-full p-3 rounded-xl border focus:ring-2 focus:ring-emerald-500 outline-none disabled:bg-gray-50 disabled:text-gray-500" placeholder="e.g. The Jazz Cat" />
            <PendingNote show={pending.has('stage_name')} />
            {errors.stage_name && <p className="text-red-500 text-xs">{errors.stage_name.message}</p>}
          </div>
          <div className="space-y-2">
            <label className="text-sm font-medium">Full Name (Account Handler)<Req /></label>
            {/* D-060 `locked`: a reviewer cannot re-verify a legal name, so it
                is not editable through the app once the profile is approved. */}
            <input {...register('full_name')} disabled={identityLocked} className="w-full p-3 rounded-xl border focus:ring-2 focus:ring-emerald-500 outline-none disabled:bg-gray-50 disabled:text-gray-500" />
            {identityLocked && (
              <p className="text-xs text-gray-500">
                Fixed once your profile is verified. Contact En4tainment if it needs to change.
              </p>
            )}
            {errors.full_name && <p className="text-red-500 text-xs">{errors.full_name.message}</p>}
          </div>
          <div className="space-y-2">
            <label className="text-sm font-medium">Email<Req /></label>
            <input {...register('email')} className="w-full p-3 rounded-xl border focus:ring-2 focus:ring-emerald-500 outline-none" />
            {errors.email && <p className="text-red-500 text-xs">{errors.email.message}</p>}
          </div>
          <div className="space-y-2">
            <label className="text-sm font-medium">Mobile Number<Req /></label>
            <input {...register('mobile')} className="w-full p-3 rounded-xl border focus:ring-2 focus:ring-emerald-500 outline-none" />
            {errors.mobile && <p className="text-red-500 text-xs">{errors.mobile.message}</p>}
          </div>
          {approvalStatus !== null && approvalStatus !== 'draft' && (
            <p className="text-xs text-gray-500 md:col-span-2">
              If you change your email or mobile, we'll send a link to your current email to confirm it.
            </p>
          )}
          <div className="space-y-2">
            <label className="text-sm font-medium">Date of Birth<Req /></label>
            <input
              type="date"
              max={eighteenYearsAgo()}
              {...register('date_of_birth')}
              disabled={identityLocked}
              className="w-full p-3 rounded-xl border focus:ring-2 focus:ring-emerald-500 outline-none disabled:bg-gray-50 disabled:text-gray-500"
            />
            <p className="text-xs text-gray-500">
              {identityLocked
                ? 'Fixed once your profile is verified. Contact En4tainment if it needs to change.'
                : 'You must be 18 or over to be listed.'}
            </p>
            {errors.date_of_birth && <p className="text-red-500 text-xs">{errors.date_of_birth.message}</p>}
          </div>
        </div>

        {/* Performance Details */}
                <section className="space-y-6">
          <h3 className="text-lg font-semibold flex items-center">
            Performance Details
            <InfoTooltip content="What clients can expect from your performance — genre, style, and ensemble." />
          </h3>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <div className="space-y-2">
              <label className="text-sm font-medium">Performance Type</label>
              <select {...register('performance_type')} disabled={reviewLocked} className="w-full p-3 rounded-xl border outline-none disabled:bg-gray-50 disabled:text-gray-500">
                <option value="solo">Solo</option>
                <option value="duo">Duo</option>
                <option value="3-piece">3 Piece</option>
                <option value="full band">Full Band</option>
                <option value="dj">DJ</option>
              </select>
              <PendingNote show={pending.has('performance_type')} />
            </div>
            <div className="space-y-2">
              <label className="text-sm font-medium">Ensemble Type<Req /></label>
              <input {...register('ensemble_type')} disabled={reviewLocked} className="w-full p-3 rounded-xl border outline-none disabled:bg-gray-50 disabled:text-gray-500" placeholder="e.g. Guitar x Vocals" />
              <PendingNote show={pending.has('ensemble_type')} />
              {errors.ensemble_type && <p className="text-red-500 text-xs">{errors.ensemble_type.message}</p>}
            </div>

            {/* fieldset rather than a disabled prop: GenrePicker renders its
                own controls, and a disabled fieldset covers them all without
                that component needing to know anything about review. */}
            <fieldset disabled={reviewLocked} className="space-y-2 md:col-span-2 border-0 p-0 m-0 min-w-0">
              <label className="text-sm font-medium">Genres (pick up to 3)</label>
              <GenrePicker
                options={genresList}
                value={watch('genre_ids') as [string, string, string]}
                onChange={(next) =>
                  setValue('genre_ids', next, { shouldDirty: true, shouldValidate: true })
                }
                invalid={!!errors.genre_ids}
              />
              <PendingNote show={pending.has('genre_ids')} />
              {errors.genre_ids && (
                <p className="text-red-500 text-xs">
                  {errors.genre_ids.message ?? 'A primary genre is required.'}
                </p>
              )}
            </fieldset>

            <div className="space-y-2 md:col-span-2">
              <label className="text-sm font-medium">Languages<Req /></label>
              <input {...register('languages')} disabled={reviewLocked} className="w-full p-3 rounded-xl border outline-none disabled:bg-gray-50 disabled:text-gray-500" placeholder="e.g. English, Sinhala, Tamil" />
              <PendingNote show={pending.has('languages')} />
              {errors.languages && <p className="text-red-500 text-xs">{errors.languages.message}</p>}
            </div>
          </div>

          <div className="space-y-2">
            <label className="text-sm font-medium">Short Bio<Req /></label>
            <textarea
              {...register('short_bio')}
              disabled={reviewLocked}
              rows={2}
              maxLength={200}
              className="w-full p-3 rounded-xl border outline-none disabled:bg-gray-50 disabled:text-gray-500"
              placeholder="One or two lines shown on your artist card"
            />
            <PendingNote show={pending.has('short_bio')} />
            <div className="flex justify-between text-xs">
              <span className="text-red-500">{errors.short_bio?.message ?? ''}</span>
              <span className={cn('text-gray-400', (watch('short_bio')?.length ?? 0) > 180 && 'text-amber-600')}>
                {watch('short_bio')?.length ?? 0}/200
              </span>
            </div>
          </div>

          <div className="space-y-2">
            <label className="text-sm font-medium">Bio<Req /></label>
            <textarea {...register('bio')} disabled={reviewLocked} rows={4} className="w-full p-3 rounded-xl border outline-none disabled:bg-gray-50 disabled:text-gray-500" placeholder="Tell us about your musical journey..." />
            <PendingNote show={pending.has('bio')} />
            {errors.bio && <p className="text-red-500 text-xs">{errors.bio.message}</p>}
          </div>
        </section>

        {/* Locations */}
        <section className="space-y-4">
          <h3 className="text-lg font-semibold flex items-center">
            Travel &amp; Locations
            <InfoTooltip content="The areas you're willing to travel to for bookings." />
          </h3>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            {/* fieldset rather than a disabled prop: TownAutocomplete renders
                its own input, and a disabled fieldset disables every control
                inside it without that component needing to know. */}
            <fieldset disabled={reviewLocked} className="space-y-2 border-0 p-0 m-0 min-w-0">
              <label className="text-sm font-medium">Primary Location<Req /></label>
              <TownAutocomplete
                value={watch('primary_location') ?? ''}
                townId={watch('base_town_id') ?? null}
                invalid={!!(errors.base_town_id || errors.primary_location)}
                onChange={(pick, text) => {
                  setValue('primary_location', pick ? pick.label : text, { shouldDirty: true });
                  setValue('base_town_id', pick ? pick.id : null, { shouldDirty: true, shouldValidate: !!pick });
                }}
              />
              <PendingNote show={pending.has('primary_location')} />
              {errors.base_town_id
                ? <p className="text-red-500 text-xs">{errors.base_town_id.message}</p>
                : errors.primary_location && <p className="text-red-500 text-xs">{errors.primary_location.message}</p>}
            </fieldset>
            <div className="space-y-2">
              <label className="text-sm font-medium">Other Locations Willing to Travel</label>
              <div className="grid grid-cols-2 gap-2">
                {[0, 1, 2, 3].map((i) => (
                  <input key={i} {...register(`secondary_locations.${i}` as const)} disabled={reviewLocked} className="w-full p-2 rounded-lg border text-sm disabled:bg-gray-50 disabled:text-gray-500" placeholder={`Location ${i + 1}`} />
                ))}
              </div>
              <PendingNote show={pending.has('secondary_locations')} />
            </div>
          </div>
        </section>

          {needsFirstSave && (
            <button
              type="button"
              onClick={handleSubmit(onSubmit)}
              disabled={saving}
              className="w-full sm:w-auto px-6 py-3 rounded-xl bg-emerald-600 text-white font-semibold hover:bg-emerald-700 transition-colors disabled:opacity-50"
            >
              {saving ? 'Saving...' : 'Save and continue'}
            </button>
          )}
        </section>

        <section className="space-y-8">
          <h2 className="text-2xl font-bold border-b pb-2">{step(2, 'Photos, videos and rates')}</h2>
          {needsFirstSave && (
            <p className="text-sm bg-amber-50 text-amber-800 border border-amber-200 rounded-xl p-3">
              Save step 1 to unlock this part.
            </p>
          )}
          <fieldset disabled={needsFirstSave} className={cn('space-y-8 border-0 p-0 m-0 min-w-0', needsFirstSave && 'opacity-50')}>
          <div className="@container">
          <div className="grid grid-cols-1 @md:grid-cols-[auto_1fr] gap-8 items-start">
            <div className="flex flex-col items-center space-y-4">
              <div className="w-32 h-32 rounded-full bg-gray-100 border-2 border-dashed border-gray-300 flex items-center justify-center overflow-hidden relative group">
                {avatarShown
                  ? <img src={cldImage(avatarShown, 'card')} className="w-full h-full object-cover" alt="Profile" decoding="async" />
                  : <Camera className="text-gray-400" />}
                {/* No upload control while an edit is pending: process-upload
                    refuses it, because folding a photo into a submitted edit
                    would modify it. Better to not offer the action than to
                    offer it and refuse. */}
                {!reviewLocked && (
                  <label className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 flex items-center justify-center cursor-pointer transition-opacity">
                    <input type="file" className="hidden" accept="image/jpeg,image/png,image/webp"
                           onChange={(e) => handleFileUpload(e, 'avatar')} />
                    {uploadingTarget === 'avatar'
                      ? <Loader2 className="text-white w-6 h-6 animate-spin" />
                      : <Upload className="text-white w-6 h-6" />}
                  </label>
                )}
              </div>
              <span className="text-sm font-medium flex items-center">
                Profile Picture<Req />
                <InfoTooltip content="Upload a clear, high-quality photo of yourself, the band, or logo. This will primarily be used in the app." />
              </span>
              <PendingNote show={pending.has('avatar')} />
            </div>

            <div className="flex flex-col items-center space-y-4">
              <div className="w-full max-w-md aspect-[16/9] rounded-2xl bg-gray-100 border-2 border-dashed border-gray-300 flex items-center justify-center overflow-hidden relative group">
                {coverShown
                  ? <img src={cldImage(coverShown, 'gallery')} className="w-full h-full object-cover" alt="Cover" decoding="async" />
                  : <ImageIcon className="text-gray-400" />}
                {!reviewLocked && (
                  <label className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 flex items-center justify-center cursor-pointer transition-opacity">
                    <input type="file" className="hidden" accept="image/jpeg,image/png,image/webp"
                           onChange={(e) => handleFileUpload(e, 'cover')} />
                    {uploadingTarget === 'cover'
                      ? <Loader2 className="text-white w-6 h-6 animate-spin" />
                      : <Upload className="text-white w-6 h-6" />}
                  </label>
                )}
              </div>
              <span className="text-sm font-medium flex items-center">
                Profile Cover Picture<Req />
                <InfoTooltip content="This image appears at the top of your Web profile page. Choose a visually striking photo that showcases your performance style, stage presence, or artistic identity." />
              </span>
              <PendingNote show={pending.has('cover')} />
            </div>
          </div>
          </div>

          {/* Feature Pictures */}
          <div className="space-y-4">
            <h3 className="text-sm font-bold flex items-center">
              Profile Feature Pictures<Req />
              <InfoTooltip content="These images appear on your Web profile page. One is required, but three give a client more of your work to look at. Choose visually striking photos that showcase your performance style, stage presence, or artistic identity." />
            </h3>
            <p className="text-xs text-gray-500">
              At least one is required before you can submit. Three give a client more to look at.
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              {FEATURE_SLOTS.map((idx) => {
                // A replacement waits at a staging slot while the live photo
                // stays public. The tile shows the replacement, with the note
                // saying what the public still sees.
                const stagedPhoto = stagedFeatures.find((f) => f.sort_order === idx);
                const shownUrl    = stagedPhoto?.secure_url ?? featureUrl(idx);
                // A rejected edit occupies the one slot and can never be
                // approved, so process-upload refuses new photos until it is
                // cleared. One replacement per position at a time.
                const slotBlocked = pendingEdit?.status === 'rejected' || Boolean(stagedPhoto);
                return (
                  <div key={idx} className="space-y-1">
                    <div className="h-40 bg-gray-50 rounded-2xl border-2 border-dashed border-gray-200 flex items-center justify-center relative overflow-hidden group">
                      {shownUrl
                        ? <img src={cldImage(shownUrl, 'gallery')} className="w-full h-full object-cover" alt={`Feature ${idx + 1}`} decoding="async" />
                        : <ImageIcon className="text-gray-300 w-8 h-8" />}
                      {!slotBlocked && (
                        <label className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 flex items-center justify-center cursor-pointer transition-opacity">
                          <input type="file" className="hidden" accept="image/jpeg,image/png,image/webp"
                                 onChange={(e) => handleFileUpload(e, 'feature', idx)} />
                          {uploadingTarget === `feature-${idx}`
                            ? <Loader2 className="text-white w-6 h-6 animate-spin" />
                            : <Upload className="text-white w-6 h-6" />}
                        </label>
                      )}
                    </div>
                    <PendingNote show={Boolean(stagedPhoto)} />
                  </div>
                );
              })}
            </div>
          </div>

        {/* Social Links */}
        <section className="space-y-4">
          <h3 className="text-lg font-semibold">Videos</h3>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <div className="space-y-2">
              <label className="text-sm font-medium flex items-center">
                Trailer Video Link<Req />
                <InfoTooltip content="A short video that represents your act. Think of it as your highlight reel." />
              </label>
              <input {...register('trailer_link')} disabled={reviewLocked} className="w-full p-3 rounded-xl border focus:ring-2 focus:ring-emerald-500 outline-none disabled:bg-gray-50 disabled:text-gray-500" placeholder="https://..." />
              <PendingNote show={pending.has('trailer_link')} />
              {errors.trailer_link && <p className="text-red-500 text-xs">{errors.trailer_link.message}</p>}
            </div>
            <div className="space-y-2">
              <label className="text-sm font-medium flex items-center">
                Live Performance Link<Req />
                <InfoTooltip content="A recording or stream of a live performance, so clients can gauge your stage presence." />
              </label>
              <input {...register('live_link')} disabled={reviewLocked} className="w-full p-3 rounded-xl border focus:ring-2 focus:ring-emerald-500 outline-none disabled:bg-gray-50 disabled:text-gray-500" placeholder="https://..." />
              <PendingNote show={pending.has('live_link')} />
              {errors.live_link && <p className="text-red-500 text-xs">{errors.live_link.message}</p>}
            </div>
          </div>
        </section>

        {/* Rates are per event category (D-038) and live in talent_rates, not
            profiles_talent. They save as their own step, so a 30-day cooldown on
            one category cannot block an unrelated profile edit. D-060 puts them
            in `free`, so they stay editable even while an edit is in review. */}
        <section className="space-y-4">
          <h3 className="text-lg font-semibold">Your Rates</h3>
          <TalentRates ref={ratesRef} talentId={talentId} />
        </section>
          </fieldset>
        </section>

        <section className="space-y-6">
          <h2 className="text-2xl font-bold border-b pb-2">{step(3, 'Identity')}</h2>
          {needsFirstSave && (
            <p className="text-sm bg-amber-50 text-amber-800 border border-amber-200 rounded-xl p-3">
              Save step 1 to unlock this part.
            </p>
          )}
          <fieldset disabled={needsFirstSave} className={cn('border-0 p-0 m-0 min-w-0', needsFirstSave && 'opacity-50')}>
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-bold">Identity Verification</h3>
                {kycData?.kyc_status && (
                  <span className={cn(
                    'px-3 py-1 rounded-full text-[10px] font-black uppercase tracking-widest',
                    kycData.kyc_status === 'verified'  ? 'bg-emerald-100 text-emerald-700' :
                    kycData.kyc_status === 'submitted' ? 'bg-blue-100 text-blue-700' :
                    kycData.kyc_status === 'pending'   ? 'bg-yellow-100 text-yellow-700' :
                    'bg-red-100 text-red-700',
                  )}>
                    {kycData.kyc_status}
                  </span>
                )}
              </div>

              {/* PDPA s.11: this must be readable before the NIC is collected.
                  It is a notice, not a consent record. If what it describes
                  changes, change talent-privacy-policy.md in the same PR. */}
              {!identityLocked && (
                <div className="p-4 bg-gray-50 rounded-xl border border-gray-100 space-y-2 text-xs text-gray-600">
                  <p className="font-bold text-gray-900">Why we ask for your NIC</p>
                  <ul className="list-disc pl-4 space-y-1">
                    <li>En4tainment uses it only to confirm who you are and to stop duplicate accounts. It never appears on your profile, and clients never see it.</li>
                    <li>We don&apos;t store your full NIC number. We keep a scrambled version that can&apos;t be read back, plus the last four digits.</li>
                    <li>Your photos go into private storage. Only our verification team can open them, and each time they do is recorded.</li>
                    <li>We keep these details while your account is active, then for as long as our legal record-keeping requires.</li>
                    <li>Our database is hosted in Mumbai, India, and the photos are stored with Cloudflare, so your details are held outside Sri Lanka.</li>
                    <li>You don&apos;t have to provide it, but we can&apos;t approve your profile without it.</li>
                  </ul>
                  <p>To see, correct or delete your details, email privacy@en4tainment.com.</p>
                </div>
              )}
              
              <div className="grid grid-cols-2 gap-4">
                {(['nic_front', 'nic_back'] as const).map((side) => {
                  const label  = side === 'nic_front' ? 'NIC Front' : 'NIC Back';
                  const column = side === 'nic_front' ? 'nic_front_public_id' : 'nic_back_public_id';
                  return (
                    <div key={side} className="space-y-2">
                      <label className="text-sm font-medium flex items-center">
                        {label}<Req />
                        <InfoTooltip content="Stored in private encrypted storage, never publicly accessible, and only viewable by verification staff. Maximum size 5MB." />
                      </label>
                      <div className="h-32 bg-gray-50 rounded-xl border border-dashed flex items-center justify-center relative overflow-hidden">
                        {uploadingTarget === side ? (
                          <Loader2 className="w-8 h-8 text-gray-400 animate-spin" />
                        ) : kycData?.[column] ? (
                          <div className="flex flex-col items-center gap-2">
                            <CheckCircle2 className="w-8 h-8 text-emerald-500" />
                            <span className="text-xs font-medium text-emerald-600">Uploaded</span>
                          </div>
                        ) : (
                          <Upload className="text-gray-300" />
                        )}
                        {/* D-060: the NIC images are `locked` once approved.
                            Replacing one invalidates the verification as
                            surely as changing the number, and an edit review
                            deliberately does no KYC re-check. */}
                        {!identityLocked && (
                          <input
                            type="file"
                            className="absolute inset-0 opacity-0 cursor-pointer"
                            accept="image/jpeg,image/png,image/webp,application/pdf"
                            onChange={(e) => handleFileUpload(e, side)}
                          />
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>

              <div className="space-y-2">
                <label className="text-sm font-medium">National ID Number<Req /></label>
                <input
                  {...register('national_id_number')}
                  disabled={identityLocked}
                  placeholder={kycData?.nic_last_four ? 'Enter a new number to replace' : '200012345678 or 901234567V'}
                  className="w-full p-3 rounded-xl border focus:ring-2 focus:ring-emerald-500 outline-none disabled:bg-gray-50 disabled:text-gray-500"
                />
                {identityLocked ? (
                  <p className="text-xs text-gray-500">
                    On file: •••••••••{kycData?.nic_last_four}. Your identity details
                    are fixed once your profile is verified — contact En4tainment if
                    they need to change.
                  </p>
                ) : nicNeedsRecheck ? (
                  <p className="text-xs text-amber-700">
                    On file: •••••••••{kycData?.nic_last_four}. Enter your NIC number
                    again so we can check it against your date of birth.
                  </p>
                ) : kycData?.nic_last_four ? (
                  <p className="text-xs text-gray-500">
                    On file: •••••••••{kycData.nic_last_four} — leave blank to keep it unchanged.
                  </p>
                ) : (
                  <p className="text-xs text-gray-500">
                    Required. Your NIC number is hashed on our servers and never
                    stored in full.
                  </p>
                )}
                {errors.national_id_number && (
                  <p className="text-red-500 text-xs">{errors.national_id_number.message}</p>
                )}
              </div>
            </div>
          </fieldset>
          {!needsFirstSave && approvalStatus !== 'approved' && (
            <button
              type="button"
              onClick={handleSubmit(onSubmit)}
              disabled={saving}
              className="w-full sm:w-auto px-6 py-3 rounded-xl bg-emerald-600 text-white font-semibold hover:bg-emerald-700 transition-colors disabled:opacity-50"
            >
              {saving ? 'Saving...' : 'Save profile'}
            </button>
          )}
        </section>

        {/* Nothing in the app could previously set pending_approval, so the four
            database gates guarded a transition nothing could trigger. This is
            the handle on that door. */}
        {(approvalStatus === 'draft' || approvalStatus === 'rejected') && (
          <section className="space-y-3 border-t pt-6">
            <h2 className="text-xl font-semibold">Ready to be listed?</h2>
            <p className="text-sm text-gray-600">
              This saves your profile and sends it to our team for review. You
              won&apos;t be able to edit it while it&apos;s being reviewed.
            </p>
            {submitError && (
              <div className="bg-red-50 border border-red-200 text-red-700 rounded-xl p-4 text-sm" role="alert">
                {submitError}
              </div>
            )}
            <button
              type="button"
              onClick={handleSubmit(
                (values) => requestSave(values, 'submit'),
                () => setSubmitError('Some details above need fixing first. Look for the messages in red.'),
              )}
              disabled={submitting || saving}
              className="w-full sm:w-auto px-6 py-3 rounded-xl bg-emerald-600 text-white font-semibold disabled:opacity-50"
            >
              {submitting || saving ? 'Submitting…' : 'Submit for approval'}
            </button>
          </section>
        )}
      </form>

      <TermsDialog
        open={showAgreement}
        title="Artist Agreement"
        intro="Please review and accept to continue"
        acceptLabel="I Agree & Save"
        cancelLabel="Cancel"
        busy={saving}
        error={agreementError}
        onAccept={handleAgreement}
        onCancel={() => setShowAgreement(false)}
      />
    </div>
    </Page>
  );
}
