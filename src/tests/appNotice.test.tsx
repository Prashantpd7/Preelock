// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';

type Handler = (event: { payload: unknown }) => void;
let captured: Handler | undefined;
const listen = vi.fn(async (_name: string, handler: Handler) => {
  captured = handler;
  return () => {
    captured = undefined;
  };
});
vi.mock('@tauri-apps/api/event', () => ({
  listen: (name: string, handler: Handler) => listen(name, handler),
}));

const desktop = { current: true };
vi.mock('../services/api', () => ({
  get desktop() {
    return desktop.current;
  },
}));

import { AppNotice } from '../components/AppNotice';

function emit(title: string, body: string) {
  act(() => {
    captured?.({ payload: { title, body } });
  });
}

beforeEach(() => {
  captured = undefined;
  listen.mockClear();
  desktop.current = true;
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('AppNotice', () => {
  it('renders nothing until Rust sends a message', async () => {
    render(<AppNotice />);
    await act(async () => {});
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('shows a message Rust emits, because macOS will not banner it to the active app', async () => {
    render(<AppNotice />);
    await act(async () => {});
    emit(
      'Session in progress',
      'Finish your focus session before closing Preelock.',
    );
    expect(screen.getByRole('status')).toHaveTextContent('Session in progress');
    expect(screen.getByRole('status')).toHaveTextContent(
      'Finish your focus session before closing Preelock.',
    );
  });

  it('disappears on its own instead of staying until dismissed', async () => {
    render(<AppNotice />);
    await act(async () => {});
    emit('Session in progress', 'Finish your focus session first.');
    expect(screen.getByRole('status')).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(6000);
    });
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('restarts the countdown when a new message arrives', async () => {
    render(<AppNotice />);
    await act(async () => {});
    emit('First', 'one');
    act(() => {
      vi.advanceTimersByTime(5000);
    });
    emit('Second', 'two');
    act(() => {
      vi.advanceTimersByTime(5000);
    });
    // 5 s after the second message: still visible.
    expect(screen.getByRole('status')).toHaveTextContent('Second');
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('can be dismissed immediately', async () => {
    render(<AppNotice />);
    await act(async () => {});
    emit('Session in progress', 'Finish your focus session first.');
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss message' }));
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('ignores an empty payload instead of showing a blank strip', async () => {
    render(<AppNotice />);
    await act(async () => {});
    emit('   ', '');
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('never attaches a listener outside the desktop shell', async () => {
    desktop.current = false;
    render(<AppNotice />);
    await act(async () => {});
    expect(listen).not.toHaveBeenCalled();
  });
});
