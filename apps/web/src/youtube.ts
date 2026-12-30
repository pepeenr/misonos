import type { YouTubeChannelProgress, YouTubeImportJob } from "@misonos/sonos-protocol";

// A YouTube link pasted into the search box is got from YouTube instead of searched
// for: Downtify downloads it into Navidrome and the bridge plays it (youtubeImport.ts).

const YOUTUBE_HOSTS = /(^|\.)(youtube\.com|youtu\.be)$/i;

export function isYouTubeLink(text: string): boolean {
  if (!/^https?:\/\//i.test(text.trim())) return false;
  try {
    return YOUTUBE_HOSTS.test(new URL(text.trim()).hostname);
  } catch {
    return false;
  }
}

/**
 * What a link brings, as the bridge reads it (youtubeImport.ts youtubeLink): a video
 * opened from a playlist means the playlist, and a Mix (list=RD…) the song and what
 * YouTube Music's radio plays after it. A channel is all its videos.
 */
export function youtubeLinkKind(text: string): "video" | "playlist" | "mix" | "channel" {
  const url = new URL(text.trim());
  const list = url.searchParams.get("list");
  if (!list) {
    const channel = !/youtu\.be$/i.test(url.hostname) && /^\/(@[^/]+|(channel|c|user)\/[^/]+)/.test(url.pathname);
    return channel ? "channel" : "video";
  }
  return list.startsWith("RD") && !list.startsWith("RDCLAK5uy_") ? "mix" : "playlist";
}

/**
 * The video a link points at, as the bridge reads it (youtubeImport.ts videoIdOf):
 * watch?v=, youtu.be/, /shorts/, /live/, or the song a Mix was started from. A plain
 * playlist has none, so it can be downloaded but not played.
 */
export function linkVideoId(text: string): string | undefined {
  let url: URL;
  try {
    url = new URL(text.trim());
  } catch {
    return undefined;
  }
  const list = url.searchParams.get("list") ?? "";
  const candidates = [
    url.searchParams.get("v"),
    /youtu\.be$/i.test(url.hostname) ? url.pathname.slice(1) : undefined,
    /^\/(shorts|live|embed)\/([^/]+)/.exec(url.pathname)?.[2],
    list.startsWith("RD") && !list.startsWith("RDCLAK5uy_") ? list.slice(2) : undefined
  ];
  return candidates.find((candidate): candidate is string => Boolean(candidate && /^[A-Za-z0-9_-]{11}$/.test(candidate)));
}

// Characters that print as nothing (Hangul fillers, the blank Braille cell, zero-width
// spaces): uploads use them for "blank" names, which then show as a wide gap.
const INVISIBLE = /[\u115F\u1160\u3164\uFFA0\u2800\u200B-\u200D\u2060\uFEFF]/gu;

/** A YouTube name as it can be shown: without the characters that print as nothing. */
export function visibleName(name: string | undefined): string | undefined {
  const shown = name?.replace(INVISIBLE, "").replace(/\s+/g, " ").trim();
  return shown || undefined;
}

/** What Enter will do with a pasted channel, with its name and size once they're known. */
export function describeChannel(text: string, playlist: string, name?: string, count?: number): string {
  const tab = /\/(videos|streams|shorts)\/?$/.exec(new URL(text.trim()).pathname)?.[1];
  const what = tab === "shorts" ? "Short" : tab === "streams" ? "live stream" : "video";
  const from = name ? `“${name}”` : "the channel";
  const which = count === undefined ? `every ${what} from ${from}` : count === 1 ? `the 1 ${what} from ${from}` : `all ${count} ${what}s from ${from}`;
  return `Enter downloads ${which} into the ${playlist} playlist, without playing them. Ones you already have are skipped${tab ? "" : ", and Shorts are left out"}.`;
}

function describeChannelImport(job: YouTubeImportJob, channel: YouTubeChannelProgress, playlist: string): string {
  const from = visibleName(channel.name) ?? "the channel";
  const reached = channel.saved + channel.already + channel.failed;
  const failures = channel.failed === 0 ? "" : ` ${channel.failed} failed${channel.lastError ? `, the last with: ${channel.lastError.replace(/\.$/, "")}` : ""}.`;
  if (job.status === "running") {
    const position = `${Math.min(reached + 1, channel.total)} of ${channel.total}`;
    if (job.stopping) return `${from}: stopping after this video (${position})…`;
    const current = visibleName(job.tracks[0]?.title);
    return `${from}: getting ${current ? `“${current}”` : "a video"} (${position})…${channel.failed ? ` ${channel.failed} failed.` : ""}`;
  }
  const saved = `${channel.saved} new ${channel.saved === 1 ? "video" : "videos"} from ${from} in the ${playlist} playlist.`;
  const already = channel.already ? ` ${channel.already} ${channel.already === 1 ? "was" : "were"} there already.` : "";
  const stopped = job.status === "stopped" ? `Stopped at ${reached} of ${channel.total}. Paste the channel again to go on. ` : "";
  return `${stopped}${saved}${already}${failures}`;
}

/** What Enter will do with a pasted link. */
export function describeLink(text: string, options: { play: boolean; playlist: string; mixSongs: number }): string {
  const kind = youtubeLinkKind(text);
  const what = kind === "mix" ? `the song and the next ${options.mixSongs} from its Mix` : kind === "playlist" ? "the playlist" : "it";
  if (!options.play) return `Enter gets ${what} from YouTube into the ${options.playlist} playlist.`;
  return kind === "mix" ? `Enter gets ${what}, and plays them.` : `Enter gets ${what} from YouTube and plays it.`;
}

/** One line on how an import is going, for under the search box. */
export function describeImport(job: YouTubeImportJob, playlist: string): string {
  const total = job.tracks.length;
  if (job.status === "resolving") return "Looking up the YouTube link…";
  const note = job.note ? ` ${job.note}` : "";
  if (job.channel && job.status !== "failed") return describeChannelImport(job, job.channel, playlist) + (job.status === "running" ? "" : note);
  if (job.status === "failed") return `Couldn't get it from YouTube: ${job.error ?? "something went wrong"}`;
  if (job.status === "running") {
    const current = job.tracks.find((track) => track.status === "downloading" || track.status === "finding");
    if (!current) return "Getting the songs from YouTube…";
    const position = total > 1 ? ` (${job.tracks.indexOf(current) + 1} of ${total})` : "";
    return current.status === "downloading"
      ? `Downloading “${current.title}”${position}…`
      : `Adding “${current.title}” to Navidrome${position}…`;
  }
  const got = job.tracks.filter((track) => track.status !== "failed");
  const failed = job.tracks.filter((track) => track.status === "failed");
  const first = got[0];
  let line = "";
  if (!first) line = "Nothing came through.";
  else if (first.status === "saved") line = got.length === 1 ? `Saved “${first.title}” to the ${playlist} playlist.` : `Saved ${got.length} songs to the ${playlist} playlist.`;
  else if (first.status === "playing") line = got.length === 1 ? `Playing “${first.title}”.` : `Playing “${first.title}”, with ${got.length - 1} more queued.`;
  else line = got.length === 1 ? `Queued “${first.title}”.` : `Queued ${got.length} songs.`;
  if (failed.length === 1) line += ` “${failed[0].title}” failed: ${failed[0].error ?? "unknown error"}`;
  else if (failed.length > 1) line += ` ${failed.length} songs failed.`;
  return line + note;
}
