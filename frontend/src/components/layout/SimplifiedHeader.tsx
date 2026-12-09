import { memo, useState, useRef, useEffect } from 'react';
import { Link } from 'react-router-dom';
import { Home, LogOut, UserRound } from 'lucide-react';
import { useAuthStore } from '../../auth/authStore';
import { useHouseStore } from '../../house/houseStore';

interface SimplifiedHeaderProps {
  scopeUnverified?: boolean;
}

export const SimplifiedHeader = memo(({ scopeUnverified = false }: SimplifiedHeaderProps) => {
  const user = useAuthStore((state) => state.user);
  const connection = useAuthStore((state) => state.connection);
  const house = useHouseStore((state) => state.state?.house ?? null);

  const [isProfileOpen, setIsProfileOpen] = useState(false);
  const profileRef = useRef<HTMLDivElement>(null);
  const profileButtonRef = useRef<HTMLButtonElement>(null);
  // Close profile menu on outside click
  useEffect(() => {
    if (!isProfileOpen) return;
    const handleClickOutside = (event: MouseEvent) => {
      if (profileRef.current && !profileRef.current.contains(event.target as Node)) {
        setIsProfileOpen(false);
      }
    };
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      setIsProfileOpen(false);
      profileButtonRef.current?.focus();
    };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleEscape);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleEscape);
    };
  }, [isProfileOpen]);

  const accountStatus = connection === 'offline'
    ? 'Offline'
    : user === null
      ? 'Ospite'
      : user.emailVerifiedAt.trim() === ''
        ? 'Non verificato'
        : 'Verificato';

  const scopeLabel = scopeUnverified ? 'Ambito da verificare' : house === null ? 'Personale' : `Casa · ${house.name}`;

  const initial = (user?.email.trim().charAt(0) ?? '').toUpperCase();

  return (
    <header className="ik-app-header sous-chef-header fixed top-0 left-0 right-0 z-40" role="banner">
      <div className="sous-chef-header-inner mx-auto flex items-center justify-between gap-3 px-4">
        <div className="sous-chef-header-leading flex min-w-0 items-center gap-3">
          <Link to="/" aria-label="iKuck" className="ik-wordmark shrink-0">
            iKuck
          </Link>
          {house !== null && !scopeUnverified && (
            <Link to="/house" className="ik-scope-chip" aria-label={`Casa ${house.name}`}>
              <Home className="h-3.5 w-3.5 shrink-0" strokeWidth={2} aria-hidden="true" />
              <span className="truncate">{house.name}</span>
            </Link>
          )}
        </div>

        {scopeUnverified && <span role="status" className="ik-scope-chip ik-scope-chip--warn">Ambito da verificare</span>}

        <div className="flex-1" aria-hidden="true" />

        <div className="sous-chef-header-actions flex items-center gap-2">
          <div className="relative" ref={profileRef}>
            <button
              type="button"
              ref={profileButtonRef}
              onClick={() => setIsProfileOpen(!isProfileOpen)}
              className="sous-chef-header-icon-button ik-avatar-button"
              aria-label="Profilo"
              aria-expanded={isProfileOpen}
              aria-haspopup="true"
            >
              {initial === '' ? <UserRound className="h-[18px] w-[18px]" strokeWidth={1.75} aria-hidden="true" /> : <span aria-hidden="true">{initial}</span>}
            </button>

            {isProfileOpen && (
              <div className="ik-menu absolute right-0 top-full z-50 mt-2 w-64 border border-[var(--ik-border)] bg-[var(--ik-surface)] p-2 animate-slide-down">
                <div className="px-3 pb-3 pt-2">
                  <p className="truncate text-base font-semibold text-[var(--ik-ink)]">{user?.email.split('@')[0] ?? 'Ospite'}</p>
                  <p className="truncate text-sm text-[var(--ik-ink-muted)]">{user?.email ?? 'Dati locali'}</p>
                  <p className="mt-1 text-xs text-[var(--ik-ink-muted)]">{accountStatus} · {scopeLabel}</p>
                </div>

                <nav className="border-t border-[var(--ik-border)] pt-2">
                  <Link
                    to="/profile"
                    className="ik-menu-item"
                    onClick={() => setIsProfileOpen(false)}
                  >
                    <UserRound className="h-[18px] w-[18px] text-[var(--ik-ink-muted)]" strokeWidth={1.75} aria-hidden="true" />
                    Profilo
                  </Link>
                  <Link
                    to="/house"
                    className="ik-menu-item"
                    onClick={() => setIsProfileOpen(false)}
                  >
                    <Home className="h-[18px] w-[18px] text-[var(--ik-ink-muted)]" strokeWidth={1.75} aria-hidden="true" />
                    Casa
                  </Link>
                  {user && (
                    <button
                      type="button"
                      onClick={() => { useAuthStore.getState().logout(); setIsProfileOpen(false); }}
                      className="ik-menu-item w-full text-left text-[var(--ik-tomato)]"
                    >
                      <LogOut className="h-[18px] w-[18px]" strokeWidth={1.75} aria-hidden="true" />
                      Esci
                    </button>
                  )}
                </nav>
              </div>
            )}
          </div>
        </div>
      </div>
    </header>
  );
});

SimplifiedHeader.displayName = 'SimplifiedHeader';
