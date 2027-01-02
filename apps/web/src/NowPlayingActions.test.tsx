import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NowPlaying, SonosSpotifyAccount } from "@misonos/sonos-protocol";
import { NowPlayingActions } from "./NowPlayingActions.js";
import { isSpotifySongUri, loginChoices, spotifyLoginOfUri } from "./spotifyLogins.js";

const login = (sn: number, name?: string): SonosSpotifyAccount => ({ sid: 9, sn, token: `SA_RINCON2311_X_#Svc2311-${sn}-Token`, seenOn: [], uses: 1, name });
const SONG_ON_PEPE = "x-sonos-spotify:spotify%3atrack%3aabc?sid=9&flags=8232&sn=3";

describe("Spotify logins", () => {
  it("reads the login a Spotify song or Spotify radio plays on", () => {
    expect(spotifyLoginOfUri(SONG_ON_PEPE)).toEqual({ sid: 9, sn: 3 });
    expect(spotifyLoginOfUri("x-sonosapi-radio:spotify%3aartistRadio%3aART?sid=9&flags=8300&sn=5")).toEqual({ sid: 9, sn: 5 });
    expect(spotifyLoginOfUri("x-sonosapi-stream:s1?sid=254&sn=0")).toBeUndefined();
    expect(spotifyLoginOfUri(undefined)).toBeUndefined();
    expect(isSpotifySongUri(SONG_ON_PEPE)).toBe(true);
    expect(isSpotifySongUri("x-sonosapi-radio:spotify%3aartistRadio%3aART?sid=9&sn=5")).toBe(false);
  });

  it("offers the named logins once any has a name, and always the one playing", () => {
    const accounts = [login(3, "Pepe"), login(5, "Mia"), login(6)];
    expect(loginChoices(accounts, { sid: 9, sn: 3 }).map((a) => a.sn)).toEqual([3, 5]);
    expect(loginChoices(accounts, { sid: 9, sn: 6 }).map((a) => a.sn)).toEqual([3, 5, 6]);
    expect(loginChoices([login(3), login(5)], { sid: 9, sn: 3 }).map((a) => a.sn)).toEqual([3, 5]);
  });
});

