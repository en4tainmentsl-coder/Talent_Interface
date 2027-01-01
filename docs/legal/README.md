# Legal documents — Talent (En410)

The documents En410 serves to Talent. They live here, in the repo whose
behaviour they describe, so a change to that behaviour and a change to the
document describing it ride in the same PR.

The Client and Venue documents live in the **other** repo, for the same
reason: [`Audience-Interface/docs/legal/`](https://github.com/en4tainmentsl-coder/Audience-Interface/tree/main/docs/legal).

| File | Audience | Surface |
|---|---|---|
| [`talent-privacy-policy.md`](./talent-privacy-policy.md) | Talent | En410 (app.en4tainment.com) |
| [`talent-terms.md`](./talent-terms.md) | Talent | En410 (app.en4tainment.com) |

Both were moved here from `Audience-Interface/docs/legal/` on 2026-12-06. Their
history before that date is in that repo.

---

## ⚠️ Changes that must be made in BOTH repos

These sections say the same thing in the Talent documents and in the
Client/Venue documents. Changing one and not the other is how the calendar
disclosure was silently lost once already. **When you change any of these,
open a PR in both repos in the same sitting.**

| What changes | Here | Twin in Audience-Interface |
|---|---|---|
| Controller identity — registered name, number, address | `talent-privacy-policy.md` §15, and the `[REGISTERED ADDRESS]` / `[REGISTRATION NUMBER]` placeholders throughout both files | `client-venue-privacy-policy.md`, `client-venue-terms.md`, `client-venue-cookie-policy.md` |
| Sub-processor list | `talent-privacy-policy.md` §6.2 | `client-venue-privacy-policy.md` sub-processor section |
| Cross-border transfer basis (Supabase Mumbai, Cloudinary, Cloudflare EU, RackNerd USA) | `talent-privacy-policy.md` §7 | `client-venue-privacy-policy.md` cross-border section |
| Retention periods, including the cron-job figures | `talent-privacy-policy.md` §8 | `client-venue-privacy-policy.md` retention section |
| Security claims | `talent-privacy-policy.md` §9 | `client-venue-privacy-policy.md` security section |
| Rights procedure and the right to complain to the Authority | `talent-privacy-policy.md` §10 | `client-venue-privacy-policy.md` rights section |
| Contact addresses (`privacy@`, `info@`) and response times | `talent-privacy-policy.md` §15 | `client-venue-privacy-policy.md` contact section |
| Changes-to-policy and re-consent mechanism | `talent-privacy-policy.md` §14 | `client-venue-privacy-policy.md` equivalent |

Things that are **Talent-only** and have no twin: KYC and identity documents,
payouts and self-billing, Google Calendar (§3.7), the public profile and
rating record, and performer/roster data.

---

## Status

**Draft. Not lawyer-reviewed.** Lawyer review before publication was settled
2026-09-20.

`talent-terms.md` is rendered live in En410 at `/agreement` as of 2026-12-06,
**with its STATUS banner intact**. That is deliberate and was weighed: the only
Talent profiles in existence are test accounts, both apps are `noindex` behind
Cloudflare Access, and a visible draft banner is better than the document it
replaced — a 380-word `ARTIST_AGREEMENT` constant that told Artists they set
their own price, would be paid in 3–5 business days, must arrive 30 minutes
early, and could cancel at 48 hours. None of those were true.

**Do not remove the banner to make the page look finished.** The banner is the
only thing distinguishing a draft from a published document on a live page, and
real Artists arrive in January.

## Publication day — the ordered steps

1. Lawyer review complete.
2. Controller identity resolved and every `[REGISTERED ADDRESS]`,
   `[REGISTRATION NUMBER]` and `[CITY]` placeholder filled. Blocked on company
   registration — see Todoist `6j7QVPHHPXX45c3J`.
3. Known inaccuracies below all resolved.
4. Remove the STATUS banner from each file.
5. In the same PR, set `TALENT_TERMS_VERSION` to `'v1.0'` in `src/consent.ts`.
   That one line turns on recording in `user_consents` and asks every existing
   Talent to accept. The mechanism was built 2026-12-28 and waits on this.

**When the Terms change materially afterwards**, raise the version in the PR
that changes the text. Everyone is asked again and earlier acceptances stay on
file. This covers `talent-terms.md` only. Whether the privacy policy needs
recorded acceptance too is a question for the lawyer.

## Known inaccuracies in these two documents

- ⚠️ **NEW, found 2026-12-28: `talent-terms.md` §17 contradicts the app.** It
  says continued use counts as accepting amended Terms. The app asks each
  Talent to accept a new version explicitly and records it. Reword it at
  lawyer review.

Carried over from the audit of 2026-10-19. **These must be resolved before
publication.** The Client/Venue items stay in the other repo's README.

- ~~**Review sub-ratings do not exist.**~~ **RESOLVED 2026-12-06.** The claim
  is out of `talent-privacy-policy.md` §3.4 and `talent-terms.md` §9 item 26.
  **[VERIFIED LIVE 2026-12-06]** `reviews_star` holds `rating` (smallint, not
  null), `comment` (text, nullable) and `would_book_again` (boolean, not
  null) — no sub-ratings. Praveen 2026-10-19: delete the claim, do not build
  the feature.

  Found while fixing it: `would_book_again` is collected on **every** review
  and was disclosed in neither document. Both now name it. It is not currently
  surfaced anywhere — `talent_stats` aggregates only rating and hearts, and
  `reviews_star` has no SELECT policy for `authenticated` — so the documents
  say it is collected and claim nothing about display.
- ~~**RackNerd is not named.**~~ **RESOLVED 2026-12-06.** §6.2 now names
  RackNerd LLC with the agreed wording — function described, no product name,
  version, hostname, IP or file path — and §7 lists it as United States.

  **No encryption claim was written about the backups.** R2 encrypts stored
  objects at rest with AES-256, confirmed from Cloudflare's documentation on
  2026-12-06, but the dump is produced on the VPS before upload and nobody has
  checked whether that local file persists or is encrypted. Check the VPS side
  before writing any such sentence.

- ~~**Retention is vague where real figures exist.**~~ **RESOLVED 2026-12-06.**
  **[VERIFIED LIVE 2026-12-06]** against `cron.job` and the function bodies:
  `purge_contact_submissions` deletes at 6 months (daily 19:30 UTC),
  `purge_email_deliveries` at 12 months (daily 19:45 UTC),
  `prune-cron-history` at 30 days (daily 20:00 UTC), and
  `expire_quote_requests` runs hourly at :05 and only sets status to
  `expired` — it deletes nothing. All four active. The email figure is now in
  §8; the contact-form figure belongs to the website and lives in the
  Client/Venue policy.

  Also verified: `email_deliveries` has no `opened_at` or `clicked_at` column,
  so the statement that opens and clicks are not recorded is true by
  construction.

- ⚠️ **NEW, found 2026-12-06 — a blanket encryption claim in §7.** The
  cross-border note previously asserted "encryption in transit and at rest"
  across all Sub-processors. That has not been verified per Sub-processor, and
  adding RackNerd to the list would have extended it to the VPS. Narrowed to
  "encryption at rest where the Sub-processor provides it". **Before
  publication, verify it per Sub-processor and state it plainly, or leave the
  narrowed wording.**
- ~~**Timing rules do not match the system.**~~ **RESOLVED 2026-12-06.** The
  48-hour notice rule in `talent-terms.md` item 19 described nothing.
  Cancellation is flat, not tiered by notice period (settled 2026-10-25): a
  Talent cancellation gives the Client a full refund, REAP Holdings bears the
  payment processing fee, and nothing is recovered from the Talent. No
  48-hour rule exists and `cancel-booking` is unbuilt.

  The 120-hour minimum lead time enforced by `set_request_responds_by` is a
  *quote request* rule, not a cancellation rule. The two were being run
  together.

- ⚠️ **Item 19 now RESERVES a right that has no mechanism.** Praveen chose
  2026-12-06 to word the consequence as penalties that "may include monetary
  charges", rather than stating what happens today. This is deliberate
  optionality, not a description — **nothing can currently charge a Talent.**
  The talent debt ledger is unbuilt, payouts are manual, and the 2026-10-25
  decision was explicitly that nothing is recovered from the Talent on their
  own cancellation.

  Two consequences to hold: the January pitch to Artists should not promise
  they are never charged while this sentence stands, and if the right is ever
  exercised it needs a mechanism built first. Erich owns whether it should be.
- **Undisclosed collection.** `talent_profile_view` (admin-only since
  2026-11-01), `subscriptions`, `talent_contact`,
  `sensitive_asset_access_log`, and the `towns` location model are present in
  the schema and described nowhere.

## Rules

**Never publish around a known inaccuracy.** Fix it or remove the claim. A
policy describing a feature you do not have is a misrepresentation; silence is
only an omission.

**A claim about live behaviour carries the date it was verified.** Especially
security claims.

**Documents change in the same PR as the behaviour they describe.** That is why
they are in this repo.

**No HTML comments in these documents.** `react-markdown` does not render raw
HTML and does not drop it either — it passes it through as text, so a comment
is printed on the page. A `<!-- STATUS BANNER -->` marker did exactly that at
`/agreement` on 2026-12-06. The visible blockquote banner is the marker.

---

## Provenance

Both documents were converted from their `PDPA_Revised` .docx sources on
2026-11-01, superseding the earlier `.txt` originals:

| File | Converted from |
|---|---|
| `talent-privacy-policy.md` | `Talent_Privacy_Policy_PDPA_Revised.docx` |
| `talent-terms.md` | `Talent_Terms_and_Conditions_PDPA_Revised.docx` |

The `.txt` originals are deliberately **not** in the repo. Keeping both
versions is how the calendar disclosure was silently lost during the last
revision — two sources, one of them stale, and nothing to say which was
current.

Each document carries a change log recording the PDPA alignment revision made
before conversion. Changes after 2026-11-01 are in git history. The documents
moved here from Audience-Interface on 2026-12-06; history before that date is
in that repo.

This section used to sit at the foot of each document, where `/agreement`
rendered it to Artists — engineering notes inside a legal document. Moved here
2026-12-06.