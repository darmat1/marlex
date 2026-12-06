import React, { useState, useEffect, useCallback } from 'react';
import { Header } from './components/layout/Header';
import { StudioLayout } from './components/studio/StudioLayout';
import { MultiChannelTabs } from './components/channels/MultiChannelTabs';
import { SettingsModal } from './components/settings/SettingsModal';
import { AuthScreen } from './components/auth/AuthScreen';
import { OAuthConsent } from './components/auth/OAuthConsent';
import { LandingPage } from './components/landing/LandingPage';
import { UpdateBanner } from './components/updater/UpdateBanner';
import { useSession } from './lib/auth-client';
import { useMarlexStore } from './lib/store/useMarlexStore';
import { isElectron } from './lib/runtime';
import { RefreshCw } from 'lucide-react';
import { PostsPage } from './components/posts/PostsPage';
import { AdminPage } from './components/posts/AdminPage';
import type { AppTab } from './components/layout/Header';
import { api, setPostsToken, type Me } from './lib/posts-api';

export function App() {
  const inElectron = isElectron();
  const searchParams = typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null;
  const isStandalonePWA = typeof window !== 'undefined' && window.matchMedia('(display-mode: standalone)').matches;
  const isAppRoute = typeof window !== 'undefined' && (
    window.location.pathname.startsWith('/app') || 
    window.location.pathname.startsWith('/studio') ||
    searchParams?.get('app') === 'true' ||
    isStandalonePWA
  );

  // If in standard web browser and not on /app, show high-converting Marketing Landing Page
  if (!inElectron && !isAppRoute) {
    return <LandingPage />;
  }

  const { data: session, isPending, error, refetch } = useSession();
  const [activeTab, setActiveTab] = useState<AppTab>('studio');
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [authTimedOut, setAuthTimedOut] = useState(false);
  const [isOfflineMode, setIsOfflineMode] = useState(false);

  const { syncUserWithProjects } = useMarlexStore();

  // Sync active project and team owner with authenticated user credentials
  useEffect(() => {
    if (session?.user) {
      syncUserWithProjects(session.user);
    }
  }, [session?.user, syncUserWithProjects]);

  // Post generator (Supabase Edge Function posts-api): authorised by the better-auth session token.
  const [me, setMe] = useState<Me | null>(null);
  const loadMe = useCallback(() => {
    api<Me>('/me').then(setMe).catch(() => setMe(null));
  }, []);
  const sessionToken = session?.session?.token ?? null;
  useEffect(() => {
    setPostsToken(sessionToken);
    if (sessionToken) loadMe();
    else setMe(null);
  }, [sessionToken, loadMe]);

  // Safety timeout to prevent hanging on initial load if server is warming up
  useEffect(() => {
    const timer = setTimeout(() => {
      setAuthTimedOut(true);
    }, 1200);
    return () => clearTimeout(timer);
  }, []);

  // 1. Loading splash screen while verifying session with Better Auth / Supabase
  if (isPending && !authTimedOut && !isOfflineMode) {
    return (
      <div className="flex flex-col items-center justify-center h-screen w-screen bg-zinc-950 text-zinc-100 select-none font-sans">
        <div className="w-16 h-16 rounded-2xl bg-gradient-to-br from-amber-500 to-amber-700 flex items-center justify-center shadow-2xl shadow-amber-500/20 font-black text-zinc-950 text-3xl mb-6 animate-pulse">
          M
        </div>
        <div className="flex items-center gap-2 text-xs text-zinc-400 font-mono">
          <RefreshCw className="w-3.5 h-3.5 animate-spin text-amber-400" />
          <span>Синхронизация сессии Marlex...</span>
        </div>
      </div>
    );
  }

  // 2. Authentication Gate: If NOT logged in, show AuthScreen
  if (!session?.user && !isOfflineMode) {
    return (
      <AuthScreen
        onSuccess={() => {
          refetch();
        }}
        onOfflineContinue={() => {
          setIsOfflineMode(true);
          syncUserWithProjects({
            id: 'usr_local',
            name: 'Локальный пользователь',
            email: 'local@marlex.studio',
          });
        }}
      />
    );
  }

  // OAuth consent for a member's agent (MCP, ADR-013): better-auth sends the browser here after sign-in.
  if (window.location.pathname.startsWith('/app/oauth/consent')) return <OAuthConsent />;

  // 3. Fully Authenticated Workspace
  return (
    <div className="flex flex-col h-screen w-screen bg-zinc-950 text-zinc-100 overflow-hidden font-sans">
      {/* In-App Auto-Updater Notification Banner */}
      <UpdateBanner />

      {/* Top Application Bar with User Profile */}
      <Header
        user={session?.user || { id: 'usr_local', name: 'Локальный пользователь', email: 'local@marlex.studio' }}
        onOpenSettings={() => setIsSettingsOpen(true)}
        activeTab={activeTab}
        setActiveTab={setActiveTab}
        showPosts={!!me?.member}
        showAdmin={!!me?.superadmin}
      />

      {/* Main Studio Views */}
      <main className="flex-1 flex overflow-hidden">
        {activeTab === 'studio' && <StudioLayout />}
        {activeTab === 'channels' && <MultiChannelTabs />}
        {activeTab === 'posts' && me?.member && <PostsPage me={me} onMeChange={loadMe} />}
        {activeTab === 'admin' && me?.superadmin && <AdminPage />}
      </main>

      {/* LLM & Global App Settings Modal */}
      <SettingsModal
        isOpen={isSettingsOpen}
        onClose={() => setIsSettingsOpen(false)}
      />
    </div>
  );
}

export default App;

