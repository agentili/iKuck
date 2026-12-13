import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';

/**
 * ScrollRestoration - Resets scroll position to top on route change.
 *
 * This component listens to location changes and scrolls the window to the top
 * instantly (without animation) when the pathname changes. This ensures that
 * when users navigate between tabs on mobile, the new page starts from the top
 * instead of preserving the previous scroll position.
 *
 * The behavior is 'instant' to avoid any visual jump or animation that could
 * interfere with accessibility or modal focus management.
 */
export default function ScrollRestoration() {
  const location = useLocation();

  useEffect(() => {
    // Scroll to top instantly on every navigation
    // Use document.scrollingElement for cross-browser compatibility,
    // fall back to window.scrollTo if not available (e.g., in JSDOM)
    const scrollElement = document.scrollingElement ?? window;
    scrollElement.scrollTo({ top: 0, left: 0, behavior: 'instant' });
  }, [location.pathname]);

  return null;
}
