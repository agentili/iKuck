import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { BrowserRouter, Route, Routes, useLocation } from 'react-router-dom';
import { useAuthStore } from './auth/authStore';
import { useHouseStore } from './house/houseStore';
import { BottomNav } from './components/layout/BottomNav';
import { SimplifiedHeader } from './components/layout/SimplifiedHeader';
import ScrollRestoration from './components/layout/ScrollRestoration';
import HomePage from './pages/HomePage';
import ChatPage from './pages/ChatPage';
import DiscoverPage from './pages/DiscoverPage';
import SavedPage from './pages/SavedPage';
import RecipeDetailPage from './pages/RecipeDetailPage';
import ProfilePage from './pages/ProfilePage';
import HousePage from './pages/HousePage';
import ForgotPasswordPage from './pages/ForgotPasswordPage';
import ResetPasswordPage from './pages/ResetPasswordPage';
import VerifyEmailPage from './pages/VerifyEmailPage';
import ShoppingListPage from './pages/ShoppingListPage';
import ActivityPage from './pages/ActivityPage';
import RecipesPage from './pages/RecipesPage';
import PantryPage from './pages/PantryPage';
import PlanPage from './pages/PlanPage';
import NotFoundPage from './pages/NotFoundPage';
import PantryMergeNotice from './components/feedback/PantryMergeNotice';
import LocalStorageRecoveryNotice from './components/feedback/LocalStorageRecoveryNotice';
import { apiRequest } from './api/apiClient';
import { initializeSessionScope, listenForReconnect, syncVerifiedSession, type SyncSession } from './sync/syncQueue';
import { getActiveDataScope, setActiveDataScope, subscribeActiveDataScope } from './sync/scopeContext';
import { isScopePurgeMarkerUnavailable, isScopeWritable, subscribeScopeAvailability } from './sync/scopeWriteFence';
import { hydrateShoppingListStore } from './store/shoppingListStore';
import { hydrateActivityStore } from './store/activityStore';
import { hydrateDietProfileStore } from './store/dietProfileStore';
import { hydratePantryStore } from './store/localPantryStore';
import { usePantryMergeNoticeStore } from './store/pantryMergeNoticeStore';

// ============================================================================
// Module-level helpers (pure functions, no React hooks)
// ============================================================================

/**
 * Reads the verified session from the auth store.
 * Uses getState() to access the store outside of React render cycle.
 */
const readVerifiedSession = (): SyncSession | null => {
  const { user, csrfToken } = useAuthStore.getState();
  if (user === null || csrfToken === null || user.emailVerifiedAt === '') return null;

  return {
    userId: user.id,
    emailVerifiedAt: user.emailVerifiedAt,
    csrfToken,
  };
};

/**
 * Subscribes to both scope changes and scope availability changes.
 * Returns a cleanup function that unsubscribes from both.
 */
const subscribeVisibleScope = (listener: () => void): (() => void) => {
  const stopScope = subscribeActiveDataScope(listener);
  const stopAvailability = subscribeScopeAvailability(listener);
  return () => { stopScope(); stopAvailability(); };
};

/**
 * Returns the current visible scope string.
 * If scope is writable, returns the scope; otherwise returns 'revoked:<scope>'.
 */
const getVisibleScope = (): string => {
  const scope = getActiveDataScope();
  return isScopeWritable(scope) ? scope : `revoked:${scope}`;
};

// ============================================================================
// Main App component
// ============================================================================

export default function App() {
  return (
    <BrowserRouter>
      <AppContent />
    </BrowserRouter>
  );
}

// ============================================================================
// AppContent - core application logic organized in sections
// ============================================================================