describe("the controls under the song", () => {
  let posts: { url: string; body: unknown }[];

  beforeEach(() => {
    posts = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
      if (init?.method === "POST") posts.push({ url, body: JSON.parse(String(init.body)) });
      if (url.endsWith("/api/spotify/accounts")) return json({ accounts: [login(3, "Pepe"), login(5, "Mia"), login(6)] });
      const playing = { groupId: "g1", state: "PLAYING", title: "Song", updatedAt: new Date().toISOString() };
      if (url.endsWith("/spotify-account")) return json({ moved: 4, nowPlaying: { ...playing, uri: SONG_ON_PEPE.replace("sn=3", "sn=5") } });
      if (url.endsWith("/spotify-radio")) return json({ artist: { id: "ART", name: "Sofi Tukker" }, nowPlaying: playing });
      if (url.endsWith("/song-radio")) return json({ seed: { title: "Song", artist: "Sofi Tukker" }, songs: 25, from: ["spotify"], upNext: true, nowPlaying: playing });
      return json({});
    }));
  });

  afterEach(() => vi.unstubAllGlobals());

  const nowPlaying: NowPlaying = { groupId: "g1", state: "PLAYING", title: "Song", uri: SONG_ON_PEPE, updatedAt: "" };

  it("says where the song comes from", async () => {
    const view = render(<NowPlayingActions groupId="g1" nowPlaying={{ ...nowPlaying, uri: "http://10.0.0.2:4317/api/stream/navidrome/t1/Song.mp3", source: "navidrome" }} onPlayed={() => {}} />);
    expect(screen.getByText("Navidrome")).toBeTruthy();
    // Played straight into the speakers, so there's no login or radio to offer.
    view.rerender(<NowPlayingActions groupId="g1" nowPlaying={{ ...nowPlaying, uri: "x-sonos-htastream:RINCON_A:spdif", source: "tv" }} onPlayed={() => {}} />);
    expect(screen.getByText("TV")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
    // Spotify is named once, next to its login.
    view.rerender(<NowPlayingActions groupId="g1" nowPlaying={{ ...nowPlaying, source: "spotify" }} onPlayed={() => {}} />);
    await screen.findByRole("combobox", { name: "Spotify login" });
    expect(screen.getAllByText("Spotify")).toHaveLength(1);
    view.rerender(<NowPlayingActions groupId="g1" nowPlaying={{ ...nowPlaying, uri: "aac://station" }} onPlayed={() => {}} />);
    expect(view.container.firstChild).toBeNull();
  });

  it("switches the music to Mia's login", async () => {
    const onPlayed = vi.fn();
    render(<NowPlayingActions groupId="g1" nowPlaying={nowPlaying} onPlayed={onPlayed} />);
    const select = await screen.findByRole("combobox", { name: "Spotify login" });
    expect([...(select as HTMLSelectElement).options].map((option) => option.textContent)).toEqual(["Pepe", "Mia"]);
    expect((select as HTMLSelectElement).value).toBe("9:3");
    fireEvent.change(select, { target: { value: "9:5" } });
    await waitFor(() => expect(onPlayed).toHaveBeenCalled());
    expect(posts).toEqual([{ url: expect.stringContaining("/api/groups/g1/spotify-account"), body: { sid: 9, sn: 5 } }]);
    expect(await screen.findByText("Spotify plays on Mia now.")).toBeTruthy();
  });

  it("says so when Sonos kept the song on the old login", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
      if (url.endsWith("/api/spotify/accounts")) return json({ accounts: [login(3, "Pepe"), login(5, "Mia")] });
      if (url.endsWith("/spotify-account")) return json({ moved: 4, nowPlaying: { groupId: "g1", state: "PLAYING", title: "Song", uri: SONG_ON_PEPE, updatedAt: "" } });
      return json({});
    }));
    render(<NowPlayingActions groupId="g1" nowPlaying={nowPlaying} onPlayed={() => {}} />);
    fireEvent.change(await screen.findByRole("combobox", { name: "Spotify login" }), { target: { value: "9:5" } });
    expect(await screen.findByText("Sonos still plays this song on Pepe. New Spotify songs go to Mia.")).toBeTruthy();
    expect(screen.queryByText("Spotify plays on Mia now.")).toBeNull();
  });

  it("lets go of the focus after a switch, and its arrow keys don't switch logins", async () => {
    render(<NowPlayingActions groupId="g1" nowPlaying={nowPlaying} onPlayed={() => {}} />);
    const select = await screen.findByRole("combobox", { name: "Spotify login" });
    select.focus();
    // On Windows an arrow on the closed dropdown would pick the next login: it mustn't.
    expect(fireEvent.keyDown(select, { key: "ArrowDown" })).toBe(false);
    expect(fireEvent.keyDown(select, { key: "ArrowDown", altKey: true })).toBe(true);
    fireEvent.change(select, { target: { value: "9:5" } });
    expect(document.activeElement).not.toBe(select);
    await screen.findByText("Spotify plays on Mia now.");
  });

  it("starts the artist's Spotify radio from the song", async () => {
    const onPlayed = vi.fn();
    render(<NowPlayingActions groupId="g1" nowPlaying={nowPlaying} onPlayed={onPlayed} />);
    fireEvent.click(screen.getByRole("button", { name: "Artist radio" }));
    expect(await screen.findByText("Playing Sofi Tukker Radio.")).toBeTruthy();
    expect(posts[0].url).toContain("/api/groups/g1/spotify-radio");
    expect(onPlayed).toHaveBeenCalled();
  });

  it("has no radio button while Spotify radio already plays", async () => {
    render(<NowPlayingActions groupId="g1" nowPlaying={{ ...nowPlaying, uri: "x-sonosapi-radio:spotify%3aartistRadio%3aART?sid=9&flags=8300&sn=3" }} onPlayed={() => {}} />);
    await screen.findByRole("combobox", { name: "Spotify login" });
    expect(screen.queryByRole("button", { name: "Artist radio" })).toBeNull();
  });

  it("starts a radio of songs like the one playing, which carries on", async () => {
    const onPlayed = vi.fn();
    render(<NowPlayingActions groupId="g1" nowPlaying={{ ...nowPlaying, artist: "Sofi Tukker" }} onPlayed={onPlayed} />);
    fireEvent.click(screen.getByRole("button", { name: "Song radio" }));
    expect(await screen.findByText("Radio from “Song” comes after this song: 25 songs from Spotify.")).toBeTruthy();
    expect(posts).toEqual([{ url: expect.stringContaining("/api/groups/g1/song-radio"), body: {} }]);
    expect(onPlayed).toHaveBeenCalled();
  });

  it("offers a song radio for any song, but not for a station or a song without an artist", () => {
    const { rerender, container } = render(<NowPlayingActions groupId="g1" nowPlaying={{ ...nowPlaying, artist: "Pixies", uri: "http://10.0.0.2:4317/api/stream/navidrome/abc/x.mp3" }} onPlayed={() => {}} />);
    expect(screen.getByRole("button", { name: "Song radio" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Artist radio" })).toBeNull();
    rerender(<NowPlayingActions groupId="g1" nowPlaying={{ ...nowPlaying, artist: "SRF 3", uri: "x-sonosapi-stream:s24861?sid=254&sn=0", isLive: true }} onPlayed={() => {}} />);
    expect(container.innerHTML).toBe("");
    rerender(<NowPlayingActions groupId="g1" nowPlaying={{ ...nowPlaying, uri: "http://10.0.0.2:4317/api/stream/navidrome/abc/x.mp3" }} onPlayed={() => {}} />);
    expect(container.innerHTML).toBe("");
  });
});
