import React from 'react';
import { ClipboardList } from 'lucide-react';

// ═══════════════════════════════════════════════════════════════════════════
// "Before You Get Started" -- shown to a new performer ahead of the form.
//
// The wording is Praveen's (2026-12-28). It sits immediately before personal
// data is collected, so it also carries part of the PDPA s.11 notice. Change
// talent-privacy-policy.md in the same PR if what it describes changes.
//
// KEEP IT IN STEP WITH THE DATABASE. What is required is decided by
// check_talent_completeness_before_submission,
// check_talent_dob_before_submission and
// check_talent_pricing_before_submission, in Audience-Interface migrations.
// A checklist that disagrees with those is worse than none: someone follows
// it, submits, and is refused. Checked against all three on 2026-12-28.
//
// Bank details are absent because the form does not collect them.
// ═══════════════════════════════════════════════════════════════════════════

const TITLE = 'text-lg font-semibold text-gray-900';
const LIST  = 'list-disc pl-5 space-y-2 text-sm text-gray-700';

function Term({ children }: { children: React.ReactNode }) {
  return <strong className="font-semibold text-gray-900">{children}</strong>;
}

export default function SignupChecklist({
  onContinue,
  returning = false,
}: {
  onContinue: () => void;
  /** Reopened from the form, so the button goes back instead of starting. */
  returning?: boolean;
}) {
  return (
    <div className="p-6 bg-white shadow-xl rounded-3xl space-y-8">
      <header className="space-y-3">
        <ClipboardList className="w-10 h-10 text-emerald-600" aria-hidden />
        <h1 className="text-3xl font-bold tracking-tight">Before You Get Started</h1>
        <p className="text-gray-600">
          Getting your performer profile ready is easy when you have a few things at
          hand. Here&apos;s a quick checklist to help you get started. You can always
          save your progress and come back later.
        </p>
      </header>

      <section className="space-y-3">
        <h2 className={TITLE}>Have these ready</h2>
        <ul className={LIST}>
          <li>
            <Term>Your NIC:</Term> Your NIC number, along with clear photos of the front
            and back. Make sure all four corners are visible.
          </li>
          <li><Term>Your photos:</Term> A profile photo and a wide cover photo.</li>
          <li>
            <Term>Performance photos:</Term> At least one photo of you performing (three
            or more would be even better!).
          </li>
          <li>
            <Term>Your videos:</Term> Please have the following two video links ready:
            <ul className="list-[circle] pl-5 mt-2 space-y-2">
              <li>
                <Term>Performance Trailer:</Term> A short video introducing yourself, your
                act or your performance style.
              </li>
              <li>
                <Term>Live Performance:</Term> A video showcasing you performing live, so
                clients can get a feel for your talent and stage presence.
              </li>
            </ul>
            <p className="mt-2">
              Both videos must be set to Public or Unlisted, as we cannot access Private
              videos.
            </p>
          </li>
          <li>
            <Term>Your rates:</Term> Your performance fee for at least one type of event.
          </li>
        </ul>
      </section>

      <section className="space-y-3">
        <h2 className={TITLE}>We&apos;ll also ask you for a few details</h2>
        <ul className={LIST}>
          <li>Your stage name, full name, date of birth, email address and mobile number.</li>
          <li>Your hometown, languages, music genre and type of act.</li>
          <li>A short one-line introduction and a more detailed profile bio.</li>
        </ul>
      </section>

      <section className="space-y-3">
        <h2 className={TITLE}>A few things worth knowing</h2>
        <ul className={LIST}>
          <li>You must be 18 years or older to register.</li>
          <li>
            <Term>Registering as a duo or band?</Term> The person completing the
            registration will be our main point of contact. Please use that person&apos;s
            NIC details.
          </li>
          <li>
            <Term>Your privacy matters:</Term> Your NIC is used solely for identity
            verification and to prevent duplicate accounts. It will never be visible to
            clients.
          </li>
          <li>
            <Term>Your rates stay private:</Term> Your performance fees will not appear on
            your public profile.
          </li>
          <li>
            <Term>Our commission:</Term> En4tainment retains a 10% commission from your
            performance fee. Any payments made towards travel, meals and accommodation are
            passed on to you in full.
          </li>
          <li>
            <Term>Profile approval:</Term> Every profile is reviewed by two members of our
            team before it goes live.
          </li>
          <li>
            <Term>Your personal information:</Term> Your information is stored outside Sri
            Lanka. To access, correct or request the deletion of your information, contact
            us at{' '}
            <a
              href="mailto:privacy@en4tainment.com"
              className="text-emerald-700 underline break-words"
            >
              privacy@en4tainment.com
            </a>
            . You also have the right to lodge a complaint with the Data Protection
            Authority.
          </li>
        </ul>
      </section>

      <footer className="space-y-4 border-t pt-6">
        {!returning && <p className="font-semibold text-gray-900">Ready to join En4tainment?</p>}
        <button
          type="button"
          onClick={onContinue}
          className="w-full sm:w-auto px-6 py-3 rounded-xl bg-emerald-600 text-white font-semibold hover:bg-emerald-700 transition-colors"
        >
          {returning ? 'Back to my profile' : "I've got everything. Let's get started!"}
        </button>
      </footer>
    </div>
  );
}
