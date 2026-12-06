import React, { useState, useEffect } from 'react';
import { supabase, TalentBooking, BookingStatus } from '../supabase';
import { Calendar, Clock, MapPin, CheckCircle, XCircle, Loader2, ExternalLink, RefreshCw, AlertCircle } from 'lucide-react';
import { format } from 'date-fns';
import { cn, formatCurrency } from '../utils';
import { motion } from 'motion/react';
import { createCalendarEvent } from '../utils/googleCalendar';
import Page from './Page';

export default function BookingManager() {
  const [bookings, setBookings] = useState<TalentBooking[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selectedBooking, setSelectedBooking] = useState<TalentBooking | null>(null);
  const [syncing, setSyncing] = useState<string | null>(null);

  const [activeTab, setActiveTab] = useState<BookingStatus>('pending');

  useEffect(() => {
    fetchBookings();
  }, []);

  async function fetchBookings() {
    setLoadError(null);
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) { setLoading(false); return; }

    // bookings.talent_id references profiles_talent.id, NOT the auth user id.
    // Filtering on the auth id silently returns zero rows: both are uuids, so
    // PostgREST raises no error. That was this page's original bug.
    const { data: talent, error: talentError } = await supabase
      .from('profiles_talent')
      .select('id')
      .eq('user_id', user.id)
      .maybeSingle();

    if (talentError) {
      setLoadError('Could not load your profile. Please try again.');
      setLoading(false);
      return;
    }
    if (!talent) { setLoading(false); return; }

    // The event address lives on quote_requests, reached via quotes. Fetched
    // separately and joined here rather than as a nested embed, matching
    // QuoteRequests.tsx and avoiding PostgREST embed-shape surprises.
        const [bookingRes, quoteRes, requestRes, venueRes] = await Promise.all([
      supabase
        .from('bookings')
        .select('id, quote_id, talent_id, venue_id, booking_status, starts_at, ends_at, talent_payout_amount, google_calendar_event_link, google_calendar_event_id, created_at')
        .eq('talent_id', talent.id)
        .order('starts_at', { ascending: true }),
      supabase
        .from('quotes')
        .select('id, quote_request_id')
        .eq('talent_id', talent.id),
      supabase
        .from('quote_requests')
        .select('id, event_address, event_type')
        .eq('talent_id', talent.id),
      // profiles_venues is unreadable by talent — venue_profile_manage_own is
      // own-row only. This function returns just the name and street address,
      // scoped to quote requests the caller can already read.
      supabase.rpc('get_quote_request_venues'),
    ]);

    if (bookingRes.error || quoteRes.error || requestRes.error || venueRes.error) {
      setLoadError('Could not load your bookings. Please try again.');
      setLoading(false);
      return;
    }

    const requestById = new Map(
      (requestRes.data ?? []).map((r: any) => [r.id, r])
    );
    const venueByRequestId = new Map(
      (venueRes.data ?? []).map((v: any) => [v.quote_request_id, v])
    );
    const quoteToRequestId = new Map(
      (quoteRes.data ?? []).map((q: any) => [q.id, q.quote_request_id])
    );

    setBookings(
      (bookingRes.data ?? []).map((b: any) => {
        const requestId = quoteToRequestId.get(b.quote_id);
        const request: any = requestId ? requestById.get(requestId) : undefined;
        const venue: any = requestId ? venueByRequestId.get(requestId) : undefined;

        // On a venue booking event_address is allowed to be NULL — the CHECK
        // quote_requests_address_for_non_venue only requires it when there is
        // no venue. The venue's own address is the event address in that case.
        const venueAddress = venue
          ? [venue.address_row_1, venue.address_city].filter(Boolean).join(', ')
          : null;

        return {
          ...b,
          event_address: request?.event_address ?? venueAddress ?? null,
          event_type: request?.event_type ?? null,
          venue_name: venue?.name_of_venue ?? null,
        } as TalentBooking;
      })
    );
    setLoading(false);
  }

  const filteredBookings = bookings.filter(b => b.booking_status === activeTab);

  const handleSyncToCalendar = async (booking: TalentBooking) => {
    setSyncing(booking.id);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session?.provider_token) {
        throw new Error('Google Calendar access not authorized. Please sign out and sign in again.');
      }

      const { link, eventId } = await createCalendarEvent(session.provider_token, booking);

      // bookings has no UPDATE policy for authenticated. This RPC is the only
      // write path, and it writes exactly these two columns. Before it existed
      // the update here matched zero rows and silently persisted nothing.
      const { error: rpcError } = await supabase.rpc('set_booking_calendar_event', {
        p_booking_id: booking.id,
        p_event_link: link,
        p_event_id: eventId,
      });

      if (rpcError) throw rpcError;

      setBookings(prev =>
        prev.map(b =>
          b.id === booking.id
            ? { ...b, google_calendar_event_link: link, google_calendar_event_id: eventId }
            : b
        )
      );
      alert('Added to your Google Calendar.');
    } catch (error: any) {
      if (error.message === 'REAUTH_REQUIRED') {
        alert('Your Google session has expired. Please sign out and sign in again.');
      } else {
        alert(error.message);
      }
    } finally {
      setSyncing(null);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center h-64">
        <Loader2 className="animate-spin" />
      </div>
    );
  }

  return (
    <Page width="wide">
      <div className="flex items-center justify-between mb-8">
        <h1 className="text-3xl font-bold">Bookings</h1>
      </div>

      {loadError && (
        <div className="mb-6 p-4 rounded-2xl bg-red-50 border border-red-100 flex items-start gap-3">
          <AlertCircle className="w-5 h-5 text-red-500 shrink-0 mt-0.5" />
          <div>
            <p className="font-medium text-red-700">{loadError}</p>
            <button
              onClick={() => { setLoading(true); fetchBookings(); }}
              className="text-sm text-red-600 underline mt-1"
            >
              Try again
            </button>
          </div>
        </div>
      )}

      {/* Sub-tabs — one per booking_status value, so no booking is invisible. */}
      <div className="flex gap-4 mb-8 border-b overflow-x-auto no-scrollbar">
        {BOOKING_TABS.map((tab) => {
          const count = bookings.filter(b => b.booking_status === tab.value).length;
          return (
            <button
              key={tab.value}
              onClick={() => {
                setActiveTab(tab.value);
                setSelectedBooking(null);
              }}
              className={cn(
                "relative px-2 pb-3 font-medium whitespace-nowrap transition-colors",
                activeTab === tab.value ? "text-black" : "text-gray-400 hover:text-gray-600"
              )}
            >
              {tab.label}
              <span className="ml-2 text-xs text-gray-400">{count}</span>
              {activeTab === tab.value && (
                <motion.div
                  layoutId="activeTab"
                  className="absolute bottom-0 left-0 right-0 h-1 bg-emerald-600 rounded-t-full"
                />
              )}
            </button>
          );
        })}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
        <div className="lg:col-span-2 space-y-4">
          {filteredBookings.length === 0 ? (
            <div className="text-center py-20 bg-gray-50 rounded-3xl border-2 border-dashed">
              <p className="text-gray-500">No {activeTab} bookings.</p>
            </div>
          ) : (
            filteredBookings.map((booking) => (
              <div
                key={booking.id}
                onClick={() => setSelectedBooking(booking)}
                className={cn(
                  "p-6 rounded-2xl border transition-all cursor-pointer hover:shadow-lg",
                  selectedBooking?.id === booking.id ? "border-emerald-500 bg-emerald-50/30" : "bg-white"
                )}
              >
                <div className="flex justify-between items-start mb-4">
                  <div>
                    <h3 className="text-xl font-bold">{bookingTitle(booking)}</h3>
                    <p className="text-sm text-gray-500">
                      You receive {formatCurrency(booking.talent_payout_amount ?? 0)}
                    </p>
                  </div>
                  {(booking.booking_status === 'pending' || booking.booking_status === 'confirmed') && (
                    <div className="flex items-center gap-2">
                      {booking.google_calendar_event_link ? (
                        <a
                          href={booking.google_calendar_event_link}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={(e) => e.stopPropagation()}
                          className="p-2 bg-emerald-100 text-emerald-600 rounded-xl hover:bg-emerald-200 transition-colors"
                          title="View in Google Calendar"
                        >
                          <Calendar className="w-5 h-5" />
                        </a>
                      ) : (
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            handleSyncToCalendar(booking);
                          }}
                          disabled={syncing === booking.id}
                          className="p-2 bg-gray-100 text-gray-600 rounded-xl hover:bg-gray-200 transition-colors disabled:opacity-50"
                          title="Add to Google Calendar"
                        >
                          {syncing === booking.id ? <Loader2 className="w-5 h-5 animate-spin" /> : <RefreshCw className="w-5 h-5" />}
                        </button>
                      )}
                    </div>
                  )}
                </div>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-sm">
                  <div className="flex items-center gap-2 text-gray-600">
                    <Calendar className="w-4 h-4 shrink-0" />
                    {format(new Date(booking.starts_at), 'EEE, d MMM yyyy')}
                  </div>
                  <div className="flex items-center gap-2 text-gray-600">
                    <Clock className="w-4 h-4 shrink-0" />
                    {format(new Date(booking.starts_at), 'h:mm a')} – {format(new Date(booking.ends_at), 'h:mm a')}
                  </div>
                  <div className="flex items-center gap-2 text-gray-600">
                    <MapPin className="w-4 h-4 shrink-0" />
                    <span className="truncate">{booking.event_address ?? 'Location not given'}</span>
                  </div>
                </div>
              </div>
            ))
          )}
        </div>

        <div className="lg:col-span-1">
          {selectedBooking ? (
            <div className="bg-white p-6 rounded-3xl shadow-xl border sticky top-8">
              <div className="flex justify-between items-center mb-4">
                <h2 className="text-2xl font-bold">Booking Details</h2>
                <button
                  onClick={() => setSelectedBooking(null)}
                  className="p-2 hover:bg-gray-100 rounded-full transition-colors"
                >
                  <XCircle className="w-5 h-5 text-gray-400" />
                </button>
              </div>

              <div className="space-y-6">
                <div className="p-4 bg-gray-50 rounded-2xl space-y-1">
                  <p className="text-xs font-bold text-gray-400 uppercase">Where</p>
                  <p className="font-medium">{bookingTitle(selectedBooking)}</p>
                  <p className="text-sm text-gray-600">
                    {selectedBooking.event_address ?? 'Location not given'}
                  </p>
                </div>

                <div className="p-4 bg-gray-50 rounded-2xl space-y-1">
                  <p className="text-xs font-bold text-gray-400 uppercase">When</p>
                  <p className="font-medium">
                    {format(new Date(selectedBooking.starts_at), 'EEE, d MMM yyyy')}
                  </p>
                  <p className="text-sm text-gray-600">
                    {format(new Date(selectedBooking.starts_at), 'h:mm a')} – {format(new Date(selectedBooking.ends_at), 'h:mm a')}
                  </p>
                </div>

                <div className="p-4 bg-gray-50 rounded-2xl space-y-1">
                  <p className="text-xs font-bold text-gray-400 uppercase">You receive</p>
                  <p className="font-medium">
                    {formatCurrency(selectedBooking.talent_payout_amount ?? 0)}
                  </p>
                </div>

                <div className={cn(
                  "p-4 rounded-2xl border",
                  selectedBooking.booking_status === 'confirmed' && "bg-emerald-50 border-emerald-100",
                  selectedBooking.booking_status === 'pending' && "bg-amber-50 border-amber-100",
                  (selectedBooking.booking_status === 'cancelled' || selectedBooking.booking_status === 'disputed') && "bg-red-50 border-red-100",
                  selectedBooking.booking_status === 'completed' && "bg-gray-50 border-gray-100",
                )}>
                  <div className="flex items-center gap-2 font-bold mb-2">
                    <CheckCircle className="w-4 h-4" />
                    {STATUS_LABELS[selectedBooking.booking_status]}
                  </div>
                  <p className="text-sm text-gray-600">
                    {STATUS_BLURBS[selectedBooking.booking_status]}
                  </p>
                </div>

                {selectedBooking.google_calendar_event_link && (
                  <a
                    href={selectedBooking.google_calendar_event_link}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="w-full py-4 bg-white border-2 border-gray-100 text-black rounded-2xl font-bold flex items-center justify-center gap-2 hover:bg-gray-50 transition-colors"
                  >
                    <ExternalLink className="w-5 h-5" />
                    View in Calendar
                  </a>
                )}
              </div>
            </div>
          ) : (
            <div className="hidden lg:flex flex-col items-center justify-center h-full text-center p-8 bg-gray-50 rounded-3xl border-2 border-dashed">
              <div className="w-16 h-16 bg-white rounded-2xl shadow-sm flex items-center justify-center mb-4">
                <Calendar className="w-8 h-8 text-gray-300" />
              </div>
              <p className="text-gray-500 font-medium">Select a booking to view details</p>
            </div>
          )}
        </div>
      </div>
    </Page>
  );
}

