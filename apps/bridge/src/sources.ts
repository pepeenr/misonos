import type { SourceBrowseItem, SourceBrowseResponse, SourceDescriptor, SourceSetting, SourceTrackInfo, YouTubeChannelVideos } from "@misonos/sonos-protocol";
import type { Store } from "./store/index.js";

interface SourceConfig {
  id: string;
  // Shown in Settings when the source isn't answering /info (its own name wins otherwise).
  name: string;
  baseUrl: string;
}

// Archive.org-backed sources whose own thumbnails are generic — prefer iTunes cover art,
// falling back to the source's native (archive __ia_thumb) image.
// live-music-archive has no real cover art, so substitute iTunes album covers by
// artist/album. grateful-dead-archive is NOT here: it now serves real GDAO show art
// (see grateful-dead-db), which a generic iTunes album cover would wrongly override.
const ITUNES_ART_SOURCES = new Set(["live-music-archive"]);

// Rewrite a browse item's raw art into a bridge `/api/art?…` URL (proxied + cached, lazy).
function bridgeArtUrl(sourceId: string, item: SourceBrowseItem): string | undefined {
  const native = item.albumArtUri;
  if (ITUNES_ART_SOURCES.has(sourceId) && item.artist) {
    const params = new URLSearchParams({ artist: item.artist });
    if (item.album) params.set("album", item.album);
    if (native) params.set("fallback", native);
    return `/api/art?${params.toString()}`;
  }
  if (native && /^https?:\/\//i.test(native)) return `/api/art?u=${encodeURIComponent(native)}`;
  return native;
}

// Art a speaker loads itself must be reachable from the LAN. Source services answer
// with URLs on the address the bridge reached them at — loopback by default — so
// those go through the bridge's own art proxy at `bridgeBase`, its LAN address.
export function speakerArtUrl(uri: string | undefined, bridgeBase: string): string | undefined {
  if (!uri) return undefined;
  let hostname: string;
  try {
    hostname = new URL(uri).hostname;
  } catch {
    return uri;
  }
  const loopback = hostname === "localhost" || hostname === "[::1]" || /^127\./.test(hostname);
  return loopback ? `${bridgeBase}/api/art?u=${encodeURIComponent(uri)}` : uri;
}

const DEFAULT_SOURCES: SourceConfig[] = [
  { id: "grateful-dead-archive", name: "Grateful Dead Archive", baseUrl: process.env.MISONOS_GRATEFUL_URL ?? "http://127.0.0.1:4319" },
  { id: "phish-in", name: "Phish.in", baseUrl: process.env.MISONOS_PHISH_URL ?? "http://127.0.0.1:4320" },
  { id: "youtube-music", name: "YouTube Music", baseUrl: process.env.MISONOS_YTM_URL ?? "http://127.0.0.1:4321" },
  { id: "live-music-archive", name: "Live Music Archive", baseUrl: process.env.MISONOS_LMA_URL ?? "http://127.0.0.1:4322" },
  { id: "podcasts", name: "Podcasts", baseUrl: process.env.MISONOS_PODCAST_URL ?? "http://127.0.0.1:4323" },
  { id: "tunein", name: "TuneIn", baseUrl: process.env.MISONOS_TUNEIN_URL ?? "http://127.0.0.1:4324" },
  { id: "navidrome", name: "Navidrome", baseUrl: process.env.MISONOS_NAVIDROME_URL ?? "http://127.0.0.1:4325" },
  { id: "spotify", name: "Spotify", baseUrl: process.env.MISONOS_SPOTIFY_URL ?? "http://127.0.0.1:4326" }
];

// Sources switched off in Settings, persisted as a string[] preference. Disabling
// only hides a source from browsing: favorites, playlists and queued tracks from
// it keep playing, since those go through the stream proxy by source id.
const DISABLED_SOURCES_KEY = "disabledSources";

type PreferenceStore = Pick<Store, "getPreference" | "setPreference">;

export async function readDisabledSources(store: PreferenceStore): Promise<Set<string>> {
  const value = (await store.getPreference(DISABLED_SOURCES_KEY))?.value;
  return new Set(Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : []);
}

export async function setSourceEnabled(store: PreferenceStore, sourceId: string, enabled: boolean): Promise<Set<string>> {
  const disabled = await readDisabledSources(store);
  if (enabled) disabled.delete(sourceId);
  else disabled.add(sourceId);
  await store.setPreference(DISABLED_SOURCES_KEY, [...disabled].sort());
  return disabled;
}

export function isKnownSource(sourceId: string): boolean {
  return DEFAULT_SOURCES.some((entry) => entry.id === sourceId);
}

// A source answered with an error status. `detail` is its JSON `error` message, for
// places that show it to a person rather than log it.
export class SourceRequestError extends Error {
  constructor(message: string, readonly status: number, readonly detail?: string) {
    super(message);
    this.name = "SourceRequestError";
  }
}

const FETCH_TIMEOUT_MS = 8000;
// Browse can fan out into many sequential upstream calls (e.g. YouTube Music's
// Supermix pages a radio across ~9 requests), so give it more headroom.
const BROWSE_TIMEOUT_MS = 30000;
// Resolving a YouTube Music stream runs yt-dlp (2-5 s) and can then sit out YouTube's
// pre-roll ad before the URL plays, so a track gets the same headroom.
const TRACK_TIMEOUT_MS = 30000;
// Listing a channel pages through all its videos, 30 to a request: thousands take 30 s or more.
const CHANNEL_TIMEOUT_MS = 200_000;
const infoCache = new Map<string, SourceDescriptor>();

export function listSourceConfigs(): SourceConfig[] {
  return [...DEFAULT_SOURCES];
}

export async function listSources(disabled: ReadonlySet<string> = new Set()): Promise<SourceDescriptor[]> {
  const results = await Promise.all(
    DEFAULT_SOURCES.filter((config) => !disabled.has(config.id)).map(async (config) => {
      try {
        const info = await fetchInfo(config);
        return info;
      } catch {
        return null;
      }
    })
  );
  return results.filter((value): value is SourceDescriptor => value !== null);
}

export async function listSourceSettings(disabled: ReadonlySet<string>): Promise<SourceSetting[]> {
  return Promise.all(
    DEFAULT_SOURCES.map(async (config) => {
      const enabled = !disabled.has(config.id);
      try {
        const info = await fetchInfo(config);
        return { id: config.id, name: info.name, description: info.description, enabled, available: true };
      } catch {
        return { id: config.id, name: config.name, enabled, available: false };
      }
    })
  );
}

// `profile` names an account of the source's own to browse as: for Spotify, the Sonos
// login ("9:5") whose library to show. Other sources ignore it.
export async function browseSource(sourceId: string, id?: string, profile?: string): Promise<SourceBrowseResponse> {
  const config = requireConfig(sourceId);
  const info = await fetchInfo(config);
  const queryId = id ?? info.rootId;
  const target = new URL("/browse", config.baseUrl);
  target.searchParams.set("id", queryId);
  if (profile) target.searchParams.set("profile", profile);
  const result = await fetchJson<SourceBrowseResponse>(target, undefined, BROWSE_TIMEOUT_MS);
  return {
    ...result,
    items: result.items.map((item) => ({ ...item, albumArtUri: bridgeArtUrl(sourceId, item) }))
  };
}

/** Adds tracks to a playlist of the source's own (Navidrome: MiSonos's YouTube playlist). */
export async function appendToSourcePlaylist(sourceId: string, name: string, trackIds: string[]): Promise<{ id: string; added: number }> {
  const config = requireConfig(sourceId);
  return fetchJson<{ id: string; added: number }>(new URL("/playlist/append", config.baseUrl), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, ids: trackIds })
  });
}

