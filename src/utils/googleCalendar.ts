import { TalentBooking } from '../supabase';

// Google Calendar event colour ids. 5 is Banana (amber), 10 is Basil (green).
// A pending booking is deliberately a different colour from a confirmed one.
const COLOR_PENDING = '5';
const COLOR_CONFIRMED = '10';

export async function createCalendarEvent(
  providerToken: string,
  booking: TalentBooking,
): Promise<{ link: string; eventId: string }> {
  const isPending = booking.booking_status === 'pending';

  const where = booking.venue_name ?? booking.event_address ?? null;
  const title = where ? `Gig at ${where}` : 'Gig';

  const event = {
    // starts_at and ends_at are real columns on bookings, frozen from the
    // quote request by enforce_booking_provenance. The old helper built a date
    // from event_date and event_time, neither of which exists, and threw a
    // RangeError on toISOString().
    summary: isPending ? `Pending: ${title}` : title,
    location: where ?? undefined,
    description: isPending
      ? 'This booking is not confirmed yet. It will be confirmed once payment is arranged.'
      : 'Confirmed booking.',
    start: {
      dateTime: new Date(booking.starts_at).toISOString(),
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    },
    end: {
      dateTime: new Date(booking.ends_at).toISOString(),
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    },
    colorId: isPending ? COLOR_PENDING : COLOR_CONFIRMED,
    // A pending gig shows as Free, so it does not block the talent's
    // availability for anything else before it is settled.
    transparency: isPending ? 'transparent' : 'opaque',
  };

  const response = await fetch('https://www.googleapis.com/calendar/v3/calendars/primary/events', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${providerToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(event),
  });

  if (response.status === 401) {
    throw new Error('REAUTH_REQUIRED');
  }

  if (!response.ok) {
    const error = await response.json();
    throw new Error(error.error?.message || 'Failed to create calendar event');
  }

  const data = await response.json();
  // The event id is returned alongside the link because it is what a later
  // update or deletion needs — recolouring when the booking is confirmed, and
  // removal on cancellation at the talent's next sign-in.
  return { link: data.htmlLink, eventId: data.id };
}

export async function deleteCalendarEvent(providerToken: string, eventId: string): Promise<void> {
  const response = await fetch(`https://www.googleapis.com/calendar/v3/calendars/primary/events/${eventId}`, {
    method: 'DELETE',
    headers: {
      Authorization: `Bearer ${providerToken}`,
    },
  });

  if (response.status === 401) {
    throw new Error('REAUTH_REQUIRED');
  }

  if (!response.ok && response.status !== 404) {
    const error = await response.json();
    throw new Error(error.error?.message || 'Failed to delete calendar event');
  }
}