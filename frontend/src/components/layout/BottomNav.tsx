import { memo } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { ChefHat, Calendar, BookOpen, PackageOpen, ShoppingBasket } from 'lucide-react';

// T02 shell: exactly five destinations with Chef in the centre.
// «Cerca» and «Salvate» from the prototype are gone: their functionality lives
// in /recipes (live search + saved/AI sections) and both routes stay reachable
// by direct entry.
const navItems = [
  { path: '/pantry', label: 'Dispensa', short: 'Disp.', icon: PackageOpen },
  { path: '/shopping-list', label: 'Spesa', short: 'Sp.', icon: ShoppingBasket },
  { path: '/', label: 'Chef', short: 'Chef', icon: ChefHat },
  { path: '/plan', label: 'Piano', short: 'Pi.', icon: Calendar },
  { path: '/recipes', label: 'Ricette', short: 'Ric.', icon: BookOpen },
] as const;

const normalizePathname = (pathname: string): string => {
  const normalized = pathname.toLowerCase();
  return normalized.length > 1 && normalized.endsWith('/')
    ? normalized.slice(0, -1)
    : normalized;
};

const isCurrentDestination = (pathname: string, path: string): boolean => {
  const currentPath = normalizePathname(pathname);

  if (path === '/') return currentPath === '/' || currentPath === '/cucina';
  if (path === '/recipes') {
    return currentPath === '/recipes'
      || ['/discover', '/saved', '/activity'].includes(currentPath)
      || /^\/recipes\/[^/]+$/.test(currentPath);
  }
  return currentPath === path;
};

export const BottomNav = memo(() => {
  const location = useLocation();

  return (
    <nav
      className="ik-navigation-surface ik-bottom-nav fixed bottom-0 left-0 right-0 z-40"
      role="navigation"
      aria-label="Navigazione principale"
    >
      <div className="ik-bottom-nav-list">
        {navItems.map(({ path, label, short, icon: Icon }) => {
          const isCurrent = isCurrentDestination(location.pathname, path);
          return (
            <Link
              key={path}
              to={path}
              aria-label={label}
              aria-current={isCurrent ? 'page' : undefined}
              data-chef={path === '/' ? 'true' : undefined}
              className={`ik-bottom-nav-item ${
                isCurrent
                  ? 'text-[var(--ik-ink)]'
                  : 'text-[var(--ik-ink-muted)] hover:text-[var(--ik-ink)]'
              }`}
            >
              <span className="ik-bottom-nav-icon" aria-hidden="true">
                <Icon className="h-[20px] w-[20px] shrink-0" strokeWidth={isCurrent ? 2.25 : 1.75} />
              </span>
              <span aria-hidden="true" className="ik-bottom-nav-label">
                <span className="hidden min-[361px]:inline">{label}</span><span className="min-[361px]:hidden">{short}</span>
              </span>
            </Link>
          );
        })}
      </div>
    </nav>
  );
});

BottomNav.displayName = 'BottomNav';