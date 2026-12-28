import { supabase } from './supabase';

// ═══════════════════════════════════════════════════════════════════════════
// Which version of the talent terms is in force, and who has accepted it.
//
// null = the terms are still a draft. They are shown on a first save, but no
// acceptance is recorded: a row in user_consents for a document that was never
// published would be false evidence in the one table whose value is being true
// (settled 2026-12-06, docs/legal/README.md).
//
// ON PUBLICATION DAY set this to 'v1.0', in the same PR that removes the
// STATUS banner from talent-terms.md. That one line turns on recording, and
// asks every existing performer to accept.
//
// WHEN THE TERMS CHANGE MATERIALLY raise it ('v1.1', 'v2.0') in the PR that
// changes the text. Everyone is asked again, and their earlier acceptance
// stays on file. Do not raise it for a typo: it interrupts every performer.
//
// Format is enforced by the database: ^v[0-9]+\.[0-9]+$
// ═══════════════════════════════════════════════════════════════════════════
export const TALENT_TERMS_VERSION: string | null = null;

/** true or false once known; null when it could not be checked. */
export async function hasAcceptedTerms(userId: string): Promise<boolean | null> {
  if (!TALENT_TERMS_VERSION) return null;
  const { data, error } = await supabase
    .from('user_consents')
    .select('id')
    .eq('user_id', userId)
    .eq('document', 'talent_terms')
    .eq('document_version', TALENT_TERMS_VERSION)
    .limit(1);
  if (error) {
    console.error('user_consents read failed', error);
    return null;
  }
  return (data ?? []).length > 0;
}

/**
 * Records acceptance through record-consent, which takes the user, IP address
 * and browser from the request itself so the record cannot be forged. Accepting
 * a version twice is harmless. Throws when it was not recorded: the caller must
 * not carry on as though it had been.
 */
export async function recordTermsAcceptance(): Promise<void> {
  if (!TALENT_TERMS_VERSION) return;
  const { data, error } = await supabase.functions.invoke('record-consent', {
    body: { consents: [{ document: 'talent_terms', version: TALENT_TERMS_VERSION }] },
  });
  if (error || data?.error) {
    console.error('record-consent failed', error ?? data?.error);
    throw new Error('We could not record your acceptance. Check your connection and try again.');
  }
}
