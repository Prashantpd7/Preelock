import { useCallback, useEffect, useRef, useState } from 'react';
import { api, desktop, type UpdateCheckResult } from '../services/api';

export const UPDATE_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;

export interface UpdateProgress {
  downloaded: number;
  total: number | null;
  percent: number | null;
}

function cleanVersionLabel(version: string): string {
  return version.trim().replace(/^v/i, '');
}

export function useUpdater() {
  const [pendingUpdate, setPendingUpdate] = useState<UpdateCheckResult | null>(
    null,
  );
  const [popupOpen, setPopupOpen] = useState(false);
  const [hasDismissedPopup, setHasDismissedPopup] = useState(false);
  const [confirmActiveSession, setConfirmActiveSession] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [progress, setProgress] = useState<UpdateProgress | null>(null);
  const [installError, setInstallError] = useState('');

  const popupShownThisLaunch = useRef(false);
  const lastNotifiedAt = useRef<number | null>(null);
  const checkInFlight = useRef(false);

  const runCheck = useCallback(async () => {
    if (!desktop || checkInFlight.current) return;
    checkInFlight.current = true;
    try {
      const result = await api.checkForUpdate();
      if (!result?.available) {
        return;
      }
      const normalized: UpdateCheckResult = {
        ...result,
        version: cleanVersionLabel(result.version),
      };
      setPendingUpdate(normalized);
      if (!popupShownThisLaunch.current) {
        popupShownThisLaunch.current = true;
        setPopupOpen(true);
      }
      const now = Date.now();
      if (
        lastNotifiedAt.current === null ||
        now - lastNotifiedAt.current >= UPDATE_CHECK_INTERVAL_MS
      ) {
        lastNotifiedAt.current = now;
        void api.notifyUpdateAvailable(normalized.version).catch(() => {});
      }
    } catch {
      // Update checks must fail silently when offline or unreachable.
    } finally {
      checkInFlight.current = false;
    }
  }, []);

  useEffect(() => {
    if (!desktop) return;
    const initialTimer = window.setTimeout(() => {
      void runCheck();
    }, 0);
    const intervalTimer = window.setInterval(() => {
      void runCheck();
    }, UPDATE_CHECK_INTERVAL_MS);
    return () => {
      window.clearTimeout(initialTimer);
      window.clearInterval(intervalTimer);
    };
  }, [runCheck]);

  useEffect(() => {
    if (!desktop) return;
    let active = true;
    let unlisten: (() => void) | undefined;
    void import('@tauri-apps/api/event')
      .then(({ listen }) =>
        listen<{
          event: string;
          downloaded: number;
          total: number | null;
          percent: number | null;
        }>('preelock-update-progress', (event) => {
          if (!active) return;
          setProgress({
            downloaded: event.payload.downloaded ?? 0,
            total: event.payload.total ?? null,
            percent: event.payload.percent ?? null,
          });
        }),
      )
      .then((fn) => {
        if (active) unlisten = fn;
        else fn();
      })
      .catch(() => {});
    return () => {
      active = false;
      unlisten?.();
    };
  }, []);

  const dismissPopup = useCallback(() => {
    if (installing) return;
    setPopupOpen(false);
    setConfirmActiveSession(false);
    setInstallError('');
    setHasDismissedPopup(true);
  }, [installing]);

  const openFromButton = useCallback(() => {
    setConfirmActiveSession(false);
    setInstallError('');
    setPopupOpen(true);
  }, []);

  const cancelActiveConfirm = useCallback(() => {
    if (installing) return;
    setConfirmActiveSession(false);
  }, [installing]);

  const triggerUpdate = useCallback(
    async (hasActiveSession: boolean) => {
      if (!pendingUpdate || installing) return;
      if (pendingUpdate.channel === 'microsoft_store') {
        try {
          await api.openStoreUpdate();
        } catch (error) {
          setInstallError(
            error instanceof Error ? error.message : String(error),
          );
        }
        return;
      }
      if (hasActiveSession && !confirmActiveSession) {
        setConfirmActiveSession(true);
        return;
      }
      setInstalling(true);
      setInstallError('');
      setProgress({ downloaded: 0, total: null, percent: null });
      try {
        await api.installAndRelaunchUpdate();
      } catch (error) {
        setInstalling(false);
        setInstallError(error instanceof Error ? error.message : String(error));
      }
    },
    [confirmActiveSession, installing, pendingUpdate],
  );

  return {
    pendingUpdate,
    version: pendingUpdate?.version ?? '',
    popupOpen,
    showSidebarButton: Boolean(pendingUpdate && hasDismissedPopup),
    confirmActiveSession,
    installing,
    progress,
    installError,
    dismissPopup,
    openFromButton,
    cancelActiveConfirm,
    triggerUpdate,
  };
}
