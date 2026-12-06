# En410 Layout Robustness Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Page layout holds its shape at every viewport from 360px up and at
realistic maximum content length, and the rule becomes structural rather than
a convention each future change must remember.

**Architecture:** Page geometry moves into one `<Page>` component so padding
is defined once. Card grids switch from viewport breakpoints to container
queries, so a card responds to the column it sits in rather than to the
browser width minus a 288px sidebar. The stat card is rebuilt to degrade:
its value sizes by content length and may wrap, and the all-caps corner label
that currently collides with the icon is removed. The legal markdown gets
real headings and a scoped stylesheet, replacing three class names that do
nothing.

**Tech Stack:** React 19, Tailwind 4.3.5 (container queries in core — no new
dependency), react-markdown 10, Vite 8, TypeScript 5.8.

**Spec:** `docs/superpowers/specs/2026-12-06-en410-layout-robustness-design.md`

## Global Constraints

- **No new npm dependency.** Container queries are core Tailwind 4.3.5;
  `@tailwindcss/typography` is deliberately not added.
- **No automated tests exist in this repo.** No test runner is in
  `package.json`. Every task gates on `npm run lint` (`tsc --noEmit`),
  `npm run build`, and the named visual checks in that task. Do not add a
  test framework as part of this work.
- **Verification host is `talent-interface.en4tainment-sl.workers.dev`**,
  never `app.en4tainment.com` — the latter has a service worker that has
  twice served a weeks-old shell.
- **Widths to check:** 360, 768, 1024, 1280, 1440.
- **No change to the wording or meaning of any legal text.** Markdown
  formatting only.
- **Branch and PR per task group**, matching the repo's existing flow.
- Money renders as `LKR` with thousand separators and 2 decimals.
- Sri Lankan English in any user-facing copy.

## Review Focus

Failure modes the design implies that no task's happy path exercises. Each
has its check folded into the task that owns the code.

1. **A talent whose `talent_stats` row does not exist** (never rated) must
   render "No ratings yet", not `0` or `—`. Task 4.
2. **`talent-terms.md` with no `---` separator** — if the internal notice is
   ever deleted from the file, the strip logic must render the whole document
   rather than blanking it. Task 2.
3. **A null or absent `amount` on a payout row** must not render `LKR NaN`
   in the earnings total. Task 4.
4. **360px viewport** — the five pages not being repaired must not lose their
   margins when the shell padding is removed. Task 1.
5. **A seven-figure payout** must stay inside the earnings card at the
   narrowest width the grid permits. Task 3.

---

### Task 1: `<Page>` — one owner for page geometry

Atomic by necessity: `Settings.tsx` has no padding of its own and
`QuoteRequests.tsx` uses `p-0 md:p-4`, so both break the moment the shell
padding is removed. All seven pages convert together.

**Files:**
- Create: `src/components/Page.tsx`
- Modify: `src/App.tsx` — route wrapper, currently `<div className="p-4 md:p-8">`
- Modify: `src/components/Dashboard.tsx:79`
- Modify: `src/components/Agreement.tsx:8`
- Modify: `src/components/Contracts.tsx:35`
- Modify: `src/components/BookingManager.tsx:157`
- Modify: `src/components/QuoteRequests.tsx:316`
- Modify: `src/components/Settings.tsx:134`
- Modify: `src/components/ProfileEditor.tsx:588`

**Interfaces:**
- Consumes: nothing.
- Produces: `export default function Page({ width, className, children }: { width?: 'narrow' | 'default' | 'wide'; className?: string; children: React.ReactNode })`.
  `width` defaults to `'default'`. Mapping: `narrow` → `max-w-2xl`,
  `default` → `max-w-4xl`, `wide` → `max-w-6xl`. Padding is
  `px-4 py-6 md:px-8 md:py-10`, plus `mx-auto`. Task 3 renders inside it.

- [ ] **Step 1: Create `src/components/Page.tsx`**

Single element: a `div` with `mx-auto`, the width class for `width`, the
padding above, and `className` merged last via the repo's existing `cn`
helper from `src/utils.ts` so callers can extend without fighting
specificity. It applies no `space-y-*` — pages keep their own vertical
rhythm on an inner element.

- [ ] **Step 2: Remove the shell padding in `src/App.tsx`**

The route wrapper `<div className="p-4 md:p-8">` becomes a bare
`<div>`. Leave `<AnimatePresence>` and `<Suspense>` inside it untouched.

- [ ] **Step 3: Convert all seven page containers**

Replace each outer container with `<Page>`, preserving each page's existing
`space-y-*` on an inner `div`. Widths: Dashboard `wide`, Agreement
`default`, Contracts `wide`, BookingManager `wide`, QuoteRequests
`default`, Settings `narrow`, ProfileEditor `default`.

ProfileEditor is the exception: its container is a card, not a page
container. Wrap the existing card in `<Page width="default">`, keep the
card's `bg-white shadow-xl rounded-3xl p-8`, and delete its `my-10` and
`max-w-4xl mx-auto` (now owned by `Page`).

- [ ] **Step 4: Verify the build**

