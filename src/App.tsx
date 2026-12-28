import React, { useState, useEffect, useCallback, lazy, Suspense } from 'react';
import { BrowserRouter as Router, Routes, Route, Link, NavLink, Navigate, useNavigate, useLocation } from 'react-router';
import { supabase } from './supabase';
import { 
  LayoutDashboard, 
  UserCircle, 
  CalendarCheck, 
  Inbox,
  LogOut, 
  Menu, 
  X,
  Bell,
  FileText,
  Briefcase,
  ShieldCheck,
  Loader2
} from 'lucide-react';
import { cn } from './utils';
import { AnimatePresence } from 'motion/react';
import Dashboard from './components/Dashboard';
import InstallPrompt from './components/InstallPrompt';
import NotificationsPanel from './components/NotificationsPanel';
import { cldImage } from './utils/cloudinary';
import { TALENT_TERMS_VERSION } from './consent';

// Route-level code splitting.
// Dashboard stays eager: it is the "/" landing route, so lazying it would add a
// chunk round-trip on the most common entry point.
// InstallPrompt and NotificationsPanel are shell-mounted, not routed.
// ProfileEditor is the big win — it is the only file importing react-hook-form,
// @hookform/resolvers and zod, and it shares react-markdown with Agreement.
const ProfileEditor  = lazy(() => import('./components/ProfileEditor'));
const BookingManager = lazy(() => import('./components/BookingManager'));
const QuoteRequests  = lazy(() => import('./components/QuoteRequests'));
const Agreement      = lazy(() => import('./components/Agreement'));
const Contracts      = lazy(() => import('./components/Contracts'));
const Settings       = lazy(() => import('./components/Settings'));
const TermsGate      = lazy(() => import('./components/TermsGate'));

