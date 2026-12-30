import { act, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { matchingSearches, readSearchHistory, SEARCH_HISTORY_KEY, useSearchHistory, withSearch } from "./searchHistory.js";
import { SearchHistoryBox } from "./SearchHistoryBox.js";

describe("search history", () => {
  it("keeps the newest first, once each, and only so many", () => {
    expect(withSearch(["dead", "Ripple"], " ripple ")).toEqual(["ripple", "dead"]);
    expect(withSearch(["dead"], "  ")).toEqual(["dead"]);
    // Two videos whose ids differ only in case are two links.
    expect(withSearch(["https://youtu.be/aaaaaaaaaaa"], "https://youtu.be/AAAAAAAAAAA")).toHaveLength(2);
    expect(withSearch(Array.from({ length: 30 }, (_, index) => `s${index}`), "new")).toHaveLength(30);
  });

  it("offers what matches the text typed, not that text itself", () => {
    expect(matchingSearches(["Ripple", "dead", "ripple live"], "ripple")).toEqual(["ripple live"]);
    expect(matchingSearches(["Ripple", "dead"], "")).toEqual(["Ripple", "dead"]);
  });

  it("reads a damaged store as empty", () => {
    window.localStorage.setItem(SEARCH_HISTORY_KEY, "{oops");
    expect(readSearchHistory()).toEqual([]);
    window.localStorage.setItem(SEARCH_HISTORY_KEY, JSON.stringify(["dead", 3]));
    expect(readSearchHistory()).toEqual(["dead"]);
  });
});

function Harness({ onPick }: { onPick: (text: string) => void }) {
  const [query, setQuery] = useState("");
  const history = useSearchHistory();
  return (
    <form onSubmit={(event) => { event.preventDefault(); history.add(query); }}>
      <SearchHistoryBox history={history} query={query} onPick={onPick}>
        <input type="search" aria-label="Search" value={query} onChange={(event) => setQuery(event.target.value)} />
      </SearchHistoryBox>
    </form>
  );
}

describe("SearchHistoryBox", () => {
  beforeEach(() => window.localStorage.setItem(SEARCH_HISTORY_KEY, JSON.stringify(["ripple", "dead"])));
  const list = () => screen.queryByRole("group", { name: "Recent searches" });
  const box = () => screen.getByRole("searchbox", { name: "Search" });

  it("shows past searches on focus, and picks one", () => {
    const onPick = vi.fn();
    render(<Harness onPick={onPick} />);
    expect(list()).toBeNull();
    fireEvent.focus(box());
    fireEvent.click(screen.getByRole("button", { name: "dead" }));
    expect(onPick).toHaveBeenCalledWith("dead");
    expect(list()).toBeNull();
  });

  it("remembers a search and closes once it's sent", () => {
    render(<Harness onPick={() => {}} />);
    fireEvent.focus(box());
    fireEvent.input(box(), { target: { value: "wharf rat" } });
    fireEvent.submit(box().closest("form")!);
    expect(list()).toBeNull();
    expect(readSearchHistory()).toEqual(["wharf rat", "ripple", "dead"]);
  });

  it("removes one, or all of them", () => {
    render(<Harness onPick={() => {}} />);
    fireEvent.focus(box());
    fireEvent.click(screen.getByRole("button", { name: "Remove “ripple” from recent searches" }));
    expect(readSearchHistory()).toEqual(["dead"]);
    fireEvent.click(screen.getByRole("button", { name: "Clear recent searches" }));
    expect(readSearchHistory()).toEqual([]);
    expect(list()).toBeNull();
  });

  it("moves through the list with the arrow keys, and Escape closes it", () => {
    render(<Harness onPick={() => {}} />);
    act(() => box().focus());
    fireEvent.keyDown(box(), { key: "ArrowDown" });
    expect(screen.getByRole("button", { name: "ripple" })).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(screen.getByRole("button", { name: "dead" })).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(box()).toHaveFocus();
    expect(list()).toBeNull();
  });
});
