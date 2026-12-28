import React, { useState } from 'react';
import { Loader2 } from 'lucide-react';
import { supabase } from '../supabase';
import { contactChange, type PendingContactChange } from '../contactChange';

/** Shown while a new email or mobile waits to be confirmed from the old email. */
export default function ContactChangeNotice({
  talentId, change, currentMobile, onCancelled,
}: {
  talentId: string;
  change: PendingContactChange;
  currentMobile: string;
  onCancelled: () => void;
}) {
  const [busy, setBusy]       = useState<'resend' | 'cancel' | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const resend = async () => {
    setBusy('resend');
    setMessage(null);
    try {
      await contactChange({ action: 'request', email: change.new_email, mobile: change.new_mobile });
      setMessage('We sent a new link. The earlier one no longer works.');
    } catch (e: any) {
      setMessage(e.message);
    } finally {
      setBusy(null);
    }
  };

  const cancel = async () => {
    setBusy('cancel');
    setMessage(null);
    const { error } = await supabase.from('talent_contact_changes').delete().eq('talent_id', talentId);
    setBusy(null);
    if (error) { setMessage('Could not cancel the change. Please try again.'); return; }
    onCancelled();
  };

  const button =
    'inline-flex items-center gap-2 px-4 py-2 border border-amber-300 text-amber-900 text-sm rounded-full hover:bg-amber-100 transition-colors disabled:opacity-50';

  return (
    <div className="text-left bg-amber-50 border border-amber-200 rounded-2xl p-4 space-y-3">
      <p className="text-sm font-semibold text-amber-900">Waiting for you to confirm your new contact details</p>
      <ul className="text-sm text-amber-900 space-y-1 break-words">
        {change.new_email !== change.old_email && <li>New email: {change.new_email}</li>}
        {change.new_mobile !== currentMobile && <li>New mobile: {change.new_mobile}</li>}
      </ul>
      <p className="text-sm text-amber-900 break-words">
        We sent a link to {change.old_email}. Open it within 24 hours to confirm. Until then we keep using your current details.
      </p>
      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={resend} disabled={busy !== null} className={button}>
          {busy === 'resend' && <Loader2 className="animate-spin w-4 h-4" />}
          Send the link again
        </button>
        <button type="button" onClick={cancel} disabled={busy !== null} className={button}>
          {busy === 'cancel' && <Loader2 className="animate-spin w-4 h-4" />}
          Cancel this change
        </button>
      </div>
      {message && <p role="status" className="text-sm text-amber-900">{message}</p>}
      <p className="text-xs text-amber-800">
        Can't open that inbox any more? Email support@en4tainment.com and we'll help after checking it's you.
      </p>
    </div>
  );
}
