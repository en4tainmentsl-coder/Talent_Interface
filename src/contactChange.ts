import { supabase } from './supabase';

/** Mirrors talent_contact_changes, minus token_hash, which is not readable. */
export type PendingContactChange = {
  old_email:  string;
  new_email:  string;
  new_mobile: string;
  expires_at: string;
};

export type ContactChangeResult = {
  outcome:     'sent' | 'unchanged' | 'ok' | 'invalid';
  new_email?:  string | null;
  new_mobile?: string | null;
};

export async function contactChange(body: Record<string, string>): Promise<ContactChangeResult> {
  const { data, error } = await supabase.functions.invoke('contact-change', { body });
  if (error || data?.error) {
    // invoke() puts a generic message on a refusal. Ours is in the unread body.
    let message = data?.error;
    try { message ??= (await (error as any)?.context?.json?.())?.error; } catch { /* not JSON */ }
    throw new Error(message ?? 'Something went wrong. Please check your connection and try again.');
  }
  return data;
}

/** The change waiting to be confirmed, or null. Throws if it cannot be read. */
export async function loadPendingContactChange(talentId: string): Promise<PendingContactChange | null> {
  const { data, error } = await supabase
    .from('talent_contact_changes')
    .select('old_email, new_email, new_mobile, expires_at')
    .eq('talent_id', talentId)
    // An expired row lingers until the nightly clear-up, but its link is dead.
    .gt('expires_at', new Date().toISOString())
    .maybeSingle();
  if (error) throw error;
  return data;
}
