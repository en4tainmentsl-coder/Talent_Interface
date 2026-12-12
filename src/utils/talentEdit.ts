// ═══════════════════════════════════════════════════════════════════════════
// talentEdit — the review-tier split, in one place
//
// D-060 says the decision register is the authority and that ProfileEditor's
// split must be DERIVED from it rather than maintained separately. The
// database side reads the list out of zx_guard_talent_review_tier's arguments
// at runtime (talent_review_tier_columns). The browser cannot, so this file is
// the one place the form's copy lives. If a field moves tier in D-060, it
// moves here, in the same PR as the migration.
//
// The seventeen columns below are the review tier MINUS the four photo
// columns, which no form field writes — process-upload owns those.
// full_name and date_of_birth are `locked`, not review: not editable at all
// once a profile is approved, so they are not in the map.
// email and mobile are `secure` and live on talent_contact; they save through
// their own path and are untouched by any of this.
//
// EVERY INPUT FIELD IS OPTIONAL AND ARRAYS ARE READ DEFENSIVELY. The form's
// values come from a Zod schema that infers several fields as optional and
// genre_ids as a loose tuple carrying `unknown`. A diff that mistook a
// missing or oddly typed slot for a change would put a pointless edit into
// review and freeze the form for days, so normalisation happens here, on both
// sides of the diff.
// ═══════════════════════════════════════════════════════════════════════════

/** What this module accepts: the form's values, however loosely Zod types them. */
export interface ReviewFormValues {
  stage_name?:          string;
  trailer_link?:        string;
  live_link?:           string;
  primary_location?:    string;
  base_town_id?:        number | null;
  secondary_locations?: readonly unknown[];
  languages?:           string;
  performance_type?:    string;
  ensemble_type?:       string;
  genre_ids?:           readonly unknown[];
  short_bio?:           string;
  bio?:                 string;
}

/** What this module hands back: concrete values the form can be reset with. */
export interface ShownFormValues {
  stage_name:          string;
  trailer_link:        string;
  live_link:           string;
  primary_location:    string;
  base_town_id:        number | null;
  secondary_locations: string[];
  languages:           string;
  performance_type:    string;
  ensemble_type:       string;
  genre_ids:           string[];
  short_bio:           string;
  bio:                 string;
}

export type ProposedColumns = Record<string, unknown>;

/** Columns the talent cannot change at all once approved (D-060 `locked`). */
export const LOCKED_FIELDS = ['full_name', 'date_of_birth'] as const;

/** One array slot as a string, whatever the declared element type. */
const at = (arr: readonly unknown[] | undefined, i: number): string =>
  typeof arr?.[i] === 'string' ? (arr[i] as string) : '';

// Deliberately the same normalisation the direct save uses ('' becomes null
// for nullable columns). Both sides of the diff go through this function, so
// an empty optional field cannot read as a change on every save.
export function toReviewColumns(v: ReviewFormValues): ProposedColumns {
  return {
    stage_name:                 v.stage_name ?? '',
    url_trailer_video:          v.trailer_link || null,
    url_live_performance_video: v.live_link || null,
    primary_location:           v.primary_location ?? '',
    base_town_id:               v.base_town_id ?? null,
    optional_location_1:        at(v.secondary_locations, 0) || null,
    optional_location_2:        at(v.secondary_locations, 1) || null,
    optional_location_3:        at(v.secondary_locations, 2) || null,
    optional_location_4:        at(v.secondary_locations, 3) || null,
    languages:                  v.languages ?? '',
    type_of_performer:          v.performance_type ?? '',
    type_of_ensemble:           v.ensemble_type ?? '',
    primary_genre_id:           at(v.genre_ids, 0),
    secondary_genre_id:         at(v.genre_ids, 1) || null,
    tertiary_genre_id:          at(v.genre_ids, 2) || null,
    short_bio:                  v.short_bio ?? '',
    bio:                        v.bio ?? '',
  };
}

/** Only the columns that actually changed. An empty result means no edit. */
export function diffReviewColumns(
  live: ReviewFormValues,
  next: ReviewFormValues,
): ProposedColumns {
  const a = toReviewColumns(live);
  const b = toReviewColumns(next);
  const changed: ProposedColumns = {};
  for (const key of Object.keys(b)) {
    if (a[key] !== b[key]) changed[key] = b[key];
  }
  return changed;
}

