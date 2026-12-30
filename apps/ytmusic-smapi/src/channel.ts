import type { YouTubeChannelVideos } from "@misonos/sonos-protocol";
import { runYtDlp } from "./ytdlp.js";

// Every video of a channel, listed with yt-dlp, for the bridge to download through
// Downtify (which reads playlists, but not channels).

// yt-dlp pages through 30 videos a request: 2,800 of them took 30 s.
const LIST_TIMEOUT_MS = 180_000;
// The paste is previewed (how many videos?) and then downloaded: one listing does both.
const KEEP_MS = 10 * 60_000;
const CHANNEL_URL = /^https:\/\/www\.youtube\.com\/(@[^/?#\s]+|(?:channel|c|user)\/[^/?#\s]+)(?:\/(videos|streams|shorts))?$/;
const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;

type Run = (args: string[], timeoutMs: number) => Promise<string>;

const listings = new Map<string, { at: number; listing: Promise<YouTubeChannelVideos> }>();

/**
 * A channel's videos, newest first, then its past live streams; or only the tab the link
 * names. Shorts come only when their tab is asked for.
 */
export function listChannel(url: string, run: Run = runYtDlp): Promise<YouTubeChannelVideos> {
  if (!CHANNEL_URL.test(url)) return Promise.reject(new Error("Bad channel link"));
  for (const [key, kept] of listings) if (Date.now() - kept.at > KEEP_MS) listings.delete(key);
  const kept = listings.get(url);
  if (kept) return kept.listing;
  const listing = readChannel(url, run);
  listings.set(url, { at: Date.now(), listing });
  listing.catch(() => listings.delete(url));
  return listing;
}

async function readChannel(url: string, run: Run): Promise<YouTubeChannelVideos> {
  const [, channel, tab] = CHANNEL_URL.exec(url) ?? [];
  const base = `https://www.youtube.com/${channel}`;
  const read = async (target: string) => parseListing(await run(listArgs(target), LIST_TIMEOUT_MS));
  // A channel without live streams has no such tab, and yt-dlp fails on it.
  const missing = (error: unknown) => {
    if (error instanceof Error && /does not have an? \S+ tab|playlist does not exist/.test(error.message)) return undefined;
    throw error;
  };
  const readTab = (name: string) => read(`${base}/${name}`).catch(missing);
  const tabs = (await Promise.all((tab ? [tab] : ["videos", "streams"]).map(readTab))).filter((found) => found !== undefined);
  // An artist's auto-made "Topic" channel has no tabs, only its list of uploads (UU…).
  const channelId = /^channel\/UC(.+)$/.exec(channel ?? "")?.[1];
  if (tabs.length === 0 && !tab && channelId) {
    const uploads = await read(`https://www.youtube.com/playlist?list=UU${channelId}`).catch(missing);
    if (uploads) tabs.push(uploads);
  }
  if (tabs.length === 0) throw new Error(tab ? `That channel has no ${tab}` : "That channel has no videos (for its Shorts, paste the link of its Shorts tab)");
  const seen = new Set<string>();
  return {
    name: tabs.find((found) => found.name)?.name,
    videos: tabs.flatMap((found) => found.videos).filter((video) => !seen.has(video.id) && seen.add(video.id))
  };
}

export function listArgs(url: string): string[] {
  return [
    "--ignore-config",
    "--no-warnings",
    "--flat-playlist",
    "--socket-timeout", "10",
    "--print", "%(.{id,title,duration,live_status,availability,playlist_channel})j",
    "--", url
  ];
}

/** Reads the line `--print` writes per video, leaving out what can't be downloaded. */
export function parseListing(stdout: string): YouTubeChannelVideos {
  let name: string | undefined;
  const videos: YouTubeChannelVideos["videos"] = [];
  for (const line of stdout.split(/\r?\n/)) {
    if (!line.startsWith("{")) continue;
    const entry = JSON.parse(line) as Record<string, unknown>;
    if (typeof entry.playlist_channel === "string") name ??= entry.playlist_channel;
    if (typeof entry.id !== "string" || !VIDEO_ID.test(entry.id)) continue;
    // Not over yet, or not even started.
    if (entry.live_status === "is_live" || entry.live_status === "is_upcoming") continue;
    // Members-only videos.
    if (entry.availability === "subscriber_only" || entry.availability === "premium_only") continue;
    videos.push({
      id: entry.id,
      title: typeof entry.title === "string" ? entry.title : "",
      ...(typeof entry.duration === "number" ? { durationSeconds: entry.duration } : {})
    });
  }
  return { name, videos };
}
