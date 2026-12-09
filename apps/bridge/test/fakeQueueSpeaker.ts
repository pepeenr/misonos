/**
 * A speaker's queue the way Sonos keeps it, shuffle included (checked on a real speaker,
 * 9 Dec 2026): with the shuffle on, Browse lists the queue in its shuffled order, and
 * Seek TRACK_NR and RemoveTrackRangeFromQueue count in that order too, while a song added
 * "at the end" goes to the end of the real order and somewhere in the middle of the
 * shuffled one. Turning the shuffle off or on keeps the song playing.
 */
export class FakeQueueSpeaker {
  /** The queue in its real order. */
  queue: string[];
  current: string | undefined;
  mode: string;
  state: string;
  relTime = "0:01:05";
  private shuffled: string[] | null = null;

  constructor(readonly uuid: string, songs: string[], options: { track?: number; mode?: string; state?: string } = {}) {
    this.queue = [...songs];
    this.mode = options.mode ?? "NORMAL";
    this.state = options.state ?? "PLAYING";
    if (this.mode.startsWith("SHUFFLE")) this.shuffle();
    this.current = this.listed()[(options.track ?? 1) - 1];
  }

  /** The queue as the speaker lists it: shuffled while the shuffle is on. */
  listed(): string[] {
    return this.shuffled ?? this.queue;
  }

  // Not random, but never the real order: the song playing first, then the rest backwards.
  private shuffle(): void {
    const rest = this.queue.filter((song) => song !== this.current).reverse();
    this.shuffled = this.current ? [this.current, ...rest] : rest;
  }

  private add(uris: string[]): Record<string, string> {
    const first = this.listed().length + 1;
    for (const uri of uris) {
      this.queue.push(uri);
      // In the shuffled order, an added song lands after the first one.
      if (this.shuffled) this.shuffled.splice(Math.min(1, this.shuffled.length), 0, uri);
    }
    return { FirstTrackNumberEnqueued: String(first), NumTracksAdded: String(uris.length), NewQueueLength: String(this.queue.length) };
  }

  private remove(songs: string[]): void {
    const gone = new Set(songs);
    this.queue = this.queue.filter((song) => !gone.has(song));
    if (this.shuffled) this.shuffled = this.shuffled.filter((song) => !gone.has(song));
    if (this.current && gone.has(this.current)) this.current = undefined;
  }

  handle(action: string, args: Record<string, unknown> = {}): Record<string, string> {
    switch (action) {
      case "GetMediaInfo": return { CurrentURI: `x-rincon-queue:${this.uuid}#0`, NrTracks: String(this.queue.length) };
      case "GetTransportInfo": return { CurrentTransportState: this.state };
      case "GetTransportSettings": return { PlayMode: this.mode };
      case "GetPositionInfo": {
        const track = this.current ? this.listed().indexOf(this.current) + 1 : 0;
        return { Track: String(track), TrackURI: this.current ?? "", RelTime: this.relTime };
      }
      case "Browse": {
        const start = Number(args.StartingIndex ?? 0);
        const page = this.listed().slice(start, start + Number(args.RequestedCount ?? 100));
        const items = page.map((uri, index) =>
          `<item id="Q:0/${start + index + 1}" parentID="Q:0" restricted="true"><res protocolInfo="sonos.com-spotify:*:audio/x-spotify:*">${uri.replaceAll("&", "&amp;")}</res>` +
          `<dc:title>${uri.replaceAll("&", "&amp;")}</dc:title><upnp:class>object.item.audioItem.musicTrack</upnp:class></item>`
        );
        return { Result: `<DIDL-Lite>${items.join("")}</DIDL-Lite>`, NumberReturned: String(page.length), TotalMatches: String(this.listed().length) };
      }
      case "SetPlayMode": {
        const mode = String(args.NewPlayMode);
        if (mode.startsWith("SHUFFLE") && !this.shuffled) this.shuffle();
        if (!mode.startsWith("SHUFFLE")) this.shuffled = null;
        this.mode = mode;
        return {};
      }
      case "Seek":
        if (args.Unit === "TRACK_NR") this.current = this.listed()[Number(args.Target) - 1];
        else this.relTime = String(args.Target);
        return {};
      case "AddMultipleURIsToQueue": return this.add(String(args.EnqueuedURIs).split(" "));
      case "AddURIToQueue": return this.add([String(args.EnqueuedURI)]);
      case "RemoveTrackRangeFromQueue": {
        const start = Number(args.StartingIndex) - 1;
        this.remove(this.listed().slice(start, start + Number(args.NumberOfTracks)));
        return {};
      }
      case "RemoveAllTracksFromQueue":
        this.remove([...this.queue]);
        return {};
      case "Play":
        this.state = "PLAYING";
        return {};
      default:
        return {};
    }
  }
}