Run: `npm run lint && npm run build`
Expected: both clean, no TypeScript errors.

- [ ] **Step 5: Visual check — the regression surface**

Covers Review Focus 4. On the dev server, visit all seven pages at 360 and
1280. Expected: every page has visible left and right margin at both widths;
none is flush to the edge; none has the doubled ~128px inset it has today at
1280. Settings and QuoteRequests are the two at risk — check those first.

- [ ] **Step 6: Commit**

```bash
git add src/components/Page.tsx src/App.tsx src/components/*.tsx
git commit -m "refactor: single Page component owns page width and padding"
```

---

### Task 2: Legal document rendering

**Files:**
- Create: `src/styles/legal.css`
- Modify: `src/index.css` — add `@import "./styles/legal.css";`
- Modify: `docs/legal/talent-terms.md` — headings only
- Modify: `src/components/Agreement.tsx:20`
- Modify: `src/components/ProfileEditor.tsx:978-980`

**Interfaces:**
- Consumes: `<Page>` from Task 1 (Agreement already converted).
- Produces: a `.legal-doc` class, and
  `export function stripInternalNotice(md: string): string` in
  `src/utils.ts`.

- [ ] **Step 1: Promote section titles to real headings in `docs/legal/talent-terms.md`**

Every numbered section title is currently a bold paragraph —
`**1. Acceptance of Terms**` becomes `## 1. Acceptance of Terms`. Roughly
20 of them, plus the `**Change Log — ...**` entries. Change nothing else:
no wording, no ordering, no punctuation inside the titles.

- [ ] **Step 2: Add `stripInternalNotice` to `src/utils.ts`**

`stripInternalNotice(md: string): string` returns everything after the first
line that is exactly `---`, trimmed. **If no such line exists it returns `md`
unchanged** — covers Review Focus 2, so deleting the notice from the file
later cannot blank the page.

- [ ] **Step 3: Write `src/styles/legal.css`**

Styles scoped under `.legal-doc`, roughly 40 lines, no Tailwind utilities:

- Container: `max-width: 68ch`.
- `h2`: larger and heavier than body, `margin-top` generous (around `2.5rem`),
  `margin-bottom` tight (around `0.5rem`). The asymmetry is the point — it
  binds a heading to the text below it and is what produces the requested
  spacing. Add a hairline `border-top` above `h2` to separate sections.
- `h3`: same asymmetry, smaller step.
- `p`: `line-height: 1.65`, `margin-bottom: 1rem`.
- `ul`, `ol`: real markers, indent, and spacing between items.
- `strong`, `em`, `blockquote`, `a` (underlined), `hr`.
- Colors come from the existing gray scale already in use; introduce none.

- [ ] **Step 4: Swap the dead classes at both render sites**

`Agreement.tsx:20` — `prose prose-slate max-w-none markdown-body` becomes
`legal-doc`, and the markdown passes through `stripInternalNotice`.
`ProfileEditor.tsx:978-980` — remove `prose prose-slate max-w-none` from the
scroll container, and the inner `markdown-body` div becomes `legal-doc`,
with the same `stripInternalNotice` call. Keep the scroll container's
`flex-1 overflow-y-auto p-8 scroll-smooth` and the scroll-to-accept logic
untouched.

- [ ] **Step 5: Verify the build**

Run: `npm run lint && npm run build`
Expected: both clean.

- [ ] **Step 6: Visual check — the document reads as a document**

On `/agreement`: numbered sections are visibly larger and heavier than body
text with clear space above each; the developer blockquote about PRs and
`README.md` is gone from the top; the amber draft banner at the foot
remains; line length is noticeably shorter than before. Then open
ProfileEditor's Artist Agreement modal and scroll it to the bottom —
same treatment, and the "Scroll to bottom to accept" behaviour still works.

- [ ] **Step 7: Commit**

```bash
git add src/styles/legal.css src/index.css src/utils.ts docs/legal/talent-terms.md src/components/Agreement.tsx src/components/ProfileEditor.tsx
git commit -m "feat: legal documents render with real headings and scoped styles"
```

---

### Task 3: `<StatCard>` and container-queried grid

**Files:**
- Create: `src/components/StatCard.tsx`
- Modify: `src/components/Dashboard.tsx:86-138` — the four hand-built blocks
- Modify: `src/components/Dashboard.tsx:175-193` — delete the unused
  `CheckCircle` function (dead code, nothing imports or calls it)

**Interfaces:**
- Consumes: `<Page>` from Task 1.
- Produces: `export default function StatCard({ icon, value, caption, tone }: { icon: React.ReactNode; value: string; caption: string; tone: 'dark' | 'accent' | 'plain' })`.
  `tone` maps to the three existing looks: `dark` → `bg-black text-white`,
  `accent` → `bg-emerald-500 text-white`, `plain` → `bg-white border`.
  `value` is a **string**, already formatted by the caller — Task 4 passes
  `"No ratings yet"` through it.

- [ ] **Step 1: Create `src/components/StatCard.tsx`**

Layout is icon, then value, then caption, stacked — no corner label. The
icon container is `shrink-0`.

