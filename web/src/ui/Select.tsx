import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown, Search } from "lucide-react";
import "./select.css";

export type SelectOption = {
  value: string;
  label: string;
  /** Second line, also searched. */
  hint?: string;
  /** Stays above the sorted options, for choices like "All users". */
  pinned?: boolean;
};

/** Lists longer than this get a search box; shorter ones jump by typing. */
const SEARCH_ABOVE = 5;
const GAP = 6;
const EDGE = 8;
const MAX_HEIGHT = 340;
const MIN_WIDTH = 180;
const TYPEAHEAD_MS = 600;

type Place = { left: number; width: number; maxHeight: number; top?: number; bottom?: number };

function placeFor(trigger: HTMLElement): Place {
  const r = trigger.getBoundingClientRect();
  const width = Math.min(Math.max(r.width, MIN_WIDTH), window.innerWidth - EDGE * 2);
  const left = Math.max(EDGE, Math.min(r.left, window.innerWidth - EDGE - width));
  const below = window.innerHeight - r.bottom - GAP - EDGE;
  const above = r.top - GAP - EDGE;
  if (below < Math.min(MAX_HEIGHT, 240) && above > below) {
    return {
      left,
      width,
      bottom: window.innerHeight - r.top + GAP,
      maxHeight: Math.min(MAX_HEIGHT, above),
    };
  }
  return { left, width, top: r.bottom + GAP, maxHeight: Math.min(MAX_HEIGHT, below) };
}

// Numeric, so 7d comes before 30d and user2 before user10.
const byLabel = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

function sorted(options: SelectOption[]) {
  return [...options].sort(
    (a, b) => Number(!!b.pinned) - Number(!!a.pinned) || byLabel.compare(a.label, b.label),
  );
}

function matches(o: SelectOption, query: string) {
  const text = `${o.label} ${o.hint ?? ""}`.toLowerCase();
  return query
    .toLowerCase()
    .split(/\s+/)
    .every((word) => text.includes(word));
}

