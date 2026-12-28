import React, { useEffect, useState } from 'react';
import { supabase } from '../supabase';
import { hasAcceptedTerms, recordTermsAcceptance } from '../consent';
import TermsDialog from './TermsDialog';

// Asks an existing performer to accept a version of the terms they have not
// accepted yet. App.tsx mounts this only once a version is published.
//
// "Not now" is allowed, and it asks again on the next visit. Locking someone
// out would hide the bookings they have already committed to.
//
// Someone with no profile yet is not asked here: ProfileEditor asks them when
// they first save, once there is something to agree to.
export default function TermsGate({ userId }: { userId: string }) {
  const [open, setOpen]   = useState(false);
  const [busy, setBusy]   = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const { data: profile } = await supabase
        .from('profiles_talent')
        .select('id')
        .eq('user_id', userId)
        .maybeSingle();
      if (cancelled || !profile) return;
      // null means it could not be checked. Asking then would put the terms in
      // front of people who have already accepted them.
      const accepted = await hasAcceptedTerms(userId);
      if (!cancelled && accepted === false) setOpen(true);
    })();
    return () => { cancelled = true; };
  }, [userId]);

  const accept = async () => {
    setBusy(true);
    setError(null);
    try {
      await recordTermsAcceptance();
      setOpen(false);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <TermsDialog
      open={open}
      title="Our terms have changed"
      intro="Please read and accept the current version"
      acceptLabel="I Agree"
      cancelLabel="Not now"
      busy={busy}
      error={error}
      onAccept={accept}
      onCancel={() => setOpen(false)}
    />
  );
}