const BOOKING_TABS: { value: BookingStatus; label: string }[] = [
  { value: 'pending', label: 'Pending' },
  { value: 'confirmed', label: 'Confirmed' },
  { value: 'completed', label: 'Completed' },
  { value: 'cancelled', label: 'Cancelled' },
  { value: 'disputed', label: 'Disputed' },
];

const STATUS_LABELS: Record<BookingStatus, string> = {
  pending: 'Awaiting confirmation',
  confirmed: 'Confirmed',
  completed: 'Completed',
  cancelled: 'Cancelled',
  disputed: 'Disputed',
};

const STATUS_BLURBS: Record<BookingStatus, string> = {
  pending: 'The client has accepted your quote. En4tainment will confirm this once payment is arranged.',
  confirmed: 'This booking is confirmed.',
  completed: 'This booking is done.',
  cancelled: 'This booking was cancelled.',
  disputed: 'This booking is under review by En4tainment.',
};

// Enum values render in title case on the frontend; the database keeps its own
// lowercase formatting.
function titleCase(value: string) {
  return value
    .split('_')
    .map(word => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

function bookingTitle(booking: TalentBooking) {
  if (booking.venue_name) return booking.venue_name;
  if (booking.event_type) return `${titleCase(booking.event_type)} event`;
  return 'Booking';
}