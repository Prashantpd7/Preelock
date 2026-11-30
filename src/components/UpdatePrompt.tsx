import { AlertTriangle } from 'lucide-react';
import { Modal } from './SettingsControls';
import type { UpdateCheckResult } from '../services/api';
import type { UpdateProgress } from '../hooks/useUpdater';

function formatProgressLabel(progress: UpdateProgress | null): string {
  if (!progress) return 'Downloading update…';
  if (progress.percent !== null) {
    if (progress.percent >= 100) return 'Installing update…';
    return `Downloading update… ${progress.percent}%`;
  }
  if (progress.downloaded > 0) {
    const mb = (progress.downloaded / (1024 * 1024)).toFixed(1);
    return `Downloading update… ${mb} MB`;
  }
  return 'Downloading update…';
}

export function UpdatePrompt({
  update,
  open,
  mandatory,
  hasActiveSession,
  confirmActiveSession,
  installing,
  progress,
  installError,
  onDismiss,
  onFailOpen,
  onCancelConfirm,
  onAction,
}: {
  update: UpdateCheckResult | null;
  open: boolean;
  mandatory: boolean;
  hasActiveSession: boolean;
  confirmActiveSession: boolean;
  installing: boolean;
  progress: UpdateProgress | null;
  installError: string;
  onDismiss: () => void;
  onFailOpen: () => void;
  onCancelConfirm: () => void;
  onAction: (hasActiveSession: boolean) => void;
}) {
  if (!open || !update) return null;

  const isStore = update.channel === 'microsoft_store';
  const notes = update.notes.trim();
  const allowFailOpen = Boolean(installError);
  const lockModal = installing || (mandatory && !allowFailOpen);

  return (
    <Modal
      title="Update Preelock"
      className="update-dialog"
      hideClose={lockModal}
      onClose={lockModal ? undefined : onDismiss}
    >
      <div className="dialog-stack update-dialog-body">
        <p className="update-subtitle">
          {mandatory
            ? `Update required — Preelock version ${update.version} must be installed to continue`
            : `Update Preelock — version ${update.version} is available`}
        </p>

        {notes && !confirmActiveSession && (
          <div className="update-notes" aria-label="Release notes">
            {notes}
          </div>
        )}

        {confirmActiveSession && !isStore && (
          <div className="update-session-warning" role="alert">
            <AlertTriangle size={16} aria-hidden="true" />
            <span>
              You have an active session. Updating will restart Preelock — your
              session and blocks will resume after restart.
            </span>
          </div>
        )}

        {installing && (
          <div className="update-progress" role="status" aria-live="polite">
            <div className="update-progress-track">
              <div
                className="update-progress-fill"
                style={{
                  width: `${progress?.percent ?? 15}%`,
                }}
              />
            </div>
            <span className="small muted">{formatProgressLabel(progress)}</span>
          </div>
        )}

        {installError && (
          <p className="error small" role="alert">
            {installError}
          </p>
        )}

        <div className="update-actions">
          {confirmActiveSession && !isStore ? (
            <>
              {allowFailOpen && (
                <button
                  type="button"
                  className="secondary"
                  disabled={installing}
                  onClick={onFailOpen}
                >
                  Continue for now
                </button>
              )}
              <button
                type="button"
                className="secondary"
                disabled={installing}
                onClick={onCancelConfirm}
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={installing}
                onClick={() => onAction(hasActiveSession)}
              >
                {installing ? 'Updating…' : 'Update and relaunch'}
              </button>
            </>
          ) : (
            <>
              {!mandatory && (
                <button
                  type="button"
                  className="secondary"
                  disabled={installing}
                  onClick={onDismiss}
                >
                  Later
                </button>
              )}
              {mandatory && allowFailOpen && (
                <button
                  type="button"
                  className="secondary"
                  disabled={installing}
                  onClick={onFailOpen}
                >
                  Continue for now
                </button>
              )}
              <button
                type="button"
                disabled={installing}
                onClick={() => onAction(hasActiveSession)}
              >
                {isStore
                  ? 'Update in Microsoft Store'
                  : installing
                    ? 'Updating…'
                    : installError
                      ? 'Retry update'
                      : 'Update'}
              </button>
            </>
          )}
        </div>
      </div>
    </Modal>
  );
}
