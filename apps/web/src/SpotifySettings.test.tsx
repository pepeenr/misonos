import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SonosSpotifyAccount } from "@misonos/sonos-protocol";
import { SpotifySettings } from "./SpotifySettings.js";

const login = (sn: number, name?: string): SonosSpotifyAccount => ({ sid: 9, sn, token: `SA_RINCON2311_X_#Svc2311-${sn}-Token`, seenOn: [`Favorite ${sn}`], uses: 1, name });
const MIA = { id: "mia", displayName: "Mia" };
const PK = { id: "pk", displayName: "PK" };

describe("Spotify Settings: old Sonos logins", () => {
  let removed: string[];
  let profiles: Record<string, { id: string; displayName: string }>;
  let posts: { url: string; body: unknown }[];

  beforeEach(() => {
    removed = [];
    profiles = { "9:3": MIA, "9:6": MIA, "9:7": PK };
    posts = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
      if (init?.method === "POST") {
        posts.push({ url, body: JSON.parse(String(init.body)) });
        if (url.endsWith("/api/preferences/spotifyRemovedAccounts")) removed = (JSON.parse(String(init.body)) as { value: string[] }).value;
        const logout = /auth\/logout\?profile=([^&]+)/.exec(url);
        if (logout) delete profiles[decodeURIComponent(logout[1])];
        return json({});
      }
      if (url.endsWith("/api/sources/spotify/auth/status")) return json({ configured: true, signedIn: true, user: MIA, profiles });
      if (url.endsWith("/api/sources/spotify/config")) return json({ source: "saved", clientId: "0123456789abcdef0123456789abcdef", envConfigured: false });
      if (url.includes("/api/spotify/accounts")) {
        const all = [login(7, "PK"), login(3, "Mia"), login(5), login(6)];
        return json({ accounts: all.filter((account) => !removed.includes(`9:${account.sn}`)), selected: { sid: 9, sn: 7, token: all[0].token, origin: "preference" }, removed });
      }
      return json({});
    }));
  });

  afterEach(() => vi.unstubAllGlobals());

  const row = (label: string) => screen.getByText(label).closest(".spotify-login-setting") as HTMLElement;

  it("removes an old login with its library sign-in, and brings it back", async () => {
    render(<SpotifySettings />);
    await screen.findByText("Spotify login #6");

    // Not the login songs play on, nor a named one: clear its name first.
    expect(within(row("PK (login #7)")).queryByRole("button", { name: "Remove" })).toBeNull();
    expect(within(row("Mia (login #3)")).queryByRole("button", { name: "Remove" })).toBeNull();
    fireEvent.click(within(row("Spotify login #6")).getByRole("button", { name: "Remove" }));

    await waitFor(() => expect(screen.queryByText("Spotify login #6")).toBeNull());
    expect(posts.map((post) => post.url)).toEqual([
      expect.stringContaining("/api/sources/spotify/auth/logout?profile=9%3A6"),
      expect.stringContaining("/api/preferences/spotifyRemovedAccounts")
    ]);
    expect(posts[1].body).toEqual({ value: ["9:6"] });
    expect(screen.getByText(/1 removed login is hidden/)).toHaveTextContent("(#6)");

    fireEvent.click(within(row("Spotify login #5")).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(screen.queryByText("Spotify login #5")).toBeNull());
    // #5 had no sign-in of its own, so nothing is signed out.
    expect(posts.slice(2).map((post) => post.body)).toEqual([{ value: ["9:6", "9:5"] }]);
    expect(screen.getByText(/2 removed logins are hidden/)).toHaveTextContent("(#6, #5)");

    fireEvent.click(screen.getByRole("button", { name: "Bring back" }));
    await screen.findByText("Spotify login #6");
    expect(posts.at(-1)?.body).toEqual({ value: [] });
    expect(screen.queryByRole("button", { name: "Bring back" })).toBeNull();
  });
});
