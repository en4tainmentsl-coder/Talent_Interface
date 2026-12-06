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
| Cross-border transfer basis (Supabase Mumbai, Cloudinary, RackNerd USA) | `talent-privacy-policy.md` §7 | `client-venue-privacy-policy.md` cross-border section |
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
4. Assign a version (`v1.0`) and record it in the app's consent constants.
5. Remove the STATUS banner from each file.
6. Turn on the consent gate so acceptance is recorded in `user_consents`.

## Known inaccuracies in these two documents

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
- **RackNerd is not named.** §6.2 says "A third-party infrastructure
  provider". The agreed wording names RackNerd LLC, describes the function,
  and gives no product name, version, hostname, IP or file path. Location USA,
  which belongs in the cross-border section. **Still open: are the backups
  encrypted at rest?** Do not write a security claim about them until that is
  confirmed.
- **Retention is vague where real figures exist.** Four cron jobs are running:
  `purge-contact-submissions` deletes after 6 months, `purge-email-deliveries`
  after 12 months, `prune-cron-history` after 30 days, and
  `expire-quote-requests` expires without deleting. Put the real numbers in §8.
- **Timing rules do not match the system.** `talent-terms.md` says
  cancellations "must generally be made at least 48 hours in advance".
  **[VERIFIED LIVE]** `set_request_responds_by` enforces a 120-hour minimum
  lead time, and the Talent-cancellation model settled 2026-10-25 is a full
  client refund with En4tainment absorbing the gateway fee and a rating
  consequence, not a notice period.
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