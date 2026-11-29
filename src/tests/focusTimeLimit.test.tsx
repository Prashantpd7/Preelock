import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { Sessions } from '../pages/Sessions';
import { useAppStore } from '../state/store';
import { emptySnapshot } from '../services/api';

vi.mock('../services/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/api')>();
  return {
    ...actual,
    desktop: true,
    api: {
      ...actual.api,
      focusSetup: vi.fn().mockResolvedValue({
        platform: 'macos',
        native_available: true,
        applications: [
          { id: 'com.microsoft.VSCode', name: 'Visual Studio Code' },
        ],
        browsers: [],
        connected_browsers: [],
        browser: {
          available: true,
          connected: false,
          applied_id: '',
          client_browser: '',
          error: '',
          blocks: 0,
          cleanup_pending: false,
          extension_stale: false,
        },
        camera_available: false,
        camera_permission: 'not_determined',
      }),
    },
  };
});

beforeEach(() => {
  useAppStore.setState({
    data: structuredClone(emptySnapshot),
    loading: false,
    error: null,
    busy: false,
  });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('Focus time 4-hour (240 minute) limit', () => {
  it.each(['New session', 'New schedule', 'New one-shot'])(
    'shows a 5-second red warning, turns the box red, and blocks Continue when > 240 min in %s',
    (entryButton) => {
      vi.useFakeTimers();
      render(<Sessions />);

      fireEvent.click(screen.getByRole('button', { name: entryButton }));

      const taskInput = screen.getByLabelText(/Task name/);
      fireEvent.change(taskInput, { target: { value: 'Deep work' } });

      const timeInput = screen.getByLabelText(/Focus time \(minutes\)/);
      fireEvent.change(timeInput, { target: { value: '241' } });

      expect(
        screen.getByText('Can’t be more than 4 hours (240 min)'),
      ).toBeInTheDocument();
      expect(timeInput).toHaveClass('focus-time-input-error');
      expect(timeInput).toHaveAttribute('aria-invalid', 'true');

      // Continue must be blocked while > 240.
      fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
      expect(
        screen.getByRole('heading', { name: 'What will you work on?' }),
      ).toBeInTheDocument();

      // Warning disappears after 5 seconds, while the box stays red until fixed.
      act(() => {
        vi.advanceTimersByTime(5000);
      });
      expect(
        screen.queryByText('Can’t be more than 4 hours (240 min)'),
      ).not.toBeInTheDocument();
      expect(timeInput).toHaveClass('focus-time-input-error');

      // Clicking Continue again re-shows the 5-second warning and still blocks.
      fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
      expect(
        screen.getByText('Can’t be more than 4 hours (240 min)'),
      ).toBeInTheDocument();
      expect(
        screen.getByRole('heading', { name: 'What will you work on?' }),
      ).toBeInTheDocument();

      // Entering <= 240 clears the warning and red state and allows Continue.
      fireEvent.change(timeInput, { target: { value: '240' } });
      expect(
        screen.queryByText('Can’t be more than 4 hours (240 min)'),
      ).not.toBeInTheDocument();
      expect(timeInput).not.toHaveClass('focus-time-input-error');
      expect(timeInput).not.toHaveAttribute('aria-invalid');

      fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
      expect(
        screen.getByRole('heading', { name: 'Which apps will you use?' }),
      ).toBeInTheDocument();
    },
  );
});
