import React, { useState, useEffect } from 'react';
import { supabase, Earning } from '../supabase';
import { TrendingUp, Calendar, MapPin, DollarSign, ArrowUpRight, Loader2, Star, CheckCircle2, Clock } from 'lucide-react';
import { format } from 'date-fns';
import { formatCurrency } from '../utils';
import CalendarPreview from './CalendarPreview';
import StatCard from './StatCard';
import Page from './Page';

export default function Dashboard() {
  const [loading, setLoading] = useState(true);
  const [stats, setStats] = useState({
    upcomingGigs: 0,
    completedGigs: 0,
    rating: null as { average: number; count: number } | null,
    totalEarnings: 0,
  });
  const [recentTransactions, setRecentTransactions] = useState<any[]>([]);
  const [failed, setFailed] = useState({ bookings: false, earnings: false });

  useEffect(() => {
    fetchDashboardData();
  }, []);

  async function fetchDashboardData() {
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return;

    // bookings.talent_id and talent_payout_transactions.talent_id reference
    // profiles_talent.id, NOT the auth user id. Filtering on user.id matched
    // nothing and returned zero rows silently.
    const { data: talentProfile, error: profileError } = await supabase
      .from('profiles_talent')
      .select('id')
      .eq('user_id', user.id)
      .maybeSingle();

    if (profileError) {
      console.error('profiles_talent read failed', profileError);
      setFailed({ bookings: true, earnings: true });
      setLoading(false);
      return;
    }

    if (!talentProfile) {
      setLoading(false);
      return;
    }
    const talentId = talentProfile.id;

    // Fetch Bookings for stats
    const { data: bookingsData, error: bookingsError } = await supabase
      .from('bookings')
      .select('booking_status')
      .eq('talent_id', talentId);

    if (bookingsError) {
      console.error('bookings read failed', bookingsError);
      setFailed(prev => ({ ...prev, bookings: true }));
    }

    if (bookingsData) {
      // booking_status enum: pending, confirmed, cancelled, completed, disputed.
      // 'in_progress' is not a member and never matched anything.
      const upcoming = bookingsData.filter(b => b.booking_status === 'confirmed').length;
      const completed = bookingsData.filter(b => b.booking_status === 'completed').length;
      
      setStats(prev => ({
        ...prev,
        upcomingGigs: upcoming,
        completedGigs: completed,
      }));
    }

    // Fetch Earnings
    const { data: earningsData, error: earningsError } = await supabase
      .from('talent_payout_transactions')
      .select('*')
      .eq('talent_id', talentId)
      .order('created_at', { ascending: false });

    if (earningsError) {
      console.error('talent_payout_transactions read failed', earningsError);
      setFailed(prev => ({ ...prev, earnings: true }));
    }

    if (earningsData) {
      const total = earningsData.reduce((sum, t) => sum + (Number(t.amount) || 0), 0);
      setStats(prev => ({ ...prev, totalEarnings: total }));
      setRecentTransactions(earningsData.slice(0, 5));
    }

    // talent_stats carries one row per rated talent. No row, or rating_count 0,
    // means genuinely unrated - which is not the same as a rating of zero.
    const { data: statsRow, error: statsError } = await supabase
      .from('talent_stats')
      .select('rating_average, rating_count')
      .eq('talent_id', talentId)
      .maybeSingle();

    if (statsError) {
      console.error('talent_stats read failed', statsError);
    } else if (statsRow && (statsRow.rating_count ?? 0) > 0 && statsRow.rating_average != null) {
      setStats(prev => ({
        ...prev,
        rating: {
          average: Number(statsRow.rating_average),
          count: Number(statsRow.rating_count),
        },
      }));
    }

    setLoading(false);
  }

  if (loading) return <div className="flex items-center justify-center h-64"><Loader2 className="animate-spin" /></div>;

  return (
    <Page width="wide" className="space-y-8">
      <div className="flex items-center justify-between">
        <h1 className="text-4xl font-bold tracking-tight">Artist Dashboard</h1>
        <div className="text-sm text-gray-500 hidden sm:block">Welcome back, {format(new Date(), 'MMMM do')}</div>
      </div>

      {/* Stats Grid */}
      <div className="@container">
        <div className="grid grid-cols-1 @sm:grid-cols-2 @4xl:grid-cols-4 gap-4 @sm:gap-6">
          <StatCard
            tone="dark"
            icon={<Clock className="w-6 h-6" />}
            value={failed.bookings ? 'Unavailable' : String(stats.upcomingGigs)}
            caption="Confirmed events"
          />
          <StatCard
            tone="accent"
            icon={<CheckCircle2 className="w-6 h-6" />}
            value={failed.bookings ? 'Unavailable' : String(stats.completedGigs)}
            caption="Delivered"
          />
          <StatCard
            tone="plain"
            iconClassName="bg-emerald-50"
            icon={<DollarSign className="w-6 h-6 text-emerald-600" />}
            value={failed.earnings ? 'Unavailable' : formatCurrency(stats.totalEarnings)}
            caption="Total payouts"
          />
          <StatCard
            tone="plain"
            iconClassName="bg-yellow-50"
            icon={<Star className="w-6 h-6 text-yellow-500 fill-yellow-500" />}
            value={stats.rating ? stats.rating.average.toFixed(1) : 'No ratings yet'}
            caption={
              stats.rating
                ? `From ${stats.rating.count} ${stats.rating.count === 1 ? 'rating' : 'ratings'}`
                : 'After your first completed gig'
            }
          />
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
        <div className="lg:col-span-2">
          <CalendarPreview />
        </div>
        <div className="lg:col-span-1 space-y-8">
          {/* Recent Earnings Widget */}
          <div className="bg-white border p-8 rounded-[2rem] shadow-sm">
            <div className="flex items-center justify-between mb-6">
              <h2 className="text-xl font-bold">Recent Earnings</h2>
              <TrendingUp className="w-5 h-5 text-emerald-600" />
            </div>
            <div className="space-y-4">
              {recentTransactions.length === 0 ? (
                <p className="text-gray-500 text-sm italic">No transactions yet.</p>
              ) : (
                recentTransactions.map((t, i) => (
                  <div key={i} className="flex items-center justify-between p-3 bg-gray-50 rounded-2xl">
                    <div>
                      <p className="text-sm font-bold">{t.venue_name || 'Gig Payment'}</p>
                      <p className="text-[10px] text-gray-400 font-medium">{format(new Date(t.created_at), 'MMM d, yyyy')}</p>
                    </div>
                    <div className="text-sm font-black text-emerald-600">
                      +{formatCurrency(t.amount)}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      </div>
    </Page>
  );
}
