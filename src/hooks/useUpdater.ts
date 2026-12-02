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

export function useUpdater(hasActiveSession = false, snapshotReady = true) {
  const [pendingUpdate, setPendingUpdate] = useState<UpdateCheckResult | null>(
    null,
  );
  const [manualOpen, setManualOpen] = useState(false);
  const [dismissedOptionalVersion, setDismissedOptionalVersion] = useState<
    string | null
  >(null);
  const [bypassedVersion, setBypassedVersion] = useState<string | null>(null);
  const [checkWarning, setCheckWarning] = useState('');
  const [downloadFailedWarning, setDownloadFailedWarning] = useState('');
  const [confirmActiveSession, setConfirmActiveSession] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [progress, setProgress] = useState<UpdateProgress | null>(null);
  const [installError, setInstallError] = useState('');

  const lastNotifiedAt = useRef<number | null>(null);
  const checkInFlight = useRef(false);
  const bypassedVersionRef = useRef<string | null>(null);

  const mandatory =
    desktop && pendingUpdate?.mandatory !== undefined
      ? Boolean(pendingUpdate.mandatory)
      : isMandatoryUpdate(pendingUpdate);
  const bypassedOnError = Boolean(
    pendingUpdate && bypassedVersion === pendingUpdate.version,
  );
  const autoPopupOpen = Boolean(
    snapshotReady &&
    !hasActiveSession &&
    pendingUpdate &&
    (mandatory
      ? bypassedVersion !== pendingUpdate.version
      : dismissedOptionalVersion !== pendingUpdate.version),
  );
  const popupOpen = Boolean(pendingUpdate && (manualOpen || autoPopupOpen));
  const effectiveConfirmActiveSession =
    hasActiveSession && confirmActiveSession;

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
        setBypassedVersion(null);
        setDismissedOptionalVersion(null);
        setManualOpen(false);
        setConfirmActiveSession(false);
        setDownloadFailedWarning('');
        setPendingUpdate(null);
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
        setBypassedVersion(null);
        setDownloadFailedWarning('');
      }
      setPendingUpdate(normalized);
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
    if (!desktop || !autoPopupOpen || !pendingUpdate) return;
    const now = Date.now();
    if (
      lastNotifiedAt.current === null ||
      now - lastNotifiedAt.current >= UPDATE_CHECK_INTERVAL_MS
    ) {
      lastNotifiedAt.current = now;
      void api.notifyUpdateAvailable(pendingUpdate.version).catch(() => {});
    }
  }, [autoPopupOpen, pendingUpdate]);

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
    setBypassedVersion(pendingUpdate.version);
    setManualOpen(false);
    setConfirmActiveSession(false);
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
    if (pendingUpdate) {
      setDismissedOptionalVersion(pendingUpdate.version);
    }
    setManualOpen(false);
    setConfirmActiveSession(false);
    setInstallError('');
  }, [
    failOpenAfterDownloadError,
    installError,
    installing,
    mandatory,
    pendingUpdate,
  ]);

  const openFromButton = useCallback(() => {
    bypassedVersionRef.current = null;
    setBypassedVersion(null);
    setConfirmActiveSession(false);
    setInstallError('');
    setManualOpen(true);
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
    async (activeSession: boolean) => {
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
      if (activeSession && !effectiveConfirmActiveSession) {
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
    [effectiveConfirmActiveSession, installing, pendingUpdate],
  );

  return {
    pendingUpdate,
    version: pendingUpdate?.version ?? '',
    mandatory,
    popupOpen,
    isAppBlocked: Boolean(popupOpen && mandatory && !bypassedOnError),
    showSidebarButton: Boolean(
      pendingUpdate &&
      (bypassedOnError || dismissedOptionalVersion === pendingUpdate.version),
    ),
    warningMessage: downloadFailedWarning || checkWarning,
    confirmActiveSession: effectiveConfirmActiveSession,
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
