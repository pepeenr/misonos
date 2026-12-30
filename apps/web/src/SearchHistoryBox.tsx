import { History, X } from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { matchingSearches, type SearchHistory } from "./searchHistory.js";

export interface SearchHistoryBoxProps {
  history: SearchHistory;
  /** What's in the search box. */
  query: string;
  /** A past search was picked. */
  onPick: (text: string) => void;
  className?: string;
  /** The search input. */
  children: ReactNode;
}

/** A search input with this device's past searches in a list under it, while it has the focus. */
export function SearchHistoryBox({ history, query, onPick, className, children }: SearchHistoryBoxProps) {
  const [open, setOpen] = useState(false);
  const boxRef = useRef<HTMLSpanElement | null>(null);
  const shown = open ? matchingSearches(history.entries, query) : [];

  const input = () => boxRef.current?.querySelector("input") ?? null;
  const rows = () => [...(boxRef.current?.querySelectorAll<HTMLButtonElement>(".search-history-pick") ?? [])];

  // However the search was sent (Enter, the phone keyboard's search key), the list is done.
  useEffect(() => {
    const form = boxRef.current?.closest("form");
    const close = () => setOpen(false);
    form?.addEventListener("submit", close);
    return () => form?.removeEventListener("submit", close);
  }, []);

  const onKeyDown = (event: KeyboardEvent) => {
    if (shown.length === 0) return;
    if (event.key === "Escape") {
      input()?.focus();
      setOpen(false);
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      // -1 is the search box itself, above the first row.
      const all = rows();
      const at = all.findIndex((row) => row.parentElement?.contains(document.activeElement));
      const next = at + (event.key === "ArrowDown" ? 1 : -1);
      if (next < 0) input()?.focus();
      else all[Math.min(next, all.length - 1)]?.focus();
    } else return;
    event.preventDefault();
    event.stopPropagation();
  };

  return (
    <span
      ref={boxRef}
      className={`search-history-box${className ? ` ${className}` : ""}`}
      onFocus={(event) => { if (event.target instanceof HTMLInputElement) setOpen(true); }}
      onClick={(event) => { if (event.target instanceof HTMLInputElement) setOpen(true); }}
      onInput={() => setOpen(true)}
      onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false); }}
      onKeyDown={onKeyDown}
    >
      {children}
      {shown.length > 0 ? (
        // Pressing in the list keeps the focus in the box, so the list doesn't close first.
        <div className="search-history" role="group" aria-label="Recent searches" onMouseDown={(event) => event.preventDefault()}>
          <ul>
            {shown.map((entry) => (
              <li key={entry}>
                <button
                  type="button"
                  className="search-history-pick"
                  onClick={() => {
                    setOpen(false);
                    input()?.blur();
                    onPick(entry);
                  }}
                >
                  <History size={15} aria-hidden="true" />
                  <span>{entry}</span>
                </button>
                <button
                  type="button"
                  className="search-history-remove"
                  aria-label={`Remove “${entry}” from recent searches`}
                  onClick={() => {
                    input()?.focus();
                    history.remove(entry);
                  }}
                >
                  <X size={15} aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
          <button type="button" className="search-history-clear" onClick={() => { input()?.focus(); history.clear(); }}>
            Clear recent searches
          </button>
        </div>
      ) : null}
    </span>
  );
}
