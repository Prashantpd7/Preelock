import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { desktop } from '../services/api';

/**
 * A message the app shows inside its own window.
 *
 * Why this exists: macOS will not present a notification banner for the app
 * that is already frontmost. It consults the app's
 * `willPresentNotification` delegate, the delegate answers, and the system
 * then shows nothing — measured directly with `active=1` in the lifecycle log,
 * for `.banner` and for `.alert` alike. The notification is still delivered,
 * so it plays its sound and waits in Notification Center, which is exactly the
 * complaint about closing Preelock during a session: the user heard it and had
 * to open Notification Center to read it.
 *
 * A refused close can only ever happen while the user is looking at the
 * window, so the window is the only channel that reliably reaches them. The
 * OS notification is still sent, because it does work whenever another app has
 * focus (tray menu, Cmd+Q from elsewhere).
 */
type Notice = { title: string; body: string; key: number };

/** Long enough to read two lines, short enough to never feel like a dialog. */
const VISIBLE_MS = 6000;

export function AppNotice() {
  const [notice, setNotice] = useState<Notice | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    // Outside the desktop shell there is no Rust to listen to, and the
    // Tauri event module is never even loaded.
    if (!desktop) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void import('@tauri-apps/api/event')
      .then(({ listen }) =>
        listen<{ title?: string; body?: string }>(
          'preelock-notice',
          (event) => {
            if (disposed) return;
            const payload = event.payload ?? {};
            const title = (payload.title ?? '').trim();
            const body = (payload.body ?? '').trim();
            if (!title && !body) return;
            setNotice({ title, body, key: Date.now() });
          },
        ),
      )
      .then((stop) => {
        if (disposed) stop();
        else unlisten = stop;
      })
      .catch(() => {
        // No event channel: the OS notification alone still covers the cases
        // where it is presented, so a missing listener is not a failure.
      });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  // Restart the timer for every new message instead of stacking notices.
  useEffect(() => {
    if (!notice) return;
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setNotice(null), VISIBLE_MS);
    return () => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
    };
  }, [notice]);

  if (!notice) return null;

  return (
    <div
      className="app-notice"
      role="status"
      aria-live="polite"
      key={notice.key}
    >
      <div className="app-notice-copy">
        {notice.title ? <strong>{notice.title}</strong> : null}
        {notice.body ? <span>{notice.body}</span> : null}
      </div>
      <button
        type="button"
        className="icon-button"
        aria-label="Dismiss message"
        onClick={() => setNotice(null)}
      >
        <X size={16} />
      </button>
    </div>
  );
}