// ── Which form control a pending column belongs under ─────────────────────
// Several columns share one control: the four optional locations are one
// block, the three genres are one picker, and each photo has a url and a
// public_id. The note appears once per control, not once per column.
const COLUMN_TO_CONTROL: Record<string, string> = {
  stage_name:                 'stage_name',
  url_trailer_video:          'trailer_link',
  url_live_performance_video: 'live_link',
  primary_location:           'primary_location',
  base_town_id:               'primary_location',
  optional_location_1:        'secondary_locations',
  optional_location_2:        'secondary_locations',
  optional_location_3:        'secondary_locations',
  optional_location_4:        'secondary_locations',
  languages:                  'languages',
  type_of_performer:          'performance_type',
  type_of_ensemble:           'ensemble_type',
  primary_genre_id:           'genre_ids',
  secondary_genre_id:         'genre_ids',
  tertiary_genre_id:          'genre_ids',
  short_bio:                  'short_bio',
  bio:                        'bio',
  profile_photo_url:          'avatar',
  profile_photo_public_id:    'avatar',
  cover_photo_url:            'cover',
  cover_photo_public_id:      'cover',
};

/** Controls that should carry the awaiting-review note. */
export function pendingControls(proposed: ProposedColumns | null): Set<string> {
  const controls = new Set<string>();
  if (!proposed) return controls;
  for (const column of Object.keys(proposed)) {
    const control = COLUMN_TO_CONTROL[column];
    if (control) controls.add(control);
  }
  return controls;
}

// Overlays the submitted values onto what loaded from profiles_talent, so a
// field shows what the talent sent rather than what is still live. Without
// this, an edited bio reappears as the old text under an "awaiting review"
// note, which reads as though the edit was lost.
export function applyProposed(
  values: ReviewFormValues,
  proposed: ProposedColumns | null,
): ShownFormValues {
  const has = (key: string) => Boolean(proposed) && key in (proposed as ProposedColumns);
  const str = (key: string, fallback: string) =>
    proposed && typeof proposed[key] === 'string' ? (proposed[key] as string) : fallback;

  const locations = [0, 1, 2, 3].map((i) => {
    const col = `optional_location_${i + 1}`;
    return has(col) ? str(col, '') : at(values.secondary_locations, i);
  });

  const genreCols = ['primary_genre_id', 'secondary_genre_id', 'tertiary_genre_id'];
  const genres = genreCols.map((col, i) =>
    has(col) ? str(col, '') : at(values.genre_ids, i));

  let baseTownId = values.base_town_id ?? null;
  if (has('base_town_id')) {
    const raw = (proposed as ProposedColumns).base_town_id;
    baseTownId = typeof raw === 'number' ? raw : null;
  }

  return {
    stage_name:       str('stage_name', values.stage_name ?? ''),
    trailer_link:     has('url_trailer_video')
                        ? str('url_trailer_video', '')
                        : (values.trailer_link ?? ''),
    live_link:        has('url_live_performance_video')
                        ? str('url_live_performance_video', '')
                        : (values.live_link ?? ''),
    primary_location: str('primary_location', values.primary_location ?? ''),
    base_town_id:     baseTownId,
    secondary_locations: locations,
    languages:        str('languages', values.languages ?? ''),
    performance_type: str('type_of_performer', values.performance_type ?? 'solo'),
    ensemble_type:    str('type_of_ensemble', values.ensemble_type ?? ''),
    genre_ids:        genres,
    short_bio:        str('short_bio', values.short_bio ?? ''),
    bio:              str('bio', values.bio ?? ''),
  };
}

/** The pending photo URL for a control, if the edit carries one. */
export function pendingPhotoUrl(
  proposed: ProposedColumns | null,
  which: 'avatar' | 'cover',
): string | null {
  if (!proposed) return null;
  const key = which === 'avatar' ? 'profile_photo_url' : 'cover_photo_url';
  const value = proposed[key];
  return typeof value === 'string' && value.length > 0 ? value : null;
}
