import { useEffect, useId, useRef, useState } from 'react';
import { Search } from 'lucide-react';

export type DropdownOption = {
  value: string;
  label: string;
};

type DropdownProps = {
  /** Current value; must match one option's value, or '' for a placeholder option. */
  value: string;
  options: DropdownOption[];
  onChange: (value: string) => void;
  disabled?: boolean;
  searchable?: boolean;
  searchPlaceholder?: string;
};

/**
 * Shared app-rendered dropdown replacing the native <select> elements.
 * The trigger keeps the native select's look (full width, 44px min-height,
 * 12px 13px padding with room for the chevron at right 12px center); only
 * the opened list is app-rendered, following the SessionCard "⋯" menu
 * pattern (fixed backdrop, panel anchored flush under the trigger).
 *
 * Accessibility uses the listbox/option pattern: the trigger keeps focus
 * while open (or the search input when `searchable` is set) and tracks the
 * highlighted option with aria-activedescendant, so focus returns to the
 * trigger when the panel closes. The trigger and every option are
 * type="button", so choosing an option inside a <form> never submits it.
 */
export function Dropdown({
  value,
  options,
  onChange,
  disabled,
  searchable = false,
  searchPlaceholder = 'Search...',
}: DropdownProps) {
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  const [query, setQuery] = useState('');
  const triggerRef = useRef<HTMLButtonElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const wrapRef = useRef<HTMLDivElement>(null);
  const rawId = useId().replace(/:/g, '');
  const listboxId = `dropdown-${rawId}-listbox`;
  const optionId = (index: number) => `dropdown-${rawId}-option-${index}`;

  const selectedLabel =
    options.find((option) => option.value === value)?.label ?? '';
  const trimmedQuery = searchable ? query.trim().toLowerCase() : '';
  const visibleOptions = trimmedQuery
    ? options.filter((option) =>
        option.label.toLowerCase().includes(trimmedQuery),
      )
    : options;
  const selectedIndex = visibleOptions.findIndex(
    (option) => option.value === value,
  );
  const safeActive =
    activeIndex === null || visibleOptions.length === 0
      ? null
      : Math.min(activeIndex, visibleOptions.length - 1);

  useEffect(() => {
    if (open && searchable) {
      searchInputRef.current?.focus();
    }
  }, [open, searchable]);

  useEffect(() => {
    if (!open || safeActive === null) return;
    try {
      optionRefs.current[safeActive]?.scrollIntoView({ block: 'nearest' });
    } catch {
      // jsdom and some embeds lack scrollIntoView; highlighting still works.
    }
  }, [open, safeActive]);

  function openWithActive(index: number | null) {
    if (disabled || options.length === 0) return;
    setQuery('');
    setActiveIndex(index);
    setOpen(true);
  }

  function close(focusTrigger: boolean) {
    setOpen(false);
    setActiveIndex(null);
    setQuery('');
    if (focusTrigger) triggerRef.current?.focus();
  }

  function select(index: number) {
    const option = visibleOptions[index];
    if (!option) return;
    onChange(option.value);
    close(true);
  }

  function handleListNavigation(
    e: React.KeyboardEvent,
    allowSpaceSelect: boolean,
  ): boolean {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (visibleOptions.length === 0) return true;
      setActiveIndex((current) =>
        Math.min((current ?? -1) + 1, visibleOptions.length - 1),
      );
      return true;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (visibleOptions.length === 0) return true;
      setActiveIndex((current) => Math.max((current ?? 0) - 1, 0));
      return true;
    }
    if (e.key === 'Home' && !searchable) {
      e.preventDefault();
      if (visibleOptions.length > 0) setActiveIndex(0);
      return true;
    }
    if (e.key === 'End' && !searchable) {
      e.preventDefault();
      if (visibleOptions.length > 0) setActiveIndex(visibleOptions.length - 1);
      return true;
    }
    if (e.key === 'Enter' || (allowSpaceSelect && e.key === ' ')) {
      e.preventDefault();
      if (safeActive !== null) select(safeActive);
      return true;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      close(true);
      return true;
    }
    return false;
  }

  function onTriggerKeyDown(e: React.KeyboardEvent) {
    if (disabled) return;
    if (!open) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        openWithActive(selectedIndex >= 0 ? selectedIndex : 0);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        openWithActive(selectedIndex >= 0 ? selectedIndex : options.length - 1);
      } else if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        openWithActive(selectedIndex >= 0 ? selectedIndex : 0);
      }
      return;
    }
    handleListNavigation(e, true);
  }

  return (
    <div
      className="dropdown-wrap"
      ref={wrapRef}
      onBlur={(e) => {
        if (!wrapRef.current?.contains(e.relatedTarget as Node | null)) {
          close(false);
        }
      }}
    >
      <button
        type="button"
        className="dropdown-trigger"
        ref={triggerRef}
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listboxId : undefined}
        aria-activedescendant={
          open && safeActive !== null ? optionId(safeActive) : undefined
        }
        onClick={() => {
          if (open) close(false);
          else openWithActive(selectedIndex >= 0 ? selectedIndex : 0);
        }}
        onKeyDown={onTriggerKeyDown}
      >
        <span className="dropdown-trigger-label">{selectedLabel}</span>
      </button>
      {open && (
        <>
          <div className="dropdown-backdrop" onClick={() => close(true)} />
          <div className="dropdown-panel">
            {searchable && (
              <div className="dropdown-search-wrap">
                <Search
                  size={14}
                  className="dropdown-search-icon"
                  aria-hidden="true"
                />
                <input
                  ref={searchInputRef}
                  type="search"
                  className="dropdown-search"
                  placeholder={searchPlaceholder}
                  aria-label={searchPlaceholder}
                  aria-controls={listboxId}
                  aria-activedescendant={
                    safeActive !== null ? optionId(safeActive) : undefined
                  }
                  value={query}
                  onChange={(e) => {
                    setQuery(e.target.value);
                    setActiveIndex(0);
                  }}
                  onKeyDown={(e) => handleListNavigation(e, false)}
                />
              </div>
            )}
            <div
              className="dropdown-options"
              role="listbox"
              id={listboxId}
              aria-orientation="vertical"
            >
              {visibleOptions.length ? (
                visibleOptions.map((option, index) => (
                  <button
                    type="button"
                    key={option.value}
                    id={optionId(index)}
                    ref={(el) => {
                      optionRefs.current[index] = el;
                    }}
                    className={[
                      'dropdown-option',
                      index === selectedIndex ? 'selected' : '',
                      index === safeActive ? 'active' : '',
                    ]
                      .filter(Boolean)
                      .join(' ')}
                    role="option"
                    aria-selected={index === selectedIndex}
                    tabIndex={-1}
                    onClick={(event) => {
                      // Stop the enclosing <label> from forwarding this click
                      // to the trigger, which would re-open the list right
                      // after select() closes it.
                      event.preventDefault();
                      select(index);
                    }}
                    onMouseEnter={() => setActiveIndex(index)}
                  >
                    {option.label}
                  </button>
                ))
              ) : (
                <div className="dropdown-empty">No matching apps</div>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
