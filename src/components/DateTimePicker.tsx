import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Calendar, ChevronLeft, ChevronRight, Clock } from 'lucide-react';

const MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

const FULL_MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const;

const WEEKDAYS = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'] as const;

const HOURS_12 = [12, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] as const;
const MINUTES = Array.from({ length: 60 }, (_, i) => i);

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function todayIsoDate(now: Date = new Date()): string {
  return `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
}

function parseIsoDate(
  iso: string,
): { year: number; month: number; day: number } | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso.trim());
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return { year, month, day };
}

function formatDateLabel(iso: string): string {
  const parsed = parseIsoDate(iso);
  if (!parsed) return 'Pick date';
  return `${parsed.day} ${MONTHS[parsed.month - 1]} ${parsed.year}`;
}

function parseTimeParts(
  hhmm: string,
): { hour12: number; minute: number; period: 'AM' | 'PM' } | null {
  const m = /^(\d{2}):(\d{2})$/.exec(hhmm.trim());
  if (!m) return null;
  const h24 = Number(m[1]);
  const minute = Number(m[2]);
  if (h24 < 0 || h24 > 23 || minute < 0 || minute > 59) return null;
  const period: 'AM' | 'PM' = h24 >= 12 ? 'PM' : 'AM';
  const hour12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return { hour12, minute, period };
}

function to24HourTime(
  hour12: number,
  minute: number,
  period: 'AM' | 'PM',
): string {
  let h24 = hour12 % 12;
  if (period === 'PM') h24 += 12;
  return `${pad2(h24)}:${pad2(minute)}`;
}

function formatTimeLabel(hhmm: string): string {
  const parts = parseTimeParts(hhmm);
  if (!parts) return 'Pick time';
  return `${parts.hour12}:${pad2(parts.minute)} ${parts.period}`;
}

function defaultSuggestedTime(): {
  hour12: number;
  minute: number;
  period: 'AM' | 'PM';
} {
  const d = new Date(Date.now() + 5 * 60_000);
  const h24 = d.getHours();
  return {
    hour12: h24 % 12 === 0 ? 12 : h24 % 12,
    minute: d.getMinutes(),
    period: h24 >= 12 ? 'PM' : 'AM',
  };
}

function useFloatingPosition(
  open: boolean,
  triggerRef: React.RefObject<HTMLButtonElement | null>,
  panelWidth: number,
  estimatedHeight: number,
) {
  const [pos, setPos] = useState<{ top: number; left: number }>({
    top: 0,
    left: 0,
  });

  useLayoutEffect(() => {
    if (!open) return;
    const update = () => {
      const rect = triggerRef.current?.getBoundingClientRect();
      if (!rect) return;
      const margin = 8;
      const spaceBelow = window.innerHeight - rect.bottom - margin;
      const openAbove = spaceBelow < estimatedHeight && rect.top > spaceBelow;
      const top = openAbove
        ? Math.max(margin, rect.top - estimatedHeight - 6)
        : Math.min(
            window.innerHeight - estimatedHeight - margin,
            rect.bottom + 6,
          );
      const left = Math.max(
        margin,
        Math.min(rect.left, window.innerWidth - panelWidth - margin),
      );
      setPos({ top, left });
    };
    update();
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
    };
  }, [open, triggerRef, panelWidth, estimatedHeight]);

  return pos;
}

export function TimePicker({
  label,
  ariaLabel,
  value,
  onChange,
  disabled = false,
  className = '',
  hideA11yInput = false,
}: {
  label?: string;
  ariaLabel?: string;
  value: string;
  onChange: (hhmm: string) => void;
  disabled?: boolean;
  className?: string;
  hideA11yInput?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const inputId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const hourListRef = useRef<HTMLDivElement>(null);
  const minuteListRef = useRef<HTMLDivElement>(null);
  const pos = useFloatingPosition(open, triggerRef, 224, 248);

  const parsed = parseTimeParts(value);
  const fallback = useMemo(
    () =>
      open
        ? defaultSuggestedTime()
        : { hour12: 9, minute: 0, period: 'AM' as const },
    [open],
  );
  const current = parsed ?? fallback;

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    try {
      hourListRef.current
        ?.querySelector('[aria-selected="true"]')
        ?.scrollIntoView({ block: 'nearest' });
      minuteListRef.current
        ?.querySelector('[aria-selected="true"]')
        ?.scrollIntoView({ block: 'nearest' });
    } catch {
      // jsdom does not implement scrollIntoView.
    }
  }, [open]);

  function commit(hour12: number, minute: number, period: 'AM' | 'PM') {
    onChange(to24HourTime(hour12, minute, period));
  }

  const accessibleName = ariaLabel ?? label ?? 'Time';

  return (
    <div className={`picker-field ${className}`.trim()}>
      {label && <label htmlFor={inputId}>{label}</label>}
      {!hideA11yInput && (
        <input
          id={inputId}
          type="text"
          className="picker-a11y-input"
          aria-label={ariaLabel}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          tabIndex={-1}
          aria-hidden="true"
        />
      )}
      <div className="picker-wrap">
        <button
          ref={triggerRef}
          type="button"
          className={`picker-trigger ${!parsed ? 'placeholder' : ''}`.trim()}
          aria-label={`Choose ${accessibleName.toLowerCase()}`}
          aria-haspopup="dialog"
          aria-expanded={open}
          disabled={disabled}
          onClick={() => {
            if (!disabled) setOpen((v) => !v);
          }}
        >
          <Clock size={14} className="picker-icon" aria-hidden="true" />
          <span className="picker-value">{formatTimeLabel(value)}</span>
        </button>
        {open && (
          <>
            <div
              className="picker-backdrop"
              onClick={() => setOpen(false)}
              aria-hidden="true"
            />
            <div
              className="picker-popover time-popover"
              role="dialog"
              aria-label={`${accessibleName} clock`}
              style={{ top: pos.top, left: pos.left }}
            >
              <div className="time-popover-head">
                <span className="time-popover-readout">
                  {current.hour12}:{pad2(current.minute)}
                </span>
                <div
                  className="period-toggle"
                  role="group"
                  aria-label="AM or PM"
                >
                  {(['AM', 'PM'] as const).map((p) => (
                    <button
                      key={p}
                      type="button"
                      className={current.period === p ? 'active' : ''}
                      aria-pressed={current.period === p}
                      onClick={() => commit(current.hour12, current.minute, p)}
                    >
                      {p}
                    </button>
                  ))}
                </div>
              </div>
              <div className="time-columns">
                <div className="time-col">
                  <span className="time-col-label">Hr</span>
                  <div
                    className="time-col-list"
                    ref={hourListRef}
                    role="listbox"
                    aria-label="Hour"
                  >
                    {HOURS_12.map((h) => (
                      <button
                        key={h}
                        type="button"
                        role="option"
                        aria-selected={current.hour12 === h}
                        className={`time-cell ${current.hour12 === h ? 'selected' : ''}`.trim()}
                        onClick={() =>
                          commit(h, current.minute, current.period)
                        }
                      >
                        {pad2(h)}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="time-col">
                  <span className="time-col-label">Min</span>
                  <div
                    className="time-col-list"
                    ref={minuteListRef}
                    role="listbox"
                    aria-label="Minute"
                  >
                    {MINUTES.map((m) => (
                      <button
                        key={m}
                        type="button"
                        role="option"
                        aria-selected={current.minute === m}
                        className={`time-cell ${current.minute === m ? 'selected' : ''}`.trim()}
                        onClick={() =>
                          commit(current.hour12, m, current.period)
                        }
                      >
                        {pad2(m)}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
              <div className="picker-footer">
                <button
                  type="button"
                  className="picker-done"
                  onClick={() => {
                    if (!parsed) {
                      commit(current.hour12, current.minute, current.period);
                    }
                    setOpen(false);
                    triggerRef.current?.focus();
                  }}
                >
                  Done
                </button>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function DateButton({
  value,
  minDate,
  onChange,
  disabled = false,
  ariaLabel = 'Choose date',
}: {
  value: string;
  minDate?: string;
  onChange: (isoDate: string) => void;
  disabled?: boolean;
  ariaLabel?: string;
}) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const pos = useFloatingPosition(open, triggerRef, 252, 290);

  const today = todayIsoDate();
  const parsedValue = parseIsoDate(value) ?? parseIsoDate(today)!;
  const [viewYear, setViewYear] = useState(parsedValue.year);
  const [viewMonth, setViewMonth] = useState(parsedValue.month);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  const minParsed = minDate ? parseIsoDate(minDate) : null;
  const canGoPrev =
    !minParsed ||
    viewYear > minParsed.year ||
    (viewYear === minParsed.year && viewMonth > minParsed.month);

  function prevMonth() {
    if (!canGoPrev) return;
    if (viewMonth === 1) {
      setViewYear((y) => y - 1);
      setViewMonth(12);
    } else {
      setViewMonth((m) => m - 1);
    }
  }

  function nextMonth() {
    if (viewMonth === 12) {
      setViewYear((y) => y + 1);
      setViewMonth(1);
    } else {
      setViewMonth((m) => m + 1);
    }
  }

  const firstWeekday = new Date(viewYear, viewMonth - 1, 1).getDay();
  const daysInMonth = new Date(viewYear, viewMonth, 0).getDate();
  const cells: Array<{ day: number; iso: string } | null> = [];
  for (let i = 0; i < firstWeekday; i++) cells.push(null);
  for (let d = 1; d <= daysInMonth; d++) {
    cells.push({
      day: d,
      iso: `${viewYear}-${pad2(viewMonth)}-${pad2(d)}`,
    });
  }

  return (
    <div className="picker-wrap">
      <button
        ref={triggerRef}
        type="button"
        className="picker-trigger"
        aria-label={ariaLabel}
        aria-haspopup="dialog"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => {
          if (disabled) return;
          if (!open) {
            const p = parseIsoDate(value) ?? parseIsoDate(todayIsoDate())!;
            setViewYear(p.year);
            setViewMonth(p.month);
          }
          setOpen((v) => !v);
        }}
      >
        <Calendar size={14} className="picker-icon" aria-hidden="true" />
        <span className="picker-value">{formatDateLabel(value)}</span>
      </button>
      {open && (
        <>
          <div
            className="picker-backdrop"
            onClick={() => setOpen(false)}
            aria-hidden="true"
          />
          <div
            className="picker-popover calendar-popover"
            role="dialog"
            aria-label="Choose date calendar"
            style={{ top: pos.top, left: pos.left }}
          >
            <div className="calendar-head">
              <button
                type="button"
                className="calendar-nav"
                aria-label="Previous month"
                disabled={!canGoPrev}
                onClick={prevMonth}
              >
                <ChevronLeft size={14} />
              </button>
              <span className="calendar-title">
                {FULL_MONTHS[viewMonth - 1]} {viewYear}
              </span>
              <button
                type="button"
                className="calendar-nav"
                aria-label="Next month"
                onClick={nextMonth}
              >
                <ChevronRight size={14} />
              </button>
            </div>
            <div className="calendar-weekdays" aria-hidden="true">
              {WEEKDAYS.map((w) => (
                <span key={w}>{w}</span>
              ))}
            </div>
            <div className="calendar-grid">
              {cells.map((cell, idx) => {
                if (!cell) return <span key={`empty-${idx}`} />;
                const isPast = Boolean(minDate && cell.iso < minDate);
                const isSelected = cell.iso === value;
                const isToday = cell.iso === today;
                return (
                  <button
                    key={cell.iso}
                    type="button"
                    disabled={isPast}
                    className={[
                      'calendar-day',
                      isSelected ? 'selected' : '',
                      isToday ? 'today' : '',
                    ]
                      .filter(Boolean)
                      .join(' ')}
                    aria-pressed={isSelected}
                    onClick={() => {
                      onChange(cell.iso);
                      setOpen(false);
                      triggerRef.current?.focus();
                    }}
                  >
                    {cell.day}
                  </button>
                );
              })}
            </div>
            <div className="picker-footer">
              <button
                type="button"
                className="picker-today"
                onClick={() => {
                  onChange(today);
                  setOpen(false);
                  triggerRef.current?.focus();
                }}
              >
                Today
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

/**
 * Combined Date + Time picker for one-shot scheduling (`YYYY-MM-DDTHH:MM`).
 * Defaults the date automatically to today so a user scheduling for today
 * only has to pick the time, while clicking the date opens a compact
 * calendar popover and clicking the time opens a compact AM/PM clock.
 */
export function DateTimePicker({
  label,
  value,
  onChange,
  disabled = false,
}: {
  label: string;
  value: string;
  onChange: (datetimeLocal: string) => void;
  disabled?: boolean;
}) {
  const inputId = useId();
  const [fallbackDate, setFallbackDate] = useState(() => todayIsoDate());

  const hasSeparator = value.includes('T');
  const parsedDate = hasSeparator ? value.slice(0, 10) : '';
  const datePart = parseIsoDate(parsedDate) ? parsedDate : fallbackDate;
  const timePart = hasSeparator ? value.slice(11, 16) : '';

  function handleDateChange(nextDate: string) {
    setFallbackDate(nextDate);
    if (parseTimeParts(timePart)) {
      onChange(`${nextDate}T${timePart}`);
    }
  }

  function handleTimeChange(nextTime: string) {
    if (parseTimeParts(nextTime)) {
      onChange(`${datePart}T${nextTime}`);
    }
  }

  return (
    <div className="picker-field">
      <label htmlFor={inputId}>{label}</label>
      <input
        id={inputId}
        type="text"
        className="picker-a11y-input"
        value={value}
        onChange={(e) => {
          const next = e.target.value;
          if (next.includes('T') && parseIsoDate(next.slice(0, 10))) {
            setFallbackDate(next.slice(0, 10));
          } else if (!next) {
            setFallbackDate(todayIsoDate());
          }
          onChange(next);
        }}
        tabIndex={-1}
        aria-hidden="true"
      />
      <div className="datetime-row">
        <DateButton
          value={datePart}
          minDate={todayIsoDate()}
          disabled={disabled}
          ariaLabel="Choose start date"
          onChange={handleDateChange}
        />
        <TimePicker
          ariaLabel="Start time"
          value={timePart}
          disabled={disabled}
          hideA11yInput
          onChange={handleTimeChange}
        />
      </div>
    </div>
  );
}
