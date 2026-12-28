import React, { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { contactChange, type ContactChangeResult } from '../contactChange';

type Stage = 'loading' | 'review' | 'confirmed' | 'refused' | 'invalid' | 'failed';

/**
 * Where the link in the confirmation email lands. Rendered outside the
 * sign-in shell: whoever opens the old inbox may not be signed in here.
 * Opening it changes nothing; mail scanners open links too.
 */
export default function ConfirmContact() {
  const [token] = useState(() => new URLSearchParams(window.location.search).get('token') ?? '');
  const [stage, setStage]   = useState<Stage>('loading');
  const [change, setChange] = useState<ContactChangeResult | null>(null);
  const [busy, setBusy]     = useState<'confirm' | 'refuse' | null>(null);
  const [error, setError]   = useState<string | null>(null);

  const load = async () => {
    setStage('loading');
    try {
      const result = await contactChange({ action: 'view', token });
      setChange(result);
      setStage(result.outcome === 'ok' ? 'review' : 'invalid');
    } catch {
      setStage('failed');
    }
  };

  useEffect(() => { load(); }, []);

  const decide = async (action: 'confirm' | 'refuse') => {
    setBusy(action);
    setError(null);
    try {
      const result = await contactChange({ action, token });
      setStage(result.outcome !== 'ok' ? 'invalid' : action === 'confirm' ? 'confirmed' : 'refused');
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(null);
    }
  };

  const heading = {
    loading:   'Checking your link…',
    review:    'Confirm your new contact details',
    confirmed: 'Your contact details are updated',
    refused:   'We cancelled the change',
    invalid:   'This link no longer works',
    failed:    "We couldn't check your link",
  }[stage];

  return (
    <div className="min-h-screen bg-[#f8f9fa] flex items-center justify-center p-4">
      <main className="max-w-md w-full bg-white rounded-3xl shadow-xl p-6 sm:p-10 space-y-6 border border-gray-100">
        <img src="/icon-512.png" alt="En410" className="w-14 h-14 object-contain" />
        <h1 className="text-2xl font-bold tracking-tight text-gray-900" aria-live="polite">{heading}</h1>

        {stage === 'loading' && <Loader2 className="animate-spin w-6 h-6 text-gray-400" aria-hidden />}

        {stage === 'review' && (
          <>
            <p className="text-gray-600">Someone signed in to your En4tainment profile asked for this change:</p>
            <dl className="bg-gray-50 rounded-2xl p-4 space-y-3">
              {change?.new_email && (
                <div><dt className="text-sm text-gray-500">New email</dt><dd className="font-semibold break-words">{change.new_email}</dd></div>
              )}
              {change?.new_mobile && (
                <div><dt className="text-sm text-gray-500">New mobile</dt><dd className="font-semibold break-words">{change.new_mobile}</dd></div>
              )}
            </dl>
            <p className="text-sm text-gray-600">Part of each one is hidden for privacy. Nothing changes until you confirm.</p>
            <div className="space-y-3">
              <button onClick={() => decide('confirm')} disabled={busy !== null}
                className="w-full py-3 bg-black text-white rounded-2xl font-bold hover:bg-gray-800 transition-colors disabled:opacity-50 inline-flex items-center justify-center gap-2">
                {busy === 'confirm' && <Loader2 className="animate-spin w-4 h-4" />}
                Confirm the change
              </button>
              <button onClick={() => decide('refuse')} disabled={busy !== null}
                className="w-full py-3 border border-red-200 text-red-700 rounded-2xl font-bold hover:bg-red-50 transition-colors disabled:opacity-50 inline-flex items-center justify-center gap-2">
                {busy === 'refuse' && <Loader2 className="animate-spin w-4 h-4" />}
                This wasn't me
              </button>
            </div>
            {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
          </>
        )}

        {stage === 'confirmed' && (
          <>
            <p className="text-gray-600">We'll use your new details from now on. The way you sign in hasn't changed.</p>
            <a href="/profile" className="block text-center py-3 bg-black text-white rounded-2xl font-bold hover:bg-gray-800">Open En410</a>
          </>
        )}

        {stage === 'refused' && (
          <>
            <p className="text-gray-600">Your contact details haven't changed, and we've been told that this wasn't you.</p>
            <p className="text-gray-600">
              Someone else may be able to sign in to your account. Change your Google password now, and check which devices are signed in to it.
            </p>
          </>
        )}

        {stage === 'invalid' && (
          <p className="text-gray-600">
            It may have expired, been used already, or been replaced by a newer one. To try again, open your profile in En410 and make the change again.
          </p>
        )}

        {stage === 'failed' && (
          <>
            <p className="text-gray-600">Nothing has changed. Check your connection and try again.</p>
            <button onClick={load} className="w-full py-3 bg-black text-white rounded-2xl font-bold hover:bg-gray-800">Try again</button>
          </>
        )}

        <p className="text-sm text-gray-500 border-t pt-4">
          Need help? Email <a className="underline" href="mailto:support@en4tainment.com">support@en4tainment.com</a>
        </p>
      </main>
    </div>
  );
}
