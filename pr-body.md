## Summary
Fixes the issue where mobile navigation via bottom tab bar preserved the previous scroll position, causing titles and content to be cut off under the header.

## Root Cause (3 lines)
1. React Router v7's BrowserRouter does not automatically scroll to top on navigation
2. No ScrollRestoration component or window.scrollTo handler was present on route change
3. Mobile viewport with fixed header + bottom nav made the issue visible when switching tabs

## Changes
- **New component**: frontend/src/components/layout/ScrollRestoration.tsx - Listens to location.pathname changes and calls document.scrollingElement?.scrollTo({ top: 0, left: 0, behavior: 'instant' })
- **Integration**: Added <ScrollRestoration /> inside the Routes wrapper in App.tsx
- **Cleanup**: Removed unused short property from BottomNav navItems (pre-existing lint issue)
- **Unit test**: frontend/src/components/layout/ScrollRestoration.test.tsx - Verifies scrollTo is called on mount
- **E2E test**: frontend/e2e/scroll-reset-mobile.spec.ts - Tests scroll reset on tab navigation

## Back Button Behavior
Chosen: Reset to top on back navigation (consistent with forward navigation). This avoids the complexity of scroll position restoration which can conflict with modals, anchors, and accessibility focus management. The behavior: 'instant' ensures no animation interferes with focus.

## Test Evidence
- npm run lint (frontend + backend)
- npm test (1416 frontend tests + 1049 backend tests)
- npm run build (frontend + backend)

## Files Touched
- frontend/src/App.tsx (+2 lines)
- frontend/src/components/layout/ScrollRestoration.tsx (new, 27 lines)
- frontend/src/components/layout/ScrollRestoration.test.tsx (new, 30 lines)
- frontend/src/components/layout/BottomNav.tsx (cleanup: removed unused short)
- frontend/e2e/scroll-reset-mobile.spec.ts (new, E2E test for mobile)

Refs #88