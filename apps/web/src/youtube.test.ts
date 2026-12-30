import type { YouTubeImportJob, YouTubeImportTrack } from "@misonos/sonos-protocol";
import { describe, expect, it } from "vitest";
import { describeChannel, describeImport, describeLink, isYouTubeLink, youtubeLinkKind } from "./youtube.js";

function job(status: YouTubeImportJob["status"], tracks: YouTubeImportTrack[], extra: Partial<YouTubeImportJob> = {}): YouTubeImportJob {
  return { id: "j", url: "https://youtu.be/x", groupId: "g1", status, tracks, startedAt: "2026-11-03T10:00:00Z", ...extra };
}

describe("isYouTubeLink", () => {
  it("takes YouTube links and leaves searches alone", () => {
    expect(isYouTubeLink("https://www.youtube.com/watch?v=dQw4w9WgXcQ")).toBe(true);
    expect(isYouTubeLink("https://music.youtube.com/playlist?list=PL1")).toBe(true);
    expect(isYouTubeLink("youtu.be/dQw4w9WgXcQ")).toBe(false);
    expect(isYouTubeLink("youtube")).toBe(false);
    expect(isYouTubeLink("https://example.com/youtube.com")).toBe(false);
  });
});

describe("describeLink", () => {
  const options = { play: true, playlist: "YouTube", mixSongs: 10 };

  it("says what a video, a playlist and a Mix bring", () => {
    expect(describeLink("https://youtu.be/aaaaaaaaaaa", options)).toBe("Enter gets it from YouTube and plays it.");
    expect(describeLink("https://www.youtube.com/watch?v=aaaaaaaaaaa&list=PLxyz", options)).toBe("Enter gets the playlist from YouTube and plays it.");
    expect(describeLink("https://www.youtube.com/watch?v=aaaaaaaaaaa&list=RDaaaaaaaaaaa&start_radio=1", options))
      .toBe("Enter gets the song and the next 10 from its Mix, and plays them.");
    expect(describeLink("https://youtu.be/aaaaaaaaaaa", { ...options, play: false })).toBe("Enter gets it from YouTube into the YouTube playlist.");
  });
});

describe("a channel", () => {
  it("is told apart from a video, and described with its size", () => {
    expect(youtubeLinkKind("https://youtube.com/@jazzhouse?si=x")).toBe("channel");
    expect(youtubeLinkKind("https://www.youtube.com/channel/UCabc/videos")).toBe("channel");
    expect(youtubeLinkKind("https://www.youtube.com/shorts/8h4xp8OREjs")).toBe("video");
    expect(describeChannel("https://youtube.com/@jazzhouse", "YouTube", "Jazz House", 202))
      .toBe("Enter downloads all 202 videos from “Jazz House” into the YouTube playlist, without playing them. Ones you already have are skipped, and Shorts are left out.");
    expect(describeChannel("https://youtube.com/@jazzhouse/shorts", "YouTube"))
      .toBe("Enter downloads every Short from the channel into the YouTube playlist, without playing them. Ones you already have are skipped.");
  });

  it("tells how its download goes, and how it ended", () => {
    const channel = { name: "Jazz House", total: 202, saved: 10, already: 2, failed: 1, lastError: "Video unavailable" };
    const now: YouTubeImportTrack[] = [{ title: "Tired", status: "downloading" }];
    expect(describeImport(job("running", now, { channel }), "YouTube")).toBe("Jazz House: getting “Tired” (14 of 202)… 1 failed.");
    expect(describeImport(job("running", now, { channel, stopping: true }), "YouTube")).toBe("Jazz House: stopping after this video (14 of 202)…");
    expect(describeImport(job("stopped", now, { channel }), "YouTube"))
      .toBe("Stopped at 13 of 202. Paste the channel again to go on. 10 new videos from Jazz House in the YouTube playlist. 2 were there already. 1 failed, the last with: Video unavailable.");
  });
});

describe("describeImport", () => {
  it("tells where a playlist's download is", () => {
    const tracks: YouTubeImportTrack[] = [
      { title: "One", status: "playing" },
      { title: "Two", status: "downloading" },
      { title: "Three", status: "waiting" }
    ];
    expect(describeImport(job("running", tracks), "YouTube")).toBe("Downloading “Two” (2 of 3)…");
    expect(describeImport(job("running", [{ title: "One", status: "finding" }]), "YouTube")).toBe("Adding “One” to Navidrome…");
  });

  it("sums up a finished import, failures included", () => {
    expect(describeImport(job("done", [{ title: "One", status: "playing" }]), "YouTube")).toBe("Playing “One”.");
    expect(describeImport(job("done", [
      { title: "One", status: "playing" },
      { title: "Two", status: "failed", error: "Video unavailable" },
      { title: "Three", status: "queued" }
    ]), "YouTube")).toBe("Playing “One”, with 1 more queued. “Two” failed: Video unavailable");
    expect(describeImport(job("done", [{ title: "One", status: "saved" }, { title: "Two", status: "saved" }], { groupId: undefined }), "YouTube"))
      .toBe("Saved 2 songs to the YouTube playlist.");
    expect(describeImport(job("failed", [], { error: "Unsupported URL" }), "YouTube")).toBe("Couldn't get it from YouTube: Unsupported URL");
    expect(describeImport(job("done", [{ title: "One", status: "playing" }], { note: "Only the song: its Mix couldn't be read (x)." }), "YouTube"))
      .toBe("Playing “One”. Only the song: its Mix couldn't be read (x).");
  });
});