/**
 * A track's metadata and stream URL. With `stream: false` a source may skip finding the
 * stream (YouTube Music runs yt-dlp for it) and answer with an empty `url`; sources that
 * find it cheaply ignore the flag. Use it only where the URL isn't needed.
 */
export async function fetchTrack(sourceId: string, id: string, options: { stream?: boolean } = {}): Promise<SourceTrackInfo> {
  const config = requireConfig(sourceId);
  const target = new URL("/track", config.baseUrl);
  target.searchParams.set("id", id);
  if (options.stream === false) {
    target.searchParams.set("stream", "0");
    return fetchJson<SourceTrackInfo>(target);
  }
  return fetchJson<SourceTrackInfo>(target, undefined, TRACK_TIMEOUT_MS);
}

/** The main artist of a Spotify track, from the Spotify source (needs its sign-in). */
export async function fetchSpotifyTrackArtist(trackUri: string): Promise<{ id: string; name: string }> {
  const config = requireConfig("spotify");
  const target = new URL("/track-artist", config.baseUrl);
  target.searchParams.set("id", trackUri);
  return fetchJson<{ id: string; name: string }>(target);
}

export async function searchSource(sourceId: string, query: string, type?: string, profile?: string): Promise<SourceBrowseResponse> {
  const config = requireConfig(sourceId);
  const target = new URL("/search", config.baseUrl);
  target.searchParams.set("q", query);
  if (type) target.searchParams.set("type", type);
  if (profile) target.searchParams.set("profile", profile);
  return fetchJson<SourceBrowseResponse>(target);
}

export async function sourceAuthStatus(sourceId: string): Promise<unknown> {
  const config = requireConfig(sourceId);
  return fetchJson<unknown>(new URL("/auth/status", config.baseUrl));
}

export async function sourceAuthSetCookies(sourceId: string, raw: string): Promise<unknown> {
  const config = requireConfig(sourceId);
  // The source reads the body as a raw cURL/header paste, not JSON.
  return fetchJson<unknown>(new URL("/auth/cookies", config.baseUrl), {
    method: "POST",
    headers: { "Content-Type": "text/plain" },
    body: raw
  });
}

export async function sourceAuthClearCookies(sourceId: string): Promise<unknown> {
  const config = requireConfig(sourceId);
  return fetchJson<unknown>(new URL("/auth/cookies/clear", config.baseUrl), { method: "POST" });
}

