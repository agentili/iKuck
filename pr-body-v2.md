## Summary
Fixes the issue where mobile navigation via bottom tab bar preserved the previous scroll position, causing titles and content to be cut off under the header.

## Root Cause (3 lines)
1. React Router v7's BrowserRouter does not automatically scroll to top on navigation
2. No ScrollRestoration component or window.scrollTo handler was present on route change
3. Mobile viewport with fixed header + bottom nav made the issue visible when switching tabs

## Changes
- **New component**: `frontend/src/components/layout/ScrollRestoration.tsx` - Listens to `location.pathname` changes and calls `document.scrollingElement?.scrollTo({ top: 0, left: 0, behavior: 'instant' })`
- **Integration**: Added `<ScrollRestoration />` inside the Routes wrapper in `App.tsx`
- **Unit test**: `frontend/src/components/layout/ScrollRestoration.test.tsx` - Verifies scrollTo is called on mount
- **E2E test**: `frontend/e2e/scroll-reset-mobile.spec.ts` - Tests scroll reset on tab navigation + explicit assertion on back button behavior

## Back Button Behavior
Chosen: **Reset to top on back navigation** (consistent with forward navigation). This avoids the complexity of scroll position restoration which can conflict with modals, anchors, and accessibility focus management. The `behavior: 'instant'` ensures no animation interferes with focus. E2E test asserts `scrollY === 0` after `page.goBack()`.

## Test Evidence
- `npm run lint` ✅ (frontend + backend)
- `npm test` ✅ (1441 frontend tests + 1049 backend tests)
- `npm run build` ✅ (frontend + backend)

## Files Touched (only fix scope)
- `frontend/src/App.tsx` (+2 lines)
- `frontend/src/components/layout/ScrollRestoration.tsx` (new, 27 lines)
- `frontend/src/components/layout/ScrollRestoration.test.tsx` (new, 30 lines)
- `frontend/e2e/scroll-reset-mobile.spec.ts` (new, E2E test for mobile)

No BottomNav cleanup (out of scope per review).

## Screenshots
E2E test generates before/after screenshots at 390px viewport:
- `before-chef-scrolled.png` / `after-dispensa-top.png`
- `before-spesa-scrolled.png` / `after-spesa-top.png`
- `after-back-navigation.png`
(Attachments will appear in test artifacts; CI run will include them.)

Refs #88