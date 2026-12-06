# En410 — Layout robustness

Date: 2026-12-06
Status: approved 2026-12-06
Repo: Talent_Interface

## Intent

Layout must hold its shape when the window changes size and when the content
inside it grows.

Two visible symptoms prompted this: the Artist Terms page reads as an
undifferentiated wall of text, and the Dashboard stat cards let their text
escape the box as the window narrows. Both are instances of one cause —
layout decisions are made against the browser width and against today's
content length, and neither is the real constraint. The real constraints are
the width of the column the content actually sits in (browser width minus a
288px sidebar) and the longest value the content can legitimately reach.

## Goals

1. Artist Terms reads as a structured document: sections visibly distinct,
   a comfortable line length, deliberate space between points.
2. No text leaves its container at any width from 360px up, with realistic
   maximum content — `LKR 1,234,567.89`, not `LKR 0.00`.
3. The rule survives the next change. Adding a card or a page later must not
   reintroduce either fault.

## Non-goals

- A new visual identity. En410 keeps its colours, type and character.
- Converting all nine card grids. Dashboard's is converted; the rest follow
  as they are touched.
- Any change to the wording or meaning of the legal text.

## Anti-goals

Things that would make this a failure even if it technically worked:

- The five pages not under repair looking worse afterwards than they do now.
- A dependency or abstraction a future session has to fight or work around.
- A formatting pass that disturbs the legal text's meaning or its review state.

## Constraints

- Tailwind 4.3.5 — container queries are in core, so the central mechanism
  needs no new dependency.
- Two live bookings on production; no staging environment.
- Verification happens on `talent-interface.en4tainment-sl.workers.dev`.
  `app.en4tainment.com` has a service worker that has twice served a
  weeks-old shell and hidden new work.
- Mobile baseline is a Galaxy A51 at 360px over 4G.
- Build time comes in 45-minute weekday blocks and 6-hour weekend blocks.

## Approaches considered

**A — Patch the two pages.** Remove the double padding, truncate the stat
labels, install `@tailwindcss/typography`, space out the terms. About two
hours. Rejected: the other seven grids keep the same fault and the next card
anyone adds brings it back, because nothing structural prevents it.

**B — Three small primitives, applied to Dashboard and Terms now, with the
rest converted as they are touched.** About five to six hours. **Chosen.**
It is the only option that answers all three goals; goal 3 in particular
becomes structural rather than something each future session must remember.

**C — Same primitives, all nine grids and all seven pages converted now.**
Twelve to fourteen hours. Rejected: it spends a full week editing six pages
that are not currently causing problems, against a production database with
live bookings and no staging.

**Dropped before comparison:** a full visual rework with new tokens and a
component library. The brief is that things must hold together, not that
they must look different, and En410's appearance is not what is failing.

## Design

### 1. `<Page>` — one owner for page geometry

New: `src/components/Page.tsx`. Owns max-width and page padding, nothing else.

```
<Page width="narrow" | "default" | "wide">
```
mapping to `max-w-2xl` / `max-w-4xl` / `max-w-6xl`.

Padding: `px-4 py-6` at base, `px-8 py-10` from `md` up. `App.tsx` drops
`p-4 md:p-8` from its route wrapper, so padding is defined in exactly one
place and the current 128px double-pad at `md` becomes impossible.

`<Page>` deliberately does **not** impose vertical rhythm between blocks.
Pages keep their own `space-y-*` on an inner div, because they legitimately
differ and forcing them to agree is a redesign this is not.

**All seven pages adopt it in this change, not two.** This is forced, not
scope creep: `Settings.tsx` has no padding of its own and `QuoteRequests.tsx`
uses `p-0 md:p-4`, so both rely on the shell padding and would break the
moment it is removed. The conversion is a one-line container swap per page,
not a redesign of any of them.

Current state being replaced — five different patterns across seven pages:

| Page | Container today |
|---|---|
| Dashboard | `max-w-6xl mx-auto p-4 md:p-8 space-y-8` |
| Agreement | `max-w-4xl mx-auto p-8 space-y-8` |
| Contracts | `max-w-6xl mx-auto p-8 space-y-8` |
| BookingManager | `max-w-6xl mx-auto p-4 md:p-8` |
| QuoteRequests | `max-w-4xl mx-auto p-0 md:p-4 space-y-6` |
| Settings | `max-w-2xl mx-auto space-y-6` (no padding) |
| ProfileEditor | `max-w-4xl mx-auto p-8 bg-white shadow-xl rounded-3xl my-10` |

ProfileEditor is the exception worth naming: its container is a card, not a
page container. It keeps its card chrome and inner `p-8`; `<Page>` supplies
the page padding and the card's `my-10` is removed.

### 2. Container queries on the stat grid

The grid wrapper gets `@container`; column count responds to the grid's own
width rather than the browser's:

```
grid-cols-1  @md:grid-cols-2  @4xl:grid-cols-4
```

Four across only when the grid itself is at least 896px, which guarantees
each card roughly 206px rather than today's ~110px. Today `lg:grid-cols-4`
fires at a 1024px browser, where the sidebar has already taken 288px.

### 3. `<StatCard>` — a card built to degrade

New: `src/components/StatCard.tsx`, replacing four hand-built blocks in
`Dashboard.tsx`.

- Icon container is `shrink-0`.
- **The all-caps corner label is removed.** It is the element that overflows
  onto the icon, and it duplicates the caption directly beneath it —
  "UPCOMING" above "Confirmed events". Removing it resolves the collision at
  source rather than truncating around it, and leaves the card as icon,
  value, caption. This is the one visible design change in this work.
- The value scales with the card rather than sitting at a fixed `text-4xl`.
  Each card carries its own `@container`, and the value is sized with
  `clamp()` against container-inline units, so `LKR 1,234,567.89` shrinks to
  fit instead of overflowing.
- `tabular-nums` on the value, so figures do not jitter as they load.

### 4. Legal document styles

The classes on both markdown render sites — `prose prose-slate
markdown-body` — do nothing. `@tailwindcss/typography` is not installed and
`markdown-body` is not defined anywhere in the stylesheet. Tailwind's
preflight then strips headings back to body size, which is why the page
renders flat.

A scoped `.legal-doc` stylesheet is written instead of adding the plugin:
the plugin is built for blog posts, and a contract wants a measure,
numbered-section rhythm and definition spacing that would be overridden
anyway. Roughly 40 lines.

- Content measure of about 68 characters. Today's Agreement page runs to
  roughly 115, which is a large part of why it reads as a wall.
- Section headings carry asymmetric margin — generous above, tight below —
  so a heading binds visually to the text it introduces. This is the
  "spaced out" that was asked for; uniform spacing cannot produce hierarchy.
- Defined styles for sub-headings, paragraphs, lists, emphasis, block
  quotes and links.

Applied at **both** render sites. The same terms markdown is also rendered
inside ProfileEditor's acceptance modal (`ProfileEditor.tsx:978`), which an
artist must scroll to the bottom of before they can continue — currently the
same undifferentiated text, in a gating flow.

### 5. Real headings in `talent-terms.md`

Every section title in the source is `**1. Acceptance of Terms**` — a bold
paragraph. The file contains zero markdown headings, so there is no
hierarchy for any stylesheet to act on. Roughly 20 titles become `## …`,
and the change-log entries likewise.

Formatting only. No wording changes.

### 6. The internal draft notice stops rendering to artists

The file opens with a blockquote addressed to developers — "change it in the
same PR", "See `../README.md` rule 2", with links to repo files. It is
currently rendered at the top of the Artist Terms page.

At render time, the content above the first `---` separator is dropped. The
note stays in the file, where the repo rule requires it, and leaves the
artist's screen. The amber banner at the foot of the page remains as the
user-facing draft notice.

### 7. The Dashboard rating stops being invented

`stats.starRating` is initialised to `4.8` and never fetched, so an artist
with no completed bookings is shown an average rating. It is read from
`talent_stats` instead, and renders "No ratings yet" when the count is zero.

In scope because the card it sits in is being rebuilt, and shipping a
rebuilt card that still displays a fabricated number is not defensible.
The live readability of `talent_stats` from a talent session is verified
before this is built, not assumed.

## Explicitly deferred

- A contents list at the top of Artist Terms. Genuinely useful for a 17KB
  contract and cheap once headings exist, but it is navigation, not spacing,
  and it is not what was asked for.
- The remaining eight card grids in BookingManager and ProfileEditor.
- The same treatment for `talent-privacy-policy.md`, which has no page yet.

## Calls made while writing this

- No document version bump in `user_consents` for the heading change. It is
  formatting only, and nothing has been consented to — the text is still
  pre-lawyer-review and the test rows were deleted.
- `<Page>` does not own vertical rhythm.
- ProfileEditor keeps its card chrome.
- `.legal-doc` over `@tailwindcss/typography`.

## Left to the builder

Exact padding step values, the clamp bounds on the stat value, and whether
Settings takes `narrow` or `default`.

## Verification

1. `npm run lint` (`tsc --noEmit`) and `vite build` both clean.
2. All seven pages at 360, 768, 1024, 1280 and 1440 — checking for padding
   regressions on the five not being repaired.
3. A deliberate long-value test: render `LKR 1,234,567.89` in the earnings
   card and confirm containment at every width before reverting.
4. Artist Terms read end to end, and the ProfileEditor acceptance modal
   scrolled to the bottom.
5. On `talent-interface.en4tainment-sl.workers.dev`, not `app.en4tainment.com`.

## Risk

Seven files get a container swap in one change. The swap is mechanical and
only Dashboard and Agreement change behaviour, but the five untouched pages
are the regression surface — hence check 2 above.
