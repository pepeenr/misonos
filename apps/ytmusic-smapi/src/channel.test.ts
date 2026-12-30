import { describe, expect, it, vi } from "vitest";
import { listChannel, parseListing } from "./channel.js";

const line = (id: string, extra: Record<string, unknown> = {}) => `${JSON.stringify({ id, title: `T ${id}`, duration: 200, playlist_channel: "Jazz House", ...extra })}\n`;
const target = (args: string[]) => args[args.length - 1];

describe("parseListing", () => {
  it("leaves out what can't be downloaded yet, or at all", () => {
    const listing = parseListing([
      line("aaaaaaaaaaa"),
      "a stray line\n",
      line("bbbbbbbbbbb", { live_status: "is_upcoming" }),
      line("ccccccccccc", { availability: "subscriber_only" }),
      line("ddddddddddd", { live_status: "was_live", duration: null })
    ].join(""));
    expect(listing).toEqual({ name: "Jazz House", videos: [{ id: "aaaaaaaaaaa", title: "T aaaaaaaaaaa", durationSeconds: 200 }, { id: "ddddddddddd", title: "T ddddddddddd" }] });
  });
});

describe("listChannel", () => {
  it("reads videos and past streams once for preview and download, without a missing tab", async () => {
    const run = vi.fn(async (args: string[]) => {
      if (target(args).endsWith("/streams")) throw new Error("yt-dlp: [youtube:tab] @one: This channel does not have a streams tab");
      return line("aaaaaaaaaaa") + line("aaaaaaaaaaa");
    });
    const listing = await listChannel("https://www.youtube.com/@one", run);
    expect(await listChannel("https://www.youtube.com/@one", run)).toBe(listing);
    expect(listing.videos.map((video) => video.id)).toEqual(["aaaaaaaaaaa"]);
    expect(run.mock.calls.map(([args]) => target(args))).toEqual(["https://www.youtube.com/@one/videos", "https://www.youtube.com/@one/streams"]);
  });

  it("takes a Topic channel's uploads, which have no tab", async () => {
    const run = vi.fn(async (args: string[]) => {
      if (target(args).includes("playlist")) return line("aaaaaaaaaaa");
      throw new Error("yt-dlp: This channel does not have a videos tab");
    });
    expect((await listChannel("https://www.youtube.com/channel/UCabc", run)).videos).toHaveLength(1);
    expect(target(run.mock.calls[2][0])).toBe("https://www.youtube.com/playlist?list=UUabc");
  });

  it("fails on a real error, forgets it, and takes only channel links", async () => {
    const run = vi.fn(async () => { throw new Error("yt-dlp: HTTP Error 404: Not Found"); });
    await expect(listChannel("https://www.youtube.com/@gone/videos", run)).rejects.toThrow("404");
    await expect(listChannel("https://www.youtube.com/@gone/videos", run)).rejects.toThrow("404");
    expect(run).toHaveBeenCalledTimes(2);
    await expect(listChannel("https://example.com/@one", run)).rejects.toThrow("Bad channel link");
    await expect(listChannel("--exec=x", run)).rejects.toThrow("Bad channel link");
  });
});