The value's type size is chosen by content length, not by viewport, via a
local helper `valueSize(v: string): string` returning a Tailwind class:
`≤4 → text-4xl`, `≤8 → text-3xl`, `≤13 → text-2xl`, else `text-xl`. So `0`
and `4.8` stay at today's size and `LKR 1,234,567.89` steps down. The value
element also carries `tabular-nums`, `break-words` and `min-w-0`, so even a
value longer than the steps anticipate wraps inside the card instead of
escaping it.

Card padding is `p-5 md:p-6` — down from today's `p-8`, which consumed 64px
of a card that can be 206px wide.

- [ ] **Step 2: Convert the Dashboard grid to container queries**

Wrap the stats grid in `<div className="@container">`. The grid itself
becomes:

```
grid grid-cols-1 @md:grid-cols-2 @4xl:grid-cols-4 gap-4 @md:gap-6
```

Replacing `grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6`. Four across now
requires the grid to be 896px wide rather than the browser to be 1024px,
which guarantees each card about 206px instead of today's ~110px.

- [ ] **Step 3: Replace the four blocks with `<StatCard>`**

Upcoming (`tone="dark"`, Clock, `String(stats.upcomingGigs)`, "Confirmed
events"); Completed (`tone="accent"`, CheckCircle2, "Delivered"); Earnings
(`tone="plain"`, DollarSign, `formatCurrency(stats.totalEarnings)`, "Total
payouts"); Rating (`tone="plain"`, Star, `String(stats.starRating)`, "Avg
feedback") — the rating's value is replaced in Task 4.

- [ ] **Step 4: Verify the build**

Run: `npm run lint && npm run build`
Expected: both clean. Removing the dead `CheckCircle` must not break an
import — confirm nothing references it.

- [ ] **Step 5: Visual check — containment under realistic content**

Covers Review Focus 5. Temporarily hardcode `totalEarnings` to `1234567.89`.
At 360, 768, 1024, 1280 and 1440: no text crosses a card edge, nothing
overlaps the icon, the number is fully readable at every width, and the grid
goes 1 → 2 → 4 columns at sensible points rather than cramming 4 in at
1024. Revert the hardcoded value before committing.

- [ ] **Step 6: Commit**

```bash
git add src/components/StatCard.tsx src/components/Dashboard.tsx
git commit -m "feat: stat cards size to their container and their content"
```

---

### Task 4: The Dashboard rating stops being invented

`stats.starRating` is initialised to `4.8` and never fetched, so an artist
with zero completed bookings is shown an average rating.

**Files:**
- Modify: `src/components/Dashboard.tsx:10-15` — initial state
- Modify: `src/components/Dashboard.tsx:60-71` — the fetch
- Modify: `src/components/Dashboard.tsx` — the rating `<StatCard>`

**Interfaces:**
- Consumes: `<StatCard>` from Task 3, whose `value` is a string.

- [ ] **Step 1: Verify `talent_stats` live before writing any code**

Confirm against the live schema, not from documentation: that `talent_stats`
exists, that it carries `rating_average` and `rating_count`, and that it is
readable from an authenticated **talent** session (it is known to be read by
Audience; that is not proof it is readable here). If it is not readable from
a talent session, stop and report — the remaining steps depend on it.

- [ ] **Step 2: Change the initial state**

`starRating: 4.8` becomes `rating: null as { average: number; count: number } | null`.
No fabricated default.

- [ ] **Step 3: Fetch the real figure**

Add a `talent_stats` select on `talent_id` to the existing fetch, using
`maybeSingle()` so a missing row is `null` rather than an error. Capture and
log the query error rather than discarding it.

- [ ] **Step 4: Render honestly**

Rating card value: `"No ratings yet"` when the row is missing **or**
`rating_count` is 0; otherwise the average to one decimal. Covers Review
Focus 1. `StatCard`'s length-based sizing puts the longer string at
`text-xl` without any extra handling.

- [ ] **Step 5: Guard the earnings total**

Covers Review Focus 3. The existing reduce at line 68 uses `t.amount || 0`,
which already coerces `null`; confirm it also survives a non-numeric value
and that `formatCurrency` never receives `NaN`. Add a `Number.isFinite`
guard on the total if it does not.

- [ ] **Step 6: Verify the build**

Run: `npm run lint && npm run build`
Expected: both clean.

- [ ] **Step 7: Visual check**

On production data, where the signed-in talent has no completed bookings:
the rating card reads "No ratings yet", not `4.8` and not `0`.

- [ ] **Step 8: Commit**

```bash
git add src/components/Dashboard.tsx
git commit -m "fix: read the real rating instead of a hardcoded 4.8"
```

---

## Final verification before the PR

- [ ] `npm run lint && npm run build` clean from a fresh install.
- [ ] All seven pages at 360, 768, 1024, 1280, 1440 — margins intact, nothing
      overflowing.
- [ ] Artist Terms read end to end; ProfileEditor acceptance modal scrolled
      to the bottom and the accept button still unlocks.
- [ ] Confirmed on `talent-interface.en4tainment-sl.workers.dev` after merge,
      not on `app.en4tainment.com`.