/** Themed dropdown, sorted by label with pinned options first. The list is drawn in <body>, so no panel can clip it. */
export default function Select({
  value,
  options: unsorted,
  onChange,
  id,
  prefix,
  placeholder = "Choose…",
  className,
  title,
  disabled,
  "aria-label": ariaLabel,
}: {
  value: string;
  options: SelectOption[];
  onChange: (value: string) => void;
  id?: string;
  /** Short label shown inside the control, before the value. */
  prefix?: string;
  placeholder?: string;
  className?: string;
  title?: string;
  disabled?: boolean;
  "aria-label"?: string;
}) {
  const listId = useId();
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popRef = useRef<HTMLDivElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const activeRef = useRef<HTMLDivElement | null>(null);
  const typed = useRef({ text: "", at: 0 });
  const [place, setPlace] = useState<Place | null>(null);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);

  const options = useMemo(() => sorted(unsorted), [unsorted]);
  const open = place !== null;
  const searchable = options.length > SEARCH_ABOVE;
  const selected = options.find((o) => o.value === value);
  const shown = useMemo(() => {
    const q = query.trim();
    return q ? options.filter((o) => matches(o, q)) : options;
  }, [options, query]);
  const activeId = open && shown[active] ? `${listId}-${active}` : undefined;

  function show() {
    if (!triggerRef.current || disabled) return;
    setQuery("");
    setActive(Math.max(0, options.findIndex((o) => o.value === value)));
    setPlace(placeFor(triggerRef.current));
  }

  function close() {
    setPlace(null);
    triggerRef.current?.focus();
  }

  function choose(o: SelectOption) {
    close();
    if (o.value !== value) onChange(o.value);
  }

  useEffect(() => {
    if (!open) return;
    const reposition = (e: Event) => {
      if (popRef.current?.contains(e.target as Node)) return;
      if (triggerRef.current) setPlace(placeFor(triggerRef.current));
    };
    const onPointerDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!popRef.current?.contains(t) && !triggerRef.current?.contains(t)) setPlace(null);
    };
    // On touch screens focusing the search box would raise the keyboard over the list.
    if (!window.matchMedia?.("(pointer: coarse)").matches) searchRef.current?.focus();
    window.addEventListener("scroll", reposition, true);
    window.addEventListener("resize", reposition);
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      window.removeEventListener("scroll", reposition, true);
      window.removeEventListener("resize", reposition);
      document.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, [open]);

  useLayoutEffect(() => {
    if (open) activeRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [open, active, shown]);

  function jumpTo(key: string) {
    const now = Date.now();
    const text = now - typed.current.at > TYPEAHEAD_MS ? key : typed.current.text + key;
    typed.current = { text, at: now };
    const i = options.findIndex((o) => o.label.toLowerCase().startsWith(text.toLowerCase()));
    if (i >= 0) setActive(i);
  }

  function onKeyDown(e: React.KeyboardEvent) {
    const inSearch = e.target === searchRef.current;
    if (!open) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        show();
      }
      return;
    }
    if (e.nativeEvent.isComposing) return;
    const last = shown.length - 1;
    if (e.key === "Tab") {
      // Back on the control first, so Tab moves on from there.
      close();
      return;
    }
    if (e.key === "Escape") {
      // Only the list closes, not the dialog or drawer around it.
      e.stopPropagation();
      close();
    } else if (e.key === "ArrowDown") setActive((i) => (i >= last ? 0 : i + 1));
    else if (e.key === "ArrowUp") setActive((i) => (i <= 0 ? Math.max(0, last) : i - 1));
    else if (e.key === "PageDown") setActive((i) => Math.max(0, Math.min(last, i + 8)));
    else if (e.key === "PageUp") setActive((i) => Math.max(0, i - 8));
    else if (e.key === "Home" && !inSearch) setActive(0);
    else if (e.key === "End" && !inSearch) setActive(Math.max(0, last));
    else if (e.key === "Enter" || (e.key === " " && !inSearch)) {
      if (shown[active]) choose(shown[active]);
    } else {
      if (!inSearch && e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) jumpTo(e.key);
      return;
    }
    e.preventDefault();
  }

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        id={id}
        className={"select" + (className ? ` ${className}` : "")}
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-activedescendant={activeId}
        aria-label={ariaLabel}
        title={title}
        disabled={disabled}
        onClick={() => (open ? close() : show())}
        onKeyDown={onKeyDown}
      >
        {prefix && (
          <span className="select__prefix" aria-hidden="true">
            {prefix}
          </span>
        )}
        <span className={"select__value" + (selected ? "" : " is-empty")}>
          {selected?.label ?? placeholder}
        </span>
        <ChevronDown className="select__chevron" size={14} strokeWidth={1.8} aria-hidden="true" />
      </button>

      {place &&
        createPortal(
          <div ref={popRef} className="select-pop" style={place} onKeyDown={onKeyDown}>
            {searchable && (
              <div className="select-pop__search">
                <Search size={14} strokeWidth={1.8} aria-hidden="true" />
                <input
                  ref={searchRef}
                  type="text"
                  role="combobox"
                  aria-expanded="true"
                  aria-controls={listId}
                  aria-activedescendant={activeId}
                  aria-autocomplete="list"
                  aria-label={`Search ${ariaLabel ?? "options"}`}
                  placeholder={`Search ${options.length} options`}
                  autoComplete="off"
                  spellCheck={false}
                  value={query}
                  onChange={(e) => {
                    setQuery(e.target.value);
                    setActive(0);
                  }}
                />
              </div>
            )}
            <div id={listId} role="listbox" aria-label={ariaLabel} className="select-pop__list">
              {shown.map((o, i) => (
                <div
                  key={o.value}
                  id={`${listId}-${i}`}
                  ref={i === active ? activeRef : undefined}
                  role="option"
                  aria-selected={o.value === value}
                  className={"select-pop__option" + (i === active ? " is-active" : "")}
                  // Keep focus where the keyboard handling is.
                  onMouseDown={(e) => e.preventDefault()}
                  onMouseMove={() => i !== active && setActive(i)}
                  onClick={() => choose(o)}
                >
                  <span className="select-pop__text">
                    <span className="select-pop__label">{o.label}</span>
                    {o.hint && <span className="select-pop__hint">{o.hint}</span>}
                  </span>
                  {o.value === value && <Check size={14} strokeWidth={2.2} aria-hidden="true" />}
                </div>
              ))}
            </div>
            {shown.length === 0 && (
              <p className="select-pop__none" role="status">
                {query.trim() ? `Nothing matches “${query.trim()}”.` : "Nothing to choose from."}
              </p>
            )}
          </div>,
          document.body,
        )}
    </>
  );
}
