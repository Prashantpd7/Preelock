import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../services/api';
import { useAppStore } from '../state/store';

// Reproduces the 2026-11-24 banner storm: every poll timed out and every
// timeout created a fresh red toast, forever.
describe('engine-down banner', () => {
  beforeEach(() => {
    useAppStore.setState({
      error: null,
      dismissedError: null,
      isEngineDown: false,
      loading: false,
    });
  });
  afterEach(() => vi.restoreAllMocks());

  it('turns a snapshot timeout into the banner, not a toast', async () => {
    vi.spyOn(api, 'snapshot').mockRejectedValue(
      new Error('Snapshot timed out after 10s'),
    );
    await useAppStore.getState().refresh();
    const state = useAppStore.getState();
    expect(state.isEngineDown).toBe(true);
    expect(state.error).toBeNull();
  });

  it('suppresses other failures while the banner is showing', async () => {
    useAppStore.setState({ isEngineDown: true });
    vi.spyOn(api, 'snapshot').mockRejectedValue(new Error('Disk is full.'));
    await useAppStore.getState().refresh();
    expect(useAppStore.getState().error).toBeNull();
  });

  it('shows an ordinary failure once and keeps it dismissed', async () => {
    vi.spyOn(api, 'snapshot').mockRejectedValue(new Error('Disk is full.'));
    await useAppStore.getState().refresh();
    expect(useAppStore.getState().error).toBe('Disk is full.');
    useAppStore.getState().clearError();
    await useAppStore.getState().refresh();
    const state = useAppStore.getState();
    expect(state.error).toBeNull();
    expect(state.dismissedError).toBe('Disk is full.');
  });

  it('clears the banner when a snapshot succeeds again', async () => {
    useAppStore.setState({ isEngineDown: true, error: null });
    vi.spyOn(api, 'snapshot').mockResolvedValue(useAppStore.getState().data);
    await useAppStore.getState().refresh();
    expect(useAppStore.getState().isEngineDown).toBe(false);
  });

  it('clearSessionBlocks uses the session-only escape and refreshes (never flushSystemBlocks)', async () => {
    const flush = vi.spyOn(api, 'flushSystemBlocks').mockResolvedValue();
    const cancel = vi.spyOn(api, 'cancelStuckSession').mockResolvedValue();
    vi.spyOn(api, 'snapshot').mockResolvedValue(useAppStore.getState().data);
    await expect(useAppStore.getState().clearSessionBlocks()).resolves.toBe(
      true,
    );
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(flush).not.toHaveBeenCalled();
    expect(useAppStore.getState().error).toBeNull();
  });

  it('helper socket errors from a live engine surface as a real error instead of flashing the engine-down banner', async () => {
    const helperErr =
      'The Blocking Helper did not answer: Socket connection error: No such file or directory (os error 2) Nothing was blocked and the session was not started.';
    vi.spyOn(api, 'execute').mockRejectedValue(new Error(helperErr));
    await expect(
      useAppStore.getState().execute({ type: 'start_session', id: 's1' }),
    ).resolves.toBe(false);
    expect(useAppStore.getState().isEngineDown).toBe(false);
    expect(useAppStore.getState().error).toBe(helperErr);
  });

  it('helper timeout errors from a live engine do not flash the engine-down banner', async () => {
    const helperTimeout =
      'The Blocking Helper did not answer: Read failed: timed out Nothing was blocked and the session was not started.';
    vi.spyOn(api, 'execute').mockRejectedValue(new Error(helperTimeout));
    await expect(
      useAppStore.getState().execute({ type: 'start_session', id: 's1' }),
    ).resolves.toBe(false);
    expect(useAppStore.getState().isEngineDown).toBe(false);
    expect(useAppStore.getState().error).toBe(helperTimeout);
  });

  it('cancelStuckSession ends the phantom session without the engine', async () => {
    const cancel = vi.spyOn(api, 'cancelStuckSession').mockResolvedValue();
    vi.spyOn(api, 'snapshot').mockResolvedValue(useAppStore.getState().data);
    await expect(useAppStore.getState().cancelStuckSession()).resolves.toBe(
      true,
    );
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it('escape buttons surface a real failure as an error', async () => {
    vi.spyOn(api, 'cancelStuckSession').mockRejectedValue(
      new Error('Flush failed: hosts file busy.'),
    );
    await expect(useAppStore.getState().cancelStuckSession()).resolves.toBe(
      false,
    );
    expect(useAppStore.getState().error).toBe('Flush failed: hosts file busy.');
  });

  it('togglePower uses turnPreelockOff fallback when turning off and surfaces failures instead of silently ignoring', async () => {
    const pausedSnap = {
      ...structuredClone(useAppStore.getState().data),
      preferences: {
        ...useAppStore.getState().data.preferences,
        paused: true,
      },
    };
    const offSpy = vi
      .spyOn(api, 'turnPreelockOff')
      .mockResolvedValue(pausedSnap);

    await expect(useAppStore.getState().togglePower()).resolves.toBe(true);
    expect(offSpy).toHaveBeenCalledTimes(1);
    expect(useAppStore.getState().data.preferences.paused).toBe(true);

    // Turning back on uses execute({ type: 'toggle_power' }).
    const activeSnap = {
      ...structuredClone(pausedSnap),
      preferences: { ...pausedSnap.preferences, paused: false },
    };
    const execSpy = vi.spyOn(api, 'execute').mockResolvedValue(activeSnap);
    await expect(useAppStore.getState().togglePower()).resolves.toBe(true);
    expect(execSpy).toHaveBeenCalledWith({ type: 'toggle_power' });

    // A failure when turning off surfaces the error cleanly.
    offSpy.mockRejectedValueOnce(new Error('Permission denied writing hosts'));
    await expect(useAppStore.getState().togglePower()).resolves.toBe(false);
    expect(useAppStore.getState().error).toBe(
      'Permission denied writing hosts',
    );
  });

  it('flips the on/off state on the click, before the backend answers', async () => {
    const base = structuredClone(useAppStore.getState().data);
    useAppStore.setState({
      data: { ...base, preferences: { ...base.preferences, paused: false } },
      busy: false,
      error: null,
    });
    let release: (snapshot: typeof base) => void = () => undefined;
    vi.spyOn(api, 'turnPreelockOff').mockImplementation(
      () =>
        new Promise<typeof base>((resolve) => {
          release = resolve;
        }),
    );

    const turningOff = useAppStore.getState().togglePower();
    // The button and the app's locked state change at once, not seconds
    // later when the engine has finished.
    expect(useAppStore.getState().data.preferences.paused).toBe(true);

    // The backend call itself is queued on a microtask; let it reach the mock
    // before answering it.
    await Promise.resolve();
    await Promise.resolve();
    release({
      ...base,
      preferences: { ...base.preferences, paused: true },
    });
    await expect(turningOff).resolves.toBe(true);
    expect(useAppStore.getState().data.preferences.paused).toBe(true);
  });

  it('does not flash engine-down banner or error toast during initial cold-start warmup', async () => {
    useAppStore.setState({
      loading: true,
      isEngineDown: false,
      error: null,
    });
    vi.spyOn(api, 'snapshot')
      .mockRejectedValueOnce(
        new Error('Background engine is still starting up.'),
      )
      .mockRejectedValueOnce(
        new Error('Background engine spawn cooldown active'),
      )
      .mockResolvedValueOnce(useAppStore.getState().data);

    await useAppStore.getState().refresh();
    expect(useAppStore.getState().isEngineDown).toBe(false);
    expect(useAppStore.getState().error).toBeNull();
    expect(useAppStore.getState().loading).toBe(true);

    await useAppStore.getState().refresh();
    expect(useAppStore.getState().isEngineDown).toBe(false);
    expect(useAppStore.getState().error).toBeNull();

    await useAppStore.getState().refresh();
    expect(useAppStore.getState().isEngineDown).toBe(false);
    expect(useAppStore.getState().loading).toBe(false);
  });
});
