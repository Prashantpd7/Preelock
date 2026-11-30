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

export function isMandatoryUpdate(update: UpdateCheckResult | null): boolean {
  if (!update?.available) return false;
  return update.channel === 'direct' || Boolean(update.required);
}

export function useUpdater() {
  const [pendingUpdate, setPendingUpdate] = useState<UpdateCheckResult | null>(
    null,
  );
  const [popupOpen, setPopupOpen] = useState(false);
  const [hasDismissedPopup, setHasDismissedPopup] = useState(false);
  const [bypassedOnError, setBypassedOnError] = useState(false);
  const [checkWarning, setCheckWarning] = useState('');
  const [downloadFailedWarning, setDownloadFailedWarning] = useState('');
  const [confirmActiveSession, setConfirmActiveSession] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [progress, setProgress] = useState<UpdateProgress | null>(null);
  const [installError, setInstallError] = useState('');

  const popupShownThisLaunch = useRef(false);
  const bypassedVersionRef = useRef<string | null>(null);
  const lastNotifiedAt = useRef<number | null>(null);
  const checkInFlight = useRef(false);

  const mandatory = isMandatoryUpdate(pendingUpdate);

  const runCheck = useCallback(async () => {
    if (!desktop || checkInFlight.current) return;
    checkInFlight.current = true;
    try {
      const result = await api.checkForUpdate();
      if (result?.check_failed) {
        setCheckWarning(
          'Could not check for updates — update server is unreachable. You can continue using Preelock.',
        );
        return;
      }
      setCheckWarning('');
      if (!result?.available) {
        bypassedVersionRef.current = null;
        setBypassedOnError(false);
        setDownloadFailedWarning('');
        setPendingUpdate(null);
        setPopupOpen(false);
        return;
      }
      const normalized: UpdateCheckResult = {
        ...result,
        version: cleanVersionLabel(result.version),
      };
      if (
        bypassedVersionRef.current &&
        bypassedVersionRef.current !== normalized.version
      ) {
        bypassedVersionRef.current = null;
        setBypassedOnError(false);
        setDownloadFailedWarning('');
      }
      setPendingUpdate(normalized);
      const nextMandatory = isMandatoryUpdate(normalized);
      if (nextMandatory) {
        if (bypassedVersionRef.current !== normalized.version) {
          setBypassedOnError(false);
          setPopupOpen(true);
        }
      } else if (!popupShownThisLaunch.current) {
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
      // Fail open with a non-blocking warning when offline or unreachable.
      setCheckWarning(
        'Could not check for updates — update server is unreachable. You can continue using Preelock.',
      );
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

  const failOpenAfterDownloadError = useCallback(() => {
    if (installing || !installError || !pendingUpdate) return;
    bypassedVersionRef.current = pendingUpdate.version;
    setBypassedOnError(true);
    setPopupOpen(false);
    setConfirmActiveSession(false);
    setHasDismissedPopup(true);
    setDownloadFailedWarning(
      `Update v${pendingUpdate.version} failed to download. Preelock opened anyway — retry from the sidebar when ready.`,
    );
  }, [installError, installing, pendingUpdate]);

  const dismissPopup = useCallback(() => {
    if (installing) return;
    if (mandatory) {
      if (installError) {
        failOpenAfterDownloadError();
      }
      return;
    }
    setPopupOpen(false);
    setConfirmActiveSession(false);
    setInstallError('');
    setHasDismissedPopup(true);
  }, [failOpenAfterDownloadError, installError, installing, mandatory]);

  const openFromButton = useCallback(() => {
    bypassedVersionRef.current = null;
    setBypassedOnError(false);
    setConfirmActiveSession(false);
    setInstallError('');
    setPopupOpen(true);
  }, []);

  const cancelActiveConfirm = useCallback(() => {
    if (installing) return;
    setConfirmActiveSession(false);
  }, [installing]);

  const dismissWarning = useCallback(() => {
    setCheckWarning('');
    setDownloadFailedWarning('');
  }, []);

  const triggerUpdate = useCallback(
    async (hasActiveSession: boolean) => {
      if (!pendingUpdate || installing) return;
      if (pendingUpdate.channel === 'microsoft_store') {
        setInstallError('');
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
    mandatory,
    popupOpen,
    isAppBlocked: Boolean(popupOpen && mandatory && !bypassedOnError),
    showSidebarButton: Boolean(
      pendingUpdate && (hasDismissedPopup || bypassedOnError),
    ),
    warningMessage: downloadFailedWarning || checkWarning,
    confirmActiveSession,
    installing,
    progress,
    installError,
    dismissPopup,
    failOpenAfterDownloadError,
    dismissWarning,
    openFromButton,
    cancelActiveConfirm,
    triggerUpdate,
  };
}
