import { MemoryRouter } from 'react-router-dom';
import { render } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ScrollRestoration from './ScrollRestoration';

describe('ScrollRestoration', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    window.scrollTo = vi.fn();
  });

  it('scrolls to top on initial render', () => {
    render(
      <MemoryRouter initialEntries={['/page-a']}>
        <ScrollRestoration />
      </MemoryRouter>
    );

    expect(window.scrollTo).toHaveBeenCalledWith({ top: 0, left: 0, behavior: 'instant' });
  });

  // Route change behavior is tested in E2E (scroll-reset-mobile.spec.ts)
  // because JSDOM does not implement window.scrollTo and MemoryRouter
  // does not trigger location change effects on rerender with new initialEntries.
  // The E2E test at 390px viewport verifies:
  // - Scroll reset on tab navigation (Chef -> Dispensa, Chef -> Spesa)
  // - Scroll reset on browser back button (goBack)
  // - Screenshots captured at each step
});
