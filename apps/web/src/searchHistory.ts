import { useCallback, useState } from "react";

// What was searched for on this device (YouTube links pasted into the box included),
// newest first. It stays in this browser: other phones and the bridge never see it.

export const SEARCH_HISTORY_KEY = "misonos:searchHistory";
const KEEP = 30;

export function readSearchHistory(): string[] {
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem(SEARCH_HISTORY_KEY) ?? "[]");
    return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string" && entry !== "").slice(0, KEEP) : [];
  } catch {
    return [];
  }
}

function saveSearchHistory(entries: string[]): void {
  try {
    if (entries.length > 0) window.localStorage.setItem(SEARCH_HISTORY_KEY, JSON.stringify(entries));
    else window.localStorage.removeItem(SEARCH_HISTORY_KEY);
  } catch {
    // Private mode: the searches just aren't remembered.
  }
}

// Links tell case apart (video ids); words don't.
const sameSearch = (text: string) => (/^https?:\/\//i.test(text) ? text : text.toLowerCase());

/** `entries` with `text` at the front, and nowhere else. */
export function withSearch(entries: string[], text: string): string[] {
  const search = text.trim();
  if (!search) return entries;
  return [search, ...entries.filter((entry) => sameSearch(entry) !== sameSearch(search))].slice(0, KEEP);
}

/** The past searches that hold what's typed; the one already in the box isn't offered. */
export function matchingSearches(entries: string[], typed: string): string[] {
  const text = typed.trim().toLowerCase();
  return entries.filter((entry) => entry.toLowerCase().includes(text) && entry.toLowerCase() !== text);
}

export interface SearchHistory {
  entries: string[];
  add: (text: string) => void;
  remove: (text: string) => void;
  clear: () => void;
}

export function useSearchHistory(): SearchHistory {
  const [entries, setEntries] = useState(readSearchHistory);
  // Read again before each change: another tab may have searched meanwhile.
  const change = useCallback((next: (current: string[]) => string[]) => {
    const changed = next(readSearchHistory());
    saveSearchHistory(changed);
    setEntries(changed);
  }, []);
  const add = useCallback((text: string) => change((current) => withSearch(current, text)), [change]);
  const remove = useCallback((text: string) => change((current) => current.filter((entry) => entry !== text)), [change]);
  const clear = useCallback(() => change(() => []), [change]);
  return { entries, add, remove, clear };
}
