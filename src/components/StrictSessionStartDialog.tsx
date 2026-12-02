import { useEffect, useState } from 'react';
import { Modal } from './SettingsControls';

/**
 * 5-second warning popup shown after clicking Start/Create on a strict
 * session or schedule. The primary action button stays disabled with a
 * 5-second countdown so the user reads the warning first, then enables
 * so the user can click to start or schedule.
 */
export function StrictSessionStartDialog({
  actionLabel,
  busy,
  onConfirm,
  onCancel,
}: {
  actionLabel: string;
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const [secondsLeft, setSecondsLeft] = useState(5);

  useEffect(() => {
    const timer = window.setInterval(() => {
      setSecondsLeft((prev) => {
        if (prev <= 1) {
          window.clearInterval(timer);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, []);

  return (
    <Modal title="Strict session" onClose={onCancel}>
      <div className="dialog-stack">
        <p>
          This is a strict session. You cannot stop it or use the blocked apps
          and websites until the time is over. This cannot be undone.
        </p>
        <div className="row controls" style={{ justifyContent: 'flex-end' }}>
          <button
            type="button"
            className="secondary"
            onClick={onCancel}
            disabled={busy}
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={busy || secondsLeft > 0}
          >
            {secondsLeft > 0 ? String(secondsLeft) : actionLabel}
          </button>
        </div>
      </div>
    </Modal>
  );
}