// OAuth sign-in for sources that link an account (Spotify): the source returns the
// provider URL to send the browser to, then completes the login from the callback query.
export async function sourceAuthLogin(sourceId: string, redirectUri: string, profile?: string): Promise<{ url: string }> {
  const config = requireConfig(sourceId);
  const target = new URL("/auth/login", config.baseUrl);
  target.searchParams.set("redirect_uri", redirectUri);
  if (profile) target.searchParams.set("profile", profile);
  return fetchJson<{ url: string }>(target);
}

export async function sourceAuthCallback(sourceId: string, query: URLSearchParams): Promise<unknown> {
  const config = requireConfig(sourceId);
  const target = new URL("/auth/callback", config.baseUrl);
  target.search = query.toString();
  // The code exchange plus a profile lookup: two round trips to the provider.
  return fetchJson<unknown>(target, undefined, BROWSE_TIMEOUT_MS);
}

export async function sourceAuthLogout(sourceId: string, profile?: string): Promise<unknown> {
  const config = requireConfig(sourceId);
  const target = new URL("/auth/logout", config.baseUrl);
  if (profile) target.searchParams.set("profile", profile);
  return fetchJson<unknown>(target, { method: "POST" });
}

export async function sourceSubscriptions(sourceId: string): Promise<unknown> {
  const config = requireConfig(sourceId);
  return fetchJson<unknown>(new URL("/subscriptions", config.baseUrl));
}

export async function sourcePin(sourceId: string, id: string, pinned: boolean): Promise<unknown> {
  const config = requireConfig(sourceId);
  return fetchJson<unknown>(new URL(pinned ? "/pin" : "/unpin", config.baseUrl), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id })
  });
}

// Source settings (Navidrome's login form). Replies pass through with their status
// so the form can show the source's own message, e.g. "Wrong username or password".
export interface SourceReply {
  status: number;
  body: unknown;
}

export async function sourceConfig(sourceId: string): Promise<SourceReply> {
  return relayJson(new URL("/config", requireConfig(sourceId).baseUrl));
}

export async function sourceSaveConfig(sourceId: string, body: unknown): Promise<SourceReply> {
  const reply = await relayJson(new URL("/config", requireConfig(sourceId).baseUrl), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  // A new login can turn /info from 503 into a descriptor (or back): ask again.
  infoCache.delete(sourceId);
  return reply;
}

export async function sourceClearConfig(sourceId: string): Promise<SourceReply> {
  const reply = await relayJson(new URL("/config/clear", requireConfig(sourceId).baseUrl), { method: "POST" });
  infoCache.delete(sourceId);
  return reply;
}

// Saving a login waits for the source to test it against its server.
const CONFIG_TIMEOUT_MS = 15000;

async function relayJson(target: URL, init?: RequestInit): Promise<SourceReply> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CONFIG_TIMEOUT_MS);
  try {
    const response = await fetch(target, { ...init, signal: controller.signal });
    const text = await response.text();
    try {
      return { status: response.status, body: JSON.parse(text) };
    } catch {
      return { status: response.ok ? 502 : response.status, body: { error: text.slice(0, 200) || `HTTP ${response.status}` } };
    }
  } finally {
    clearTimeout(timer);
  }
}

/** Every video of a YouTube channel, newest first (the YouTube Music source runs yt-dlp). */
export async function fetchYouTubeChannel(channelUrl: string): Promise<YouTubeChannelVideos> {
  const target = new URL("/channel", requireConfig("youtube-music").baseUrl);
  target.searchParams.set("url", channelUrl);
  return fetchJson<YouTubeChannelVideos>(target, undefined, CHANNEL_TIMEOUT_MS);
}

async function fetchInfo(config: SourceConfig): Promise<SourceDescriptor> {
  const cached = infoCache.get(config.id);
  if (cached) return cached;
  const target = new URL("/info", config.baseUrl);
  const info = await fetchJson<SourceDescriptor>(target);
  const merged: SourceDescriptor = { ...info, baseUrl: config.baseUrl };
  infoCache.set(config.id, merged);
  return merged;
}

function requireConfig(sourceId: string): SourceConfig {
  const config = DEFAULT_SOURCES.find((entry) => entry.id === sourceId);
  if (!config) throw new Error(`Unknown source: ${sourceId}`);
  return config;
}

async function fetchJson<T>(target: URL, init?: RequestInit, timeoutMs: number = FETCH_TIMEOUT_MS): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(target, { ...init, signal: controller.signal });
    if (!response.ok) {
      const text = await response.text();
      throw new SourceRequestError(`Source ${target.host} returned ${response.status}: ${text.slice(0, 200)}`, response.status, errorField(text));
    }
    return (await response.json()) as T;
  } finally {
    clearTimeout(timer);
  }
}

function errorField(text: string): string | undefined {
  try {
    const body = JSON.parse(text) as { error?: unknown };
    return typeof body.error === "string" ? body.error : undefined;
  } catch {
    return undefined;
  }
}
