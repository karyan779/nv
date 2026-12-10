import React, { useState, useEffect } from 'react';
import { Lock, Crown, ArrowRight } from 'lucide-react';
import {
  INITIAL_HISTORY_JOBS,
  FREE_DAILY_VIDEO_LIMIT,
  parsePersistedAuthUser,
  getClientAuthHeaders,
  shouldAutoRedirectAuthenticatedRoot,
  normalizePlanIdToTier,
  isOwnerAdminEmail,
  type PersistedAuthUser,
  type CreditPlanId,
  type RecapJobRecord
} from './utils/recapEngine';
import { attachGlobalUiSoundListeners } from './utils/soundEffects';
import {
  SidebarAndHeader,
  type AppRoute
} from './components/SidebarAndHeader';
import {
  FreeRecapStudio,
  type RightInspectorTab
} from './components/FreeRecapStudio';
import { LongFormStudio } from './components/LongFormStudio';
import { OriginalRecapAutoFlowView } from './components/OriginalRecapAutoFlowView';
import { DubVideoRecapView } from './components/DubVideoRecapView';
import {
  SttStudioView,
  HistoryView,
  WalletView,
  SettingsView,
  LandingView,
  SignInModal,
  type AuthenticatedUserPayload
} from './components/SecondaryViews';
import { AdminPanelView } from './components/AdminPanelView';
import { SiteNotificationBanner } from './components/SiteNotificationBanner';
import {
  firebaseSignOut,
  waitForCurrentFirebaseUser,
  subscribeFirebaseAuthState
} from './firebase';

const AUTH_TOKEN_KEY = 'ttak_auth_token';
const AUTH_USER_CACHE_KEY = 'ttak_auth_user_cache';

type AuthUserState = PersistedAuthUser;

function readInitialPersistedSession(): {
  user: AuthUserState | null;
  token: string | null;
} {
  if (typeof window === 'undefined') return { user: null, token: null };
  let cachedUserJson: string | null = null;
  let storedToken: string | null = null;
  try {
    cachedUserJson = localStorage.getItem(AUTH_USER_CACHE_KEY);
    storedToken = localStorage.getItem(AUTH_TOKEN_KEY);
  } catch {}
  const cookieString = typeof document !== 'undefined' ? document.cookie : '';
  return parsePersistedAuthUser({ cachedUserJson, storedToken, cookieString });
}

function persistClientAuthSession(user: AuthUserState, token?: string | null) {
  const userJson = JSON.stringify({
    userId: user.userId,
    name: user.name,
    email: user.email,
    provider: user.provider || 'google',
    photoUrl: user.photoUrl
  });
  try {
    if (token) {
      localStorage.setItem(AUTH_TOKEN_KEY, token);
    }
    localStorage.setItem(AUTH_USER_CACHE_KEY, userJson);
  } catch {}
  try {
    const maxAge = 365 * 24 * 3600;
    if (token) {
      document.cookie = `ttak_auth_token=${encodeURIComponent(token)}; path=/; max-age=${maxAge}; SameSite=Lax`;
    }
    document.cookie = `ttak_auth_user=${encodeURIComponent(userJson)}; path=/; max-age=${maxAge}; SameSite=Lax`;
  } catch {}
}

function clearClientAuthSession() {
  try {
    localStorage.removeItem(AUTH_TOKEN_KEY);
    localStorage.removeItem(AUTH_USER_CACHE_KEY);
  } catch {}
  try {
    document.cookie = 'ttak_auth_token=; path=/; max-age=0; SameSite=Lax';
    document.cookie = 'ttak_auth_user=; path=/; max-age=0; SameSite=Lax';
  } catch {}
}

export default function App() {
  // Default to Dark theme matching TTAK MOVIE RECAP studio aesthetics, with instant Light/Dark toggle
  const [isDark, setIsDark] = useState<boolean>(true);
  const [uiLang, setUiLang] = useState<'my' | 'en'>('my');

  // Synchronously hydrate user from localStorage / cookie / signed token so page reloads on ttak.site never flash or log out
  const [authUser, setAuthUser] = useState<AuthUserState | null>(() => {
    return readInitialPersistedSession().user;
  });
  const [isAuthChecking, setIsAuthChecking] = useState<boolean>(() => {
    return readInitialPersistedSession().user === null;
  });
  const [signInModalOpen, setSignInModalOpen] = useState<boolean>(false);
  const [signInModalMode, setSignInModalMode] = useState<'signin' | 'signup'>('signup');
  const [banNoticeMsg, setBanNoticeMsg] = useState<string>('');

  // Default directly to /app/free-recap with ?tab=history or ?tab=settings support
  const [currentRoute, setCurrentRoute] = useState<AppRoute>(() => {
    const p = window.location.pathname;
    const initialUser = readInitialPersistedSession().user;
    if (shouldAutoRedirectAuthenticatedRoot(p, Boolean(initialUser))) {
      return '/app/free-recap';
    }
    if (p === '/app/long-form' || p === '/stt') {
      return '/app/captions-only';
    }
    if (
      p === '/app' ||
      p === '/app/captions-only' ||
      p === '/app/original-recap' ||
      p === '/app/dub-video-recap' ||
      p === '/history' ||
      p === '/wallet' ||
      p === '/settings' ||
      p === '/admin' ||
      p === '/'
    ) {
      return p as AppRoute;
    }
    return '/app/free-recap';
  });

  const [inspectorTab, setInspectorTab] = useState<RightInspectorTab>(() => {
    const params = new URLSearchParams(window.location.search);
    const t = params.get('tab');
    if (t === 'history' || t === 'settings') return t;
    return 'settings';
  });

  const [historyJobs, setHistoryJobs] = useState<RecapJobRecord[]>(INITIAL_HISTORY_JOBS);

  // Free Mode: strictly 5 videos per day (max 2:40 minutes per video)
  const [freeRemaining, setFreeRemaining] = useState<number>(FREE_DAILY_VIDEO_LIMIT);
  // Paid Mode (Unlimited): strictly verified by server (/api/user/credits)
  const [isPaidMode, setIsPaidMode] = useState<boolean>(false);
  const [proCredits, setProCredits] = useState<number>(0);
  const [activePlanId, setActivePlanId] = useState<CreditPlanId | 'free'>('free');

  const activeUserId = authUser?.userId || '';
  const userEmail = authUser?.email || '';
  const userName = authUser?.name || '';

  // Keep browser URL bar in sync if root `/` auto-redirected to `/app/free-recap` for an already signed-in user
  useEffect(() => {
    if (authUser && shouldAutoRedirectAuthenticatedRoot(window.location.pathname, true)) {
      setCurrentRoute('/app/free-recap');
      window.history.replaceState({}, '', `/app/free-recap?tab=${inspectorTab}`);
    }
  }, [authUser, inspectorTab]);

  // Verify stored session token with backend on initial load, with silent Firebase Google restore
  useEffect(() => {
    let isMounted = true;

    const exchangeFirebaseUserForSession = async (fbUser: {
      email?: string | null;
      getIdToken: () => Promise<string>;
    }): Promise<boolean> => {
      if (!fbUser || !fbUser.email) return false;
      try {
        const idToken = await fbUser.getIdToken();
        if (!idToken) return false;
        const gRes = await fetch('/api/auth/google', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ idToken })
        });
        const gData = await gRes.json();
        if (gRes.status === 403 && gData?.banned) {
          firebaseSignOut().catch(() => {});
          clearClientAuthSession();
          if (isMounted) {
            setAuthUser(null);
            setIsPaidMode(false);
            setProCredits(0);
            setActivePlanId('free');
            setBanNoticeMsg(
              gData.error ||
                'ဤ Gmail အကောင့်ကို Admin မှ အပြီးပိတ်ပင်ထားပါသည် (Account Permanently Banned)။'
            );
            setSignInModalMode('signin');
            setSignInModalOpen(true);
          }
          return false;
        }
        if (gRes.ok && gData.ok && gData.user && gData.token) {
          persistClientAuthSession(gData.user, gData.token);
          if (isMounted) {
            setAuthUser(gData.user);
            setSignInModalOpen(false);
          }
          return true;
        }
      } catch {}
      return false;
    };

    const trySilentFirebaseRestore = async (): Promise<boolean> => {
      const fbUser = await waitForCurrentFirebaseUser();
      if (!fbUser || !fbUser.email) return false;
      return exchangeFirebaseUserForSession(fbUser);
    };

    const handleBannedKickout = (msg?: string) => {
      firebaseSignOut().catch(() => {});
      clearClientAuthSession();
      if (isMounted) {
        setAuthUser(null);
        setIsPaidMode(false);
        setProCredits(0);
        setActivePlanId('free');
        setBanNoticeMsg(
          msg ||
            'ဤ Gmail အကောင့်ကို Admin မှ အပြီးပိတ်ပင်ထားပါသည် (Account Permanently Banned)။'
        );
        setSignInModalMode('signin');
        setSignInModalOpen(true);
      }
    };

    const verifySession = async () => {
      const initialPersisted = readInitialPersistedSession();
      try {
        const token = initialPersisted.token;

        if (token) {
          const headers: Record<string, string> = {
            Authorization: `Bearer ${token}`,
            'x-auth-token': token
          };
          const res = await fetch('/api/auth/me', { headers });
          if (res.status === 403) {
            const errData = await res.json().catch(() => ({}));
            if (errData?.banned) {
              handleBannedKickout(errData.error);
              return;
            }
          }
          if (res.ok) {
            const data = await res.json();
            if (isMounted && data.ok && data.user) {
              persistClientAuthSession(data.user, data.token || token);
              setAuthUser(data.user);
              setSignInModalOpen(false);
              return;
            }
          }
        }

        // Before asking the user to sign in, check if Firebase Auth already persists Google login
        const restored = await trySilentFirebaseRestore();
        if (restored) return;

        clearClientAuthSession();
        if (isMounted) {
          setAuthUser(null);
          if (window.location.pathname !== '/admin') {
            setSignInModalMode('signup');
            setSignInModalOpen(true);
          }
        }
      } catch {
        // Network offline / server starting up: try silent Firebase restore
        const restored = await trySilentFirebaseRestore();
        if (restored) return;
        if (isMounted && window.location.pathname !== '/admin') {
          setSignInModalMode('signup');
          setSignInModalOpen(true);
        }
      } finally {
        if (isMounted) setIsAuthChecking(false);
      }
    };

    verifySession();

    const unsubFirebase = subscribeFirebaseAuthState((fbUser) => {
      if (!fbUser || !fbUser.email) return;
      const currentPersisted = readInitialPersistedSession();
      if (!currentPersisted.user || !currentPersisted.token) {
        exchangeFirebaseUserForSession(fbUser).catch(() => {});
      }
    });

    return () => {
      isMounted = false;
      unsubFirebase();
    };
  }, []);

  // Auto-sync real-time Paid Mode (Unlimited) & Free Quota status strictly from server
  useEffect(() => {
    if (!activeUserId) {
      setIsPaidMode(false);
      setProCredits(0);
      setActivePlanId('free');
      return;
    }

    let isMounted = true;
    const syncCredits = async () => {
      try {
        const res = await fetch(`/api/user/credits?userId=${encodeURIComponent(activeUserId)}`, {
          headers: getClientAuthHeaders()
        });
        const data = await res.json();
        if (res.status === 403 && data?.banned) {
          firebaseSignOut().catch(() => {});
          clearClientAuthSession();
          if (isMounted) {
            setAuthUser(null);
            setIsPaidMode(false);
            setProCredits(0);
            setActivePlanId('free');
            setBanNoticeMsg(
              data.error ||
                'ဤ Gmail အကောင့်ကို Admin မှ အပြီးပိတ်ပင်ထားပါသည် (Account Permanently Banned)။'
            );
            setSignInModalMode('signin');
            setSignInModalOpen(true);
          }
          return;
        }
        if (isMounted && data.ok) {
          const paid = Boolean(
            data.isPaidMode ||
              data.unlimited ||
              (typeof data.credits === 'number' && data.credits > 0) ||
              (data.activePlanId && data.activePlanId !== 'free')
          );
          setIsPaidMode(paid);
          setProCredits(typeof data.credits === 'number' ? data.credits : paid ? 999999 : 0);
          if (typeof data.freeRemaining === 'number') {
            setFreeRemaining(data.freeRemaining);
          }
          if (data.activePlanId && data.activePlanId !== 'free') {
            setActivePlanId(data.activePlanId as CreditPlanId);
          } else {
            setActivePlanId(paid ? 'creator-pro' : 'free');
          }
        }
      } catch {}
    };

    syncCredits();
    const timer = setInterval(syncCredits, 3000);
    return () => {
      isMounted = false;
      clearInterval(timer);
    };
  }, [activeUserId]);

  // Attach global tactile UI sound effects on screen taps, switches, and selects
  useEffect(() => {
    const detach = attachGlobalUiSoundListeners();
    return detach;
  }, []);

  // Sync dark class on <html>
  useEffect(() => {
    const root = document.documentElement;
    if (isDark) {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
  }, [isDark]);

  // Sync route and ?tab= query param in browser URL bar without full reload
  const handleNavigate = (route: AppRoute, tab?: RightInspectorTab) => {
    setCurrentRoute(route);
    if (tab) setInspectorTab(tab);
    const url =
      route === '/app/free-recap' || route === '/app'
        ? `${route}?tab=${tab || inspectorTab}`
        : route;
    window.history.replaceState({}, '', url);
  };

  const handleOpenAuthModal = (mode: 'signin' | 'signup' = 'signin') => {
    setSignInModalMode(mode);
    setSignInModalOpen(true);
  };

  const handleAuthSuccess = (user: AuthenticatedUserPayload) => {
    const nextUser: AuthUserState = {
      userId: user.userId,
      name: user.name,
      email: user.email,
      provider: user.provider
    };
    persistClientAuthSession(nextUser, user.token);
    setAuthUser(nextUser);
    setSignInModalOpen(false);
    if (currentRoute === '/') {
      handleNavigate('/app/free-recap', 'settings');
    }
  };

  const handleSignOut = async () => {
    try {
      await firebaseSignOut();
      const token = readInitialPersistedSession().token;
      if (token) {
        await fetch('/api/auth/logout', {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}` }
        });
      }
    } catch {}
    clearClientAuthSession();
    setAuthUser(null);
    setIsPaidMode(false);
    setProCredits(0);
    setActivePlanId('free');
    setSignInModalMode('signin');
    setSignInModalOpen(true);
  };

  const handleTabChange = (tab: RightInspectorTab) => {
    setInspectorTab(tab);
    if (currentRoute === '/app/free-recap' || currentRoute === '/app') {
      window.history.replaceState({}, '', `${currentRoute}?tab=${tab}`);
    }
  };

  const handleSaveJob = (
    newJob: RecapJobRecord,
    _creditCostUsed = 0,
    serverDeductedInfo?: { serverDeducted?: boolean; remainingCredits?: number }
  ) => {
    setHistoryJobs((prev) => [newJob, ...prev]);
    if (currentRoute === '/app/free-recap') {
      setFreeRemaining((prev) => Math.max(0, prev - 1));
      if (activeUserId) {
        fetch('/api/user/free-usage', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...getClientAuthHeaders() },
          body: JSON.stringify({ userId: activeUserId })
        })
          .then((r) => r.json())
          .then((d) => {
            if (d?.ok && typeof d.freeRemaining === 'number') {
              setFreeRemaining(d.freeRemaining);
            }
          })
          .catch(() => {});
      }
    } else if (activeUserId && !serverDeductedInfo?.serverDeducted) {
      // Paid Mode is UNLIMITED (0 credit deduction) — notify server only for usage logging
      fetch('/api/user/deduct-credits', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...getClientAuthHeaders() },
        body: JSON.stringify({ userId: activeUserId, amount: 0 })
      })
        .then((r) => r.json())
        .then((d) => {
          if (d?.ok) {
            if (typeof d.isPaidMode === 'boolean') setIsPaidMode(d.isPaidMode);
            if (typeof d.credits === 'number') setProCredits(d.credits);
          }
        })
        .catch(() => {});
    }
  };

  const handleDeleteJob = (jobId: string) => {
    setHistoryJobs((prev) => prev.filter((j) => j.id !== jobId));
  };

  if (isAuthChecking && currentRoute !== '/admin') {
    return (
      <div className="flex h-dvh w-full items-center justify-center bg-[#090C10] text-white">
        <div className="flex flex-col items-center gap-3">
          <div className="size-9 animate-spin rounded-full border-2 border-amber-400/25 border-t-amber-400" />
          <span className="text-xs font-medium text-slate-400 tracking-wide">TTAK MOVIE RECAP…</span>
        </div>
      </div>
    );
  }

  // Gate all non-admin routes until user has signed up / logged in
  if ((!authUser && currentRoute !== '/admin') || currentRoute === '/') {
    return (
      <>
        {banNoticeMsg && (
          <div className="fixed top-3 left-1/2 z-[120] -translate-x-1/2 max-w-md w-[92%] rounded-2xl border border-red-500/40 bg-red-950/95 px-4 py-3 text-xs font-bold text-red-100 shadow-2xl flex items-center justify-between gap-3">
            <span>🚫 {banNoticeMsg}</span>
            <button
              type="button"
              onClick={() => setBanNoticeMsg('')}
              className="rounded-lg bg-red-500/20 px-2 py-1 text-[10px] hover:bg-red-500/30 cursor-pointer shrink-0"
            >
              OK
            </button>
          </div>
        )}
        <SiteNotificationBanner uiLang={uiLang} />
        <LandingView
          onNavigate={(r) => {
            if (r === '/admin') {
              handleNavigate('/admin');
              return;
            }
            if (!authUser) {
              handleOpenAuthModal('signup');
              return;
            }
            handleNavigate(r);
          }}
          onOpenSignIn={(mode) => handleOpenAuthModal(mode || 'signup')}
        />
        <SignInModal
          isOpen={signInModalOpen}
          onClose={() => setSignInModalOpen(false)}
          initialMode={signInModalMode}
          canDismiss={true}
          onSignInSuccess={handleAuthSuccess}
        />
      </>
    );
  }

  return (
    <div className="flex h-dvh w-full flex-col overflow-hidden bg-[#F7F6F2] dark:bg-[#090C10]">
      <SiteNotificationBanner uiLang={uiLang} />
      <SidebarAndHeader
        currentRoute={currentRoute}
        onNavigate={(r) => handleNavigate(r)}
        uiLang={uiLang}
        onChangeUiLang={setUiLang}
        isDark={isDark}
        onToggleTheme={() => setIsDark(!isDark)}
        freeRemaining={freeRemaining}
        freeLimit={FREE_DAILY_VIDEO_LIMIT}
        proCredits={proCredits}
        isPaidMode={isPaidMode}
        activePlanId={activePlanId}
        userEmail={userEmail}
        userName={userName}
        userId={activeUserId}
        onOpenSignIn={() => handleOpenAuthModal('signin')}
        onSignOut={handleSignOut}
      >
        {(() => {
          const isAdminUser = isOwnerAdminEmail(userEmail);
          const userTier = normalizePlanIdToTier(activePlanId, isPaidMode || proCredits > 0, userEmail);
          const renderTierLockGate = (opts: {
            requiredTier: 'pro' | 'pro-max';
            titleMy: string;
            titleEn: string;
            descMy: string;
            descEn: string;
            highlightsMy: string[];
          }) => {
            const isMaxOnly = opts.requiredTier === 'pro-max';
            return (
              <div className="flex h-full w-full items-center justify-center overflow-y-auto p-4 sm:p-8">
                <div className="w-full max-w-lg rounded-3xl border border-amber-500/35 bg-white dark:bg-[#111720] p-6 sm:p-8 shadow-xl space-y-5 text-center">
                  <div className="mx-auto flex size-14 items-center justify-center rounded-2xl bg-amber-500/15 text-amber-500 ring-1 ring-amber-500/30">
                    {isMaxOnly ? <Crown className="size-7" /> : <Lock className="size-7" />}
                  </div>
                  <div className="space-y-1.5">
                    <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-3 py-1 text-[11px] font-extrabold uppercase tracking-wide text-amber-600 dark:text-amber-400">
                      {isMaxOnly ? '🔒 PRO MAX (45,000 MMK)' : '🔒 PRO (25,000 MMK) & PRO MAX (45,000 MMK)'}
                    </span>
                    <h2 className="text-xl font-extrabold text-stone-900 dark:text-white pt-1">
                      {uiLang === 'my' ? opts.titleMy : opts.titleEn}
                    </h2>
                    <p className="text-xs sm:text-sm text-stone-600 dark:text-slate-300 leading-relaxed">
                      {uiLang === 'my' ? opts.descMy : opts.descEn}
                    </p>
                  </div>
                  <div className="rounded-2xl border border-stone-200/80 dark:border-slate-800 bg-[#FAF8F4] dark:bg-[#151C26] p-4 text-left space-y-2 text-xs text-stone-700 dark:text-slate-300">
                    {opts.highlightsMy.map((item) => (
                      <div key={item} className="flex items-start gap-2">
                        <span className="text-amber-500 font-bold">✓</span>
                        <span>{item}</span>
                      </div>
                    ))}
                  </div>
                  <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
                    <button
                      type="button"
                      onClick={() => handleNavigate('/wallet')}
                      className="inline-flex h-11 items-center justify-center gap-2 rounded-xl bg-amber-500 hover:bg-amber-400 px-6 text-xs font-extrabold text-slate-950 transition-colors cursor-pointer"
                    >
                      <Crown className="size-4" />
                      <span>
                        {isMaxOnly
                          ? uiLang === 'my'
                            ? 'Pro Max (45,000 MMK) ဝယ်ယူမည်'
                            : 'Upgrade to Pro Max (45,000 MMK)'
                          : uiLang === 'my'
                            ? 'Pro / Pro Max Plan ကြည့်မည်'
                            : 'View Pro & Pro Max Plans'}
                      </span>
                      <ArrowRight className="size-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleNavigate('/app/free-recap')}
                      className="inline-flex h-11 items-center justify-center rounded-xl border border-stone-200 dark:border-slate-700 px-4 text-xs font-semibold text-stone-700 dark:text-slate-300 hover:bg-stone-100 dark:hover:bg-slate-800 cursor-pointer"
                    >
                      {uiLang === 'my' ? 'Free Recap သို့ ပြန်သွားမည်' : 'Back to Free Recap'}
                    </button>
                  </div>
                </div>
              </div>
            );
          };

          return (
            <>
              {(currentRoute === '/app/free-recap' || currentRoute === '/app') && (
                <FreeRecapStudio
                  key={currentRoute}
                  userId={activeUserId}
                  userEmail={userEmail}
                  activePlanId={activePlanId}
                  isFreeTier={currentRoute === '/app/free-recap'}
                  uiLang={uiLang}
                  activeTab={inspectorTab}
                  onChangeTab={handleTabChange}
                  historyJobs={historyJobs}
                  onSaveJob={handleSaveJob}
                  onDeleteJob={handleDeleteJob}
                  freeRemaining={freeRemaining}
                  freeLimit={FREE_DAILY_VIDEO_LIMIT}
                  proCredits={proCredits}
                  isPaidMode={isPaidMode || isAdminUser}
                  onNavigateToWallet={() => handleNavigate('/wallet')}
                  onNavigateToProStudio={() => handleNavigate('/app', 'settings')}
                  onNavigateToFreeStudio={() => handleNavigate('/app/free-recap', 'settings')}
                />
              )}

              {currentRoute === '/app/captions-only' &&
                (userTier === 'free' && !isAdminUser ? (
                  renderTierLockGate({
                    requiredTier: 'pro',
                    titleMy: 'မြန်မာစာတန်းထိုး သီးသန့် (AI Voice မပါ)',
                    titleEn: 'Translate · Captions Only (No AI Voice)',
                    descMy:
                      'ဗီဒီယို မူရင်းအသံအတိုင်းထားပြီး AI Voice မပါဘဲ မြန်မာစာတန်းထိုး သီးသန့်ထုတ်ယူသည့် စနစ်ကို Pro Plan (25,000 MMK) နှင့် Pro Max (45,000 MMK) တွင် ဖွင့်ပေးထားပါသည်။',
                    descEn:
                      'Translate · Captions Only (Original audio + Burmese subtitles with zero AI voice) is unlocked in Pro Plan (25,000 MMK) and Pro Max (45,000 MMK).',
                    highlightsMy: [
                      'AI Voice မပါ · ဗီဒီယို မူရင်းအသံအတိုင်း မြန်မာစာတန်းထိုး သီးသန့်ထုတ်ပေးသည်',
                      '1080p Full HD Burn-in Video + .SRT / .VTT စာတန်းထိုးဖိုင် ထုတ်ယူနိုင်သည်',
                      'Pro Plan (25,000 MMK) — Gemini API Key 5 ခု · Pro Max (45,000 MMK) — 10 ခု'
                    ]
                  })
                ) : (
                  <FreeRecapStudio
                    key="/app/captions-only"
                    userId={activeUserId}
                    userEmail={userEmail}
                    activePlanId={activePlanId}
                    isFreeTier={false}
                    initialMode="translate"
                    initialTranslateAudio="captions-only"
                    captionsOnlyDedicated={true}
                    uiLang={uiLang}
                    activeTab={inspectorTab}
                    onChangeTab={handleTabChange}
                    historyJobs={historyJobs}
                    onSaveJob={handleSaveJob}
                    onDeleteJob={handleDeleteJob}
                    freeRemaining={freeRemaining}
                    freeLimit={FREE_DAILY_VIDEO_LIMIT}
                    proCredits={proCredits}
                    isPaidMode={isPaidMode || isAdminUser}
                    onNavigateToWallet={() => handleNavigate('/wallet')}
                    onNavigateToProStudio={() => handleNavigate('/app', 'settings')}
                    onNavigateToFreeStudio={() => handleNavigate('/app/free-recap', 'settings')}
                  />
                ))}

              {currentRoute === '/app/long-form' && <LongFormStudio uiLang={uiLang} />}

              {currentRoute === '/app/original-recap' &&
                (userTier !== 'pro-max' && !isAdminUser ? (
                  renderTierLockGate({
                    requiredTier: 'pro-max',
                    titleMy: 'Pro Director Flow · Pro Max သီးသန့် Feature',
                    titleEn: 'Pro Director Flow · Pro Max Exclusive',
                    descMy:
                      'Multi-Part Series (Part 1 → Part 2...) Pro Director Auto-Flow သည် Pro Max (45,000 MMK) အသုံးပြုသူများအတွက်သာ ဖွင့်ပေးထားပါသည်။',
                    descEn:
                      'Multi-Part Series Pro Director Flow is exclusively unlocked on the Pro Max plan (45,000 MMK).',
                    highlightsMy: [
                      'Pro Director Flow (Part 1 → Part 2 Series Continuity) အကုန်ပွင့်သည်',
                      'Dub Video — RECAP LONG ဗီဒီယို စဆုံး (7 မိနစ်ကန့်သတ်ချက်မရှိ Unlimited)',
                      'Gemini API Key 10 ခုထိ ထည့်သွင်းပြီး Limit ပြည့်တိုင်း အော်တိုလှည့်သုံးနိုင်သည်'
                    ]
                  })
                ) : (
                  <OriginalRecapAutoFlowView uiLang={uiLang} />
                ))}

              {currentRoute === '/app/dub-video-recap' &&
                (userTier === 'free' && !isAdminUser ? (
                  renderTierLockGate({
                    requiredTier: 'pro',
                    titleMy: 'Dub Video — RECAP LONG ကို Pro / Pro Max တွင် ဖွင့်ထားသည်',
                    titleEn: 'Dub Video — RECAP LONG (Pro & Pro Max)',
                    descMy:
                      'Free Mod တွင် Dub Video — RECAP LONG ကို Lock ချထားပါသည်။ Pro Plan (25,000 MMK) တွင် 7 မိနစ်ထိ လုပ်နိုင်ပြီး Pro Max (45,000 MMK) တွင် Video စဆုံး အကန့်အသတ်မရှိ လုပ်နိုင်ပါသည်။',
                    descEn:
                      'Dub Video — RECAP LONG is locked on Free Mod. Pro Plan (25,000 MMK) supports up to 7 minutes per video, and Pro Max (45,000 MMK) unlocks full-length videos start to finish.',
                    highlightsMy: [
                      '⭐ Pro Plan (25,000 MMK): Dub Video — RECAP LONG 7 မိနစ်ထိ + API Key 5 ခု',
                      '👑 Pro Max (45,000 MMK): Dub Video — RECAP LONG Video စဆုံး Unlimited + API Key 10 ခု',
                      '⚡ AUTO MOD + AI Voice 20 မျိုး (12 Free + 8 Paid Studio Voices)'
                    ]
                  })
                ) : (
                  <DubVideoRecapView
                    uiLang={uiLang}
                    userTier={userTier}
                    isOwnerAdmin={isAdminUser}
                    onNavigateToSettings={() => handleNavigate('/settings')}
                    onNavigateToWallet={() => handleNavigate('/wallet')}
                  />
                ))}

              {currentRoute === '/stt' && (
                <SttStudioView
                  uiLang={uiLang}
                  proCredits={proCredits}
                  isPaidMode={isPaidMode}
                  activePlanId={activePlanId}
                  onDeductCredits={(_amt, serverDeductedInfo) => {
                    if (serverDeductedInfo?.serverDeducted) return;
                    if (activeUserId) {
                      fetch('/api/user/deduct-credits', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json', ...getClientAuthHeaders() },
                        body: JSON.stringify({ userId: activeUserId, amount: 0 })
                      }).catch(() => {});
                    }
                  }}
                  onNavigateToWallet={() => handleNavigate('/wallet')}
                />
              )}

              {currentRoute === '/history' && (
                <HistoryView
                  jobs={historyJobs}
                  onOpenJobInStudio={() => handleNavigate('/app/free-recap', 'settings')}
                  onDeleteJob={handleDeleteJob}
                />
              )}

              {currentRoute === '/wallet' && (
                <WalletView
                  userId={activeUserId}
                  userEmail={userEmail}
                  proCredits={proCredits}
                  isPaidMode={isPaidMode}
                  activePlanId={activePlanId}
                  onAddCredits={(amt, newPlanId) => {
                    setIsPaidMode(true);
                    setProCredits((c) => Math.max(999999, c + amt));
                    if (newPlanId) setActivePlanId(newPlanId);
                  }}
                />
              )}

              {currentRoute === '/settings' && (
                <SettingsView
                  userEmail={userEmail}
                  isPaidMode={isPaidMode}
                  activePlanId={activePlanId}
                  onNavigateToWallet={() => handleNavigate('/wallet')}
                />
              )}
            </>
          );
        })()}
        {currentRoute === '/admin' && (
          <AdminPanelView
            userId={activeUserId}
            userEmail={userEmail}
            onOpenSignIn={() => handleOpenAuthModal('signin')}
            onAddUserCredits={(amt) => {
              if (amt > 0) setIsPaidMode(true);
              setProCredits((c) => c + amt);
            }}
          />
        )}
      </SidebarAndHeader>

      <SignInModal
        isOpen={signInModalOpen}
        onClose={() => setSignInModalOpen(false)}
        initialMode={signInModalMode}
        canDismiss={true}
        onSignInSuccess={handleAuthSuccess}
      />
    </div>
  );
}
