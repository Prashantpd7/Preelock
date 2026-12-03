import { useEffect, useRef, type ReactNode } from 'react';
import { X, Check } from 'lucide-react';
import { useAppStore } from '../state/store';
export function SettingRow({
  title,
  hint,
  children,
}: {
  title: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <div className="preference-row">
      <div className="preference-label">
        <h3>{title}</h3>
        {hint && <p>{hint}</p>}
      </div>
      <div className="preference-control">{children}</div>
    </div>
  );
}
export function Toggle({
  label,
  checked,
  onChange,
  disabled = false,
}: {
  label: string;
  checked: boolean;
  onChange: (value: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-label={label}
      aria-checked={checked}
      className="toggle"
      disabled={disabled}
      onClick={() => onChange(!checked)}
    >
      <span>{checked && <Check size={12} />}</span>
    </button>
  );
}
export function Choices<T extends string>({
  label,
  value,
  choices,
  onChange,
  disabled = false,
}: {
  label: string;
  value: T;
  choices: readonly (readonly [T, string])[];
  onChange: (value: T) => void;
  disabled?: boolean;
}) {
  return (
    <div className="segmented" role="group" aria-label={label}>
      {choices.map(([id, text]) => (
        <button
          type="button"
          key={id}
          disabled={disabled}
          aria-pressed={id === value}
          onClick={() => onChange(id)}
        >
          {text}
        </button>
      ))}
    </div>
  );
}
export function Modal({
  title,
  children,
  onClose,
  hideClose = false,
  className,
}: {
  title: string;
  children: ReactNode;
  onClose?: () => void;
  hideClose?: boolean;
  className?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const isPaused = useAppStore((s) => Boolean(s.data?.preferences?.paused));
  useEffect(() => {
    const el = ref.current;
    if (isPaused) {
      if (el?.open) {
        if (el.close) {
          el.close();
        } else {
          el.removeAttribute('open');
        }
      }
      return;
    }
    if (el?.showModal) {
      el.showModal();
    } else {
      el?.setAttribute('open', '');
    }
    if (el && document.activeElement === closeRef.current) {
      el.focus({ preventScroll: true });
    }
    return () => {
      if (el?.close) {
        if (el.open) el.close();
      } else {
        el?.removeAttribute('open');
      }
    };
  }, [isPaused]);
  return (
    <dialog
      ref={ref}
      tabIndex={-1}
      className={[
        'settings-dialog',
        className,
        isPaused ? 'is-powered-off-dim' : '',
      ]
        .filter(Boolean)
        .join(' ')}
      inert={isPaused ? true : undefined}
      aria-label={title}
      onCancel={(e) => {
        if (hideClose) {
          e.preventDefault();
        } else {
          onClose?.();
        }
      }}
      onKeyDown={(e) => {
        if (hideClose && e.key === 'Escape') {
          e.preventDefault();
        }
      }}
    >
      <div className="dialog-heading">
        <h2>{title}</h2>
        {!hideClose && onClose && (
          <button
            ref={closeRef}
            type="button"
            className="icon-button"
            aria-label="Close dialog"
            onClick={onClose}
          >
            <X size={20} />
          </button>
        )}
      </div>
      {children}
    </dialog>
  );
}