export default function App() {
  const [session, setSession] = useState<any>(null);
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const closeMenu = useCallback(() => setIsMenuOpen(false), []);
  const [isNotificationsOpen, setIsNotificationsOpen] = useState(false);
  const [notifications, setNotifications] = useState<any[]>([]);
  const [talentAvatarUrl, setTalentAvatarUrl] = useState<string | null>(null);
  // Every signed-in user must have a profiles_users row with role 'talent'
  // before any page renders. See ensureTalentAccount below.
  const [accountStatus, setAccountStatus] = useState<'checking' | 'ready'>('checking');
  const [accountError, setAccountError] = useState<string | null>(null);

  const fetchTalentAvatar = async (userId: string) => {
    try {
      const { data } = await supabase
        .from('profiles_talent')
        .select('profile_photo_url')
        .eq('user_id', userId)
        .maybeSingle();
      if (data?.profile_photo_url) {
        setTalentAvatarUrl(data.profile_photo_url);
      }
    } catch (err) {
      console.error('Error fetching talent avatar:', err);
    }
  };

  const fetchNotifications = async (userId: string) => {
    const { data, error } = await supabase
      .from('notifications')
      .select('*')
      .eq('user_id', userId)
      .eq('is_read', false)
      .order('sent_at', { ascending: false })
      .limit(20);

    if (error) {
      console.error('Error fetching notifications:', error);
      return;
    }

    setNotifications(data ?? []);
  };

  const subscribeToNotifications = (userId: string) => {
    const channel = supabase
      .channel(`notifications:${userId}`)
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'notifications',
          filter: `user_id=eq.${userId}`
        },
        (payload) => {
          setNotifications(prev => [payload.new, ...prev].slice(0, 20));
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  };

  // 1. Manage auth session
  useEffect(() => {
    supabase.auth.getSession().then(({ data: { session } }) => {
      setSession(session);
    });

    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
      setSession(session);
    });

    return () => subscription?.unsubscribe();
  }, []);

  // 2. Make sure the signed-in user has a talent account.
  // profiles_users is created by the app on first sign-in (users_insert_own
  // policy). A role chosen once is final, so an account that already holds
  // another role is refused here and signed out.
  const ROLE_CONFLICT_MESSAGE =
    "This account is currently registered as another role, and can't be used for multiple roles. Please use a different Google account to sign up here";
  const SETUP_FAILED_MESSAGE =
    "We couldn't finish setting up your account. Please try signing in again.";

  const rejectAccount = async (message: string) => {
    setAccountError(message);
    await supabase.auth.signOut();
  };

  const ensureTalentAccount = async (userId: string, email: string) => {
    const readRole = async (): Promise<string | null> => {
      const { data, error } = await supabase
        .from('profiles_users')
        .select('role')
        .eq('id', userId)
        .maybeSingle();
      if (error) throw error;
      return data?.role ?? null;
    };

    try {
      let role = await readRole();

      if (role === null) {
        const { error: insertError } = await supabase
          .from('profiles_users')
          .insert({ id: userId, email, role: 'talent' });

        if (insertError) {
          // 23505 = duplicate. Either this check ran twice (row now exists),
          // or the email already belongs to another account (still no row).
          if (insertError.code !== '23505') throw insertError;
          role = await readRole();
        } else {
          role = 'talent';
        }
      }

      if (role === 'talent') {
        setAccountStatus('ready');
      } else {
        await rejectAccount(ROLE_CONFLICT_MESSAGE);
      }
    } catch (err) {
      console.error('Account setup failed:', err);
      await rejectAccount(SETUP_FAILED_MESSAGE);
    }
  };

  useEffect(() => {
    const userId = session?.user?.id;
    setAccountStatus('checking');
    if (!userId) return;
    ensureTalentAccount(userId, session?.user?.email ?? '');
  }, [session?.user?.id]);

  // 3. Manage fetching data and subscription once the account check has passed
  useEffect(() => {
    if (!session?.user?.id || accountStatus !== 'ready') {
      setNotifications([]);
      setTalentAvatarUrl(null);
      return;
    }

    fetchNotifications(session.user.id);
    fetchTalentAvatar(session.user.id);
    const unsubscribe = subscribeToNotifications(session.user.id);

    return () => {
      unsubscribe();
    };
  }, [session?.user?.id, accountStatus]);

  const markAsRead = async (id: string) => {
    const { error } = await supabase
      .from('notifications')
      .update({ is_read: true })
      .eq('id', id);
    
    if (!error) {
      setNotifications(prev => prev.filter(n => n.id !== id));
    }
  };

  const markAllRead = async () => {
    if (!session?.user) return;
    const { error } = await supabase
      .from('notifications')
      .update({ is_read: true })
      .eq('user_id', session.user.id)
      .eq('is_read', false);
    
    if (!error) {
      setNotifications([]);
    }
  };

  const unreadCount = notifications.length;

  if (!session) {
    return (
      <div className="min-h-screen bg-[#f8f9fa] flex items-center justify-center p-4">
        <div className="max-w-md w-full bg-white rounded-[2.5rem] shadow-2xl p-10 space-y-8 text-center border border-gray-100">
          <div className="flex justify-center">
            <div className="w-24 h-24 bg-white rounded-3xl flex items-center justify-center shadow-lg border border-gray-100 overflow-hidden p-2">
              <img 
                src="/icon-512.png" 
                alt="En410" 
                className="w-full h-full object-contain" 
              />
            </div>
          </div>
          <div>
            <h1 className="text-4xl font-black tracking-tight text-gray-900">En410</h1>
            <p className="text-gray-500 mt-2 font-medium">Find a gig for you.</p>
          </div>
          {accountError && (
            <p role="alert" className="text-sm text-red-700 bg-red-50 border border-red-100 rounded-2xl p-4">
              {accountError}
            </p>
          )}
          <div className="space-y-4">
            <button 
  onClick={() => { setAccountError(null); supabase.auth.signInWithOAuth({ 
    provider: 'google',
    options: {
      scopes: 'https://www.googleapis.com/auth/calendar.events',
      redirectTo: window.location.origin + '/profile'
    }
  }); }}
  className="w-full py-4 bg-black text-white rounded-2xl font-bold text-lg hover:bg-gray-800 transition-all transform hover:scale-[1.02] active:scale-[0.98] shadow-xl"
>
  Sign in with Google
</button>
            <p className="text-xs text-gray-400">By signing in, you agree to our Terms of Service.</p>
          </div>
        </div>
      </div>
    );
  }

  if (accountStatus !== 'ready') {
    return (
      <div className="min-h-screen bg-[#f8f9fa] flex items-center justify-center p-4">
        <p className="text-gray-500 font-medium">Setting up your account…</p>
      </div>
    );
  }

  const userMetadata = session?.user?.user_metadata || {
    full_name: 'Guest Artist',
    avatar_url: 'https://ui-avatars.com/api/?name=Guest+Artist&background=random'
  };
  const userEmail = session?.user?.email || 'guest@example.com';

  return (
    <Router>
      <RedirectHandler />
      <CloseMenuOnNavigate onNavigate={closeMenu} />
      <div className="min-h-screen bg-[#f8f9fa] flex flex-col md:flex-row">
        {/* Mobile backdrop — tap outside to close */}
        {isMenuOpen && (
          <div
            onClick={closeMenu}
            className="fixed inset-0 bg-black/20 backdrop-blur-sm z-[45] md:hidden"
            aria-hidden="true"
          />
        )}
        {/* Sidebar */}
        <aside className={cn(
          "fixed inset-y-0 left-0 z-50 w-72 bg-white border-r transition-transform duration-300 md:relative md:translate-x-0",
          isMenuOpen ? "translate-x-0" : "-translate-x-full"
        )}>
          <div className="h-full flex flex-col p-6">
            <div className="flex items-center justify-between mb-10 px-2">
              <div className="flex items-center gap-3">
                <div className="w-12 h-12 bg-white rounded-xl flex items-center justify-center border border-gray-100 overflow-hidden p-1">
                  <img 
                    src="/icon-512.png" 
                    alt="En410" 
                    className="w-full h-full object-contain" 
                  />
                </div>
                <span className="text-2xl font-black tracking-tighter">En410</span>
              </div>
              <button onClick={() => setIsMenuOpen(false)} className="md:hidden">
                <X className="w-6 h-6" />
              </button>
            </div>

              <nav className="flex-1 space-y-2">
                <NavItem to="/" icon={<LayoutDashboard className="w-5 h-5" />} label="Dashboard" />
                <NavItem to="/profile" icon={<UserCircle className="w-5 h-5" />} label="My Profile" />
                <NavItem to="/requests" icon={<Inbox className="w-5 h-5" />} label="Requests" />
                <NavItem to="/bookings" icon={<CalendarCheck className="w-5 h-5" />} label="Bookings" />
                <NavItem to="/contracts" icon={<Briefcase className="w-5 h-5" />} label="Contracts" />
                <NavItem to="/agreement" icon={<ShieldCheck className="w-5 h-5" />} label="Agreement" />
              </nav>

            <div className="pt-6 border-t mt-auto">
              <div className="flex items-center gap-3 px-4 py-3 mb-4 bg-gray-50 rounded-2xl">
                <img 
                  src={cldImage(talentAvatarUrl, 'avatar') || userMetadata.avatar_url} 
                  className="w-10 h-10 rounded-full border-2 border-white shadow-sm"
                  alt="Avatar"
                  decoding="async"
                />
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-bold truncate">{userMetadata.full_name}</p>
                  <p className="text-xs text-gray-500 truncate">{userEmail}</p>
                </div>
              </div>
              <button 
                onClick={() => supabase.auth.signOut()}
                className="w-full flex items-center gap-3 px-4 py-3 text-red-600 hover:bg-red-50 rounded-2xl transition-colors font-bold text-sm"
              >
                <LogOut className="w-5 h-5" />
                Sign Out
              </button>
              <p className="mt-2 px-4 text-[10px] text-gray-400 tabular-nums">
                build {__BUILD_ID__}
              </p>
            </div>
          </div>
        </aside>

        {/* Main Content */}
        <main className="flex-1 min-w-0 overflow-auto">
          {/* Header */}
          <header className="h-20 bg-white/80 backdrop-blur-md border-b sticky top-0 z-40 px-8 flex items-center justify-between">
            <button onClick={() => setIsMenuOpen(true)} className="md:hidden p-2 hover:bg-gray-100 rounded-lg">
              <Menu className="w-6 h-6" />
            </button>
            <div className="hidden md:block">
              <h2 className="text-sm font-bold text-gray-400 uppercase tracking-widest">Artist Portal</h2>
            </div>
            <div className="flex items-center gap-4">
              <button 
                onClick={() => setIsNotificationsOpen(true)}
                className="p-2 text-gray-400 hover:text-black transition-colors relative"
              >
                <Bell className="w-6 h-6" />
                {unreadCount > 0 && (
                  <span className="absolute top-2 right-2 min-w-[18px] h-[18px] bg-red-500 rounded-full border-2 border-white text-[10px] font-bold text-white flex items-center justify-center px-1">
                    {unreadCount}
                  </span>
                )}
              </button>
              <div className="h-8 w-[1px] bg-gray-200 mx-2"></div>
              <Link to="/settings" className="flex items-center gap-2 group">
                <span className="text-sm font-bold group-hover:text-emerald-600 transition-colors">Settings</span>
              </Link>
            </div>
          </header>

            <div>
              <AnimatePresence mode="wait">
                <Suspense fallback={<RouteFallback />}>
                  <Routes>
                    <Route path="/" element={<Dashboard />} />
                    <Route path="/profile" element={<ProfileEditor />} />
                    <Route path="/settings" element={<Settings />} />
                    <Route path="/requests" element={<QuoteRequests />} />
                    <Route path="/bookings" element={<BookingManager />} />
                    <Route path="/contracts" element={<Contracts />} />
                    <Route path="/agreement" element={<Agreement />} />
                    <Route path="*" element={<Navigate to="/" replace />} />
                  </Routes>
                </Suspense>
              </AnimatePresence>
            </div>
        </main>
      </div>

      <NotificationsPanel 
        isOpen={isNotificationsOpen}
        onClose={() => setIsNotificationsOpen(false)}
        notifications={notifications}
        onMarkRead={markAsRead}
        onMarkAllRead={markAllRead}
      />
      {TALENT_TERMS_VERSION && (
        <Suspense fallback={null}>
          <TermsGate userId={session.user.id} />
        </Suspense>
      )}
      <InstallPrompt />
    </Router>
  );
}
function CloseMenuOnNavigate({ onNavigate }: { onNavigate: () => void }) {
  const { pathname } = useLocation();
  useEffect(() => {
    onNavigate();
  }, [pathname, onNavigate]);
  return null;
}
function RouteFallback() {
  return (
    <div
      className="flex items-center justify-center py-24"
      role="status"
      aria-label="Loading page"
    >
      <Loader2 className="w-6 h-6 animate-spin text-gray-400" />
    </div>
  );
}
function NavItem({ to, icon, label }: { to: string; icon: React.ReactNode; label: string }) {
  return (
    <NavLink 
      to={to}
      className={({ isActive }) => cn(
        "flex items-center gap-3 px-4 py-3 rounded-2xl transition-all font-bold text-sm",
        isActive 
          ? "bg-emerald-500 text-white shadow-lg shadow-emerald-200" 
          : "text-gray-500 hover:bg-gray-100 hover:text-black"
      )}
    >
      {icon}
      {label}
    </NavLink>
  );
}

function RedirectHandler() {
  const navigate = useNavigate();
  const location = useLocation();
  const [hasRedirected, setHasRedirected] = useState(false);

  useEffect(() => {
    if (location.pathname !== '/') {
      setHasRedirected(true);
    } else if (!hasRedirected && location.pathname === '/') {
      navigate('/profile');
      setHasRedirected(true);
    }
  }, [hasRedirected, location.pathname, navigate]);

  return null;
}
