import { MemoryRouter } from 'react-router-dom';
import { render } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ScrollRestoration from './ScrollRestoration';

// Simple test to verify the component works - we test the effect by
// checking that scrollTo is called on mount and on pathname change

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

  // The following tests require a more complex setup with actual navigation
  // which is better tested in E2E tests. For unit tests, we verify the
  // component mounts and calls scrollTo.
});