function AppContent() {
  const location = useLocation();

  // ---------------------------------------------------------------------------
  // Section 1: Skip link focus handling (accessibility)
  // ---------------------------------------------------------------------------
  useEffect(() => {
    const focusSkipLinkFirst = (event: KeyboardEvent) => {
      if (event.key !== 'Tab' || event.shiftKey || document.activeElement !== document.body) return;
      const skipLink = document.querySelector<HTMLAnchorElement>('.sous-chef-skip-link');
      if (skipLink === null) return;
      event.preventDefault();
      skipLink.focus();
    };

    document.addEventListener('keydown', focusSkipLinkFirst, true);
    return () => document.removeEventListener('keydown', focusSkipLinkFirst, true);
  }, []);

  // ---------------------------------------------------------------------------
  // Section 2: State subscriptions & derived state
  // ---------------------------------------------------------------------------
  const user = useAuthStore((state) => state.user);
  const csrfToken = useAuthStore((state) => state.csrfToken);
  const restoreSession = useAuthStore((state) => state.restoreSession);
  const houseId = useHouseStore((state) => state.state?.house?.id ?? null);
  const visibleScope = useSyncExternalStore(subscribeVisibleScope, getVisibleScope, getVisibleScope);
  const pantryMergeSummary = usePantryMergeNoticeStore((state) => state.summary);
  const pantryMergeFailed = usePantryMergeNoticeStore((state) => state.mergeFailed);

  // ---------------------------------------------------------------------------
  // Section 3: Local component state
  // ---------------------------------------------------------------------------
  const previousSessionKey = useRef<string | null>(null);
  const [sessionRestored, setSessionRestored] = useState(false);
  const [readySessionKey, setReadySessionKey] = useState<string | null>(null);
  const [scopeReadySessionKey, setScopeReadySessionKey] = useState<string | null>(null);
  const [scopeInitializationFailed, setScopeInitializationFailed] = useState(false);
  const [scopeRetryCount, setScopeRetryCount] = useState(0);

  const verifiedSession = user !== null && csrfToken !== null && user.emailVerifiedAt !== '';
  const currentSessionKey = verifiedSession ? `${user.id}:${csrfToken}` : 'guest';

  // ---------------------------------------------------------------------------
  // Section 4: Session restoration effect
  // ---------------------------------------------------------------------------
  useEffect(() => {
    let active = true;
    void restoreSession().catch(() => undefined).finally(() => {
      if (active) setSessionRestored(true);
    });
    return () => { active = false; };
  }, [restoreSession]);

  // ---------------------------------------------------------------------------
  // Section 5: Scope initialization, hydration & sync effect
  // ---------------------------------------------------------------------------
  useEffect(() => {
    if (!sessionRestored) return;

    const session = readVerifiedSession();
    const sessionKey = session === null ? 'guest' : `${session.userId}:${session.csrfToken}`;
    const sessionChanged = previousSessionKey.current !== sessionKey;
    previousSessionKey.current = sessionKey;
    setScopeInitializationFailed(false);
    setScopeReadySessionKey(null);

    let active = true;
    let removeReconnectListener: (() => void) | null = null;

    const hydrateAndSync = async (shouldSync = true): Promise<void> => {
      if (session !== null && !isScopeWritable(getActiveDataScope())) return;
      await hydratePantryStore();
      if (!active) return;
      await Promise.all([
        hydrateShoppingListStore(),
        hydrateActivityStore(),
        hydrateDietProfileStore(),
      ]);
      if (!active) return;
      setReadySessionKey(sessionKey);
      if (session === null || !shouldSync) return;
      void syncVerifiedSession(session, {
        isSessionCurrent: () => {
          const current = readVerifiedSession();
          return active && current?.userId === session.userId && current.csrfToken === session.csrfToken;
        },
        onMembershipLost: () => {
          if (active) useHouseStore.getState().clear();
        },
      });
      removeReconnectListener = listenForReconnect(readVerifiedSession, () => {
        if (active) useHouseStore.getState().clear();
      });
    };

    if (session === null) {
      if (sessionChanged) useHouseStore.getState().clear();
      setActiveDataScope('guest');
      setScopeReadySessionKey(sessionKey);
      void hydrateAndSync();
    } else {
      if (sessionChanged) useHouseStore.getState().clear();
      void initializeSessionScope(session, apiRequest, () => {
        if (!active) return false;
        const current = readVerifiedSession();
        return current?.userId === session.userId && current.csrfToken === session.csrfToken;
      })
        .then(({ state, mergeSummary, guestMergeFailed }) => {
          if (!active) return;
          useHouseStore.setState({ state });
          setScopeReadySessionKey(sessionKey);
          if (guestMergeFailed) {
            usePantryMergeNoticeStore.getState().showFailure();
          } else if (mergeSummary !== null && (mergeSummary.addedLots > 0 || mergeSummary.mergedLots > 0 || mergeSummary.importedStaples > 0)) {
            usePantryMergeNoticeStore.getState().show(mergeSummary);
          } else if (mergeSummary !== null && usePantryMergeNoticeStore.getState().mergeFailed) {
            usePantryMergeNoticeStore.getState().clear();
          } else if (
            usePantryMergeNoticeStore.getState().mergeFailed
            && (state === null || state.house === null || state.house === undefined)
          ) {
            usePantryMergeNoticeStore.getState().clear();
          }
          return hydrateAndSync();
        })
        .catch(() => {
          if (active) setScopeInitializationFailed(true);
        });
    }

    return () => {
      active = false;
      removeReconnectListener?.();
    };
  }, [csrfToken, houseId, scopeRetryCount, sessionRestored, user]);

  // ---------------------------------------------------------------------------
  // Section 6: Derived scope state & error UI
  // ---------------------------------------------------------------------------
  const expectedVisibleScope = verifiedSession
    ? (houseId === null ? `account:${user.id}` : `house:${houseId}`)
    : 'guest';
  const currentHouseScope: `house:${string}` | null = houseId !== null
    ? `house:${houseId}`
    : getActiveDataScope().startsWith('house:') ? getActiveDataScope() as `house:${string}` : null;
  const housePurgeMarkerUnavailable = verifiedSession
    && currentHouseScope !== null
    && isScopePurgeMarkerUnavailable(currentHouseScope);

  // Error UI when scope verification fails (inline to match original test expectations)
  if (verifiedSession && (housePurgeMarkerUnavailable || scopeInitializationFailed)) {
    return (
      <div className="sous-chef-shell min-h-screen bg-[var(--ik-porcelain)]">
        <a className="sous-chef-skip-link" href="#main-content">Vai al contenuto principale</a>
        <SimplifiedHeader scopeUnverified={scopeInitializationFailed} />
        <main id="main-content" tabIndex={-1} className="mx-auto min-h-screen w-full max-w-2xl px-4 pb-24 pt-24 sm:px-6 sm:pt-28">
          <div className="rounded-2xl border border-amber-300 bg-amber-50 p-5 text-amber-950" role="alert">
            <p>
              {housePurgeMarkerUnavailable
                ? 'Non posso verificare la sicurezza dei dati della Casa perché la memoria locale del browser non è disponibile. Le scritture restano disabilitate; verifica la memoria locale e ricarica l’app.'
                : 'Non è stato possibile verificare l’ambito della Casa. Dispensa, spesa e diario restano nascosti e le scritture funzionali sono sospese finché il controllo non riesce. Verifica la connessione e riprova.'}
            </p>
            <button
              type="button"
              className="mt-4 min-h-11 ik-button-primary px-5 py-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ik-basil-dark)]"
              onClick={() => {
                if (housePurgeMarkerUnavailable) window.location.reload();
                else setScopeRetryCount((count) => count + 1);
              }}
            >
              {housePurgeMarkerUnavailable ? 'Ricarica l’app' : 'Riprova'}
            </button>
          </div>
        </main>
        <BottomNav />
      </div>
    );
  }

  const sessionRecoveryRoute = location.pathname === '/'
    || location.pathname === '/profile'
    || location.pathname === '/pantry'
    || location.pathname === '/shopping-list';
  const scopeReadyForCurrentSession = sessionRecoveryRoute && scopeReadySessionKey === currentSessionKey;

  // Loading state while session/scope is being restored
  if (!sessionRestored
    || (readySessionKey !== currentSessionKey && !scopeReadyForCurrentSession)
    || visibleScope !== expectedVisibleScope) {
    return <div className="sous-chef-shell min-h-screen bg-[var(--ik-porcelain)]" role="status">Caricamento dati…</div>;
  }

  // ---------------------------------------------------------------------------
  // Section 7: Main render - routes & layout
  // ---------------------------------------------------------------------------
  return (
    <div className="sous-chef-shell min-h-screen bg-[var(--ik-porcelain)]">
      <a className="sous-chef-skip-link" href="#sous-chef-main-content">
        Vai al contenuto principale
      </a>

      {/* Simplified Header */}
      <SimplifiedHeader />

      {/* Main Content with padding for header and bottom nav */}
      <div className="sous-chef-main min-h-screen pb-20 pt-16">
        <div id="sous-chef-main-content" className="sous-chef-main-content" tabIndex={-1}>
          <LocalStorageRecoveryNotice />
          <ScrollRestoration />
          <Routes>
            {/* SOUS-CHEF Routes */}
            <Route path="/" element={<ChatPage />} />
            <Route path="/cucina" element={<HomePage />} />
            <Route path="/discover" element={<DiscoverPage />} />
            <Route path="/saved" element={<SavedPage />} />
            {/* Reuse the existing local/house Plan implementation. */}
            <Route path="/plan" element={<PlanPage />} />

            {/* Existing Routes (preserved) */}
            <Route path="/recipes" element={<RecipesPage />} />
            <Route path="/recipes/:recipeId" element={<RecipeDetailPage />} />
            <Route path="/profile" element={<ProfilePage />} />
            <Route path="/house" element={<HousePage />} />
            <Route path="/pantry" element={<PantryPage />} />
            <Route path="/shopping-list" element={<ShoppingListPage />} />
            <Route path="/activity" element={<ActivityPage />} />
            <Route path="/verify-email" element={<VerifyEmailPage />} />
            <Route path="/forgot-password" element={<ForgotPasswordPage />} />
            <Route path="/reset-password" element={<ResetPasswordPage />} />
            <Route path="*" element={<NotFoundPage resource="page" />} />
          </Routes>
        </div>
      </div>

      {/* Bottom Navigation */}
      <BottomNav />

      {/* Pantry Merge Notice */}
      {(pantryMergeSummary !== null || pantryMergeFailed) && (
        <PantryMergeNotice
          summary={pantryMergeSummary}
          guestMergeFailed={pantryMergeFailed}
          onDismiss={() => usePantryMergeNoticeStore.getState().clear()}
        />
      )}
    </div>
  );
}