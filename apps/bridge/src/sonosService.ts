import { allTagBlocks, attrText, firstDidlItem, parseDidlItems, selfClosingTags, tagText, type Alarm, type AlarmInput, type AlarmProgram, type AlarmRecurrence, type BridgeSnapshot, type EqPayload, type EqState, type MirrorResult, type NowPlaying, type PlaybackState, type QueueItem, type RepeatMode, type SonosGroup, type SonosZone, type TransportAction, type VolumePayload, type VolumeState } from "@misonos/sonos-protocol";
import { loadConfig, type BridgeConfig } from "./config.js";
import { discoverSsdp } from "./ssdp.js";
import { callSoap, SonosSoapError, type ServiceType } from "./sonosSoap.js";
import { fetchDeviceInfo } from "./deviceInfo.js";
import type { PlaybackMode, SonosDeviceInfo, SourceBrowseResponse, SourceDescriptor, SourceTrackInfo, SpotifyAccountsView } from "@misonos/sonos-protocol";
import {
  browseSource,
  fetchTrack,
  listSources,
  searchSource,
  sourceAuthCallback,
  sourceAuthClearCookies,
  sourceAuthLogin,
  sourceAuthLogout,
  sourceAuthSetCookies,
  sourceAuthStatus,
  sourcePin,
  sourceSubscriptions,
  speakerArtUrl
} from "./sources.js";
import {
  defaultSpotifyToken,
  isSonosSpotifyUri,
  isSpotifyUri,
  mergeSpotifyAccounts,
  queuedItemAsIs,
  queuedItemOnAccount,
  spotifyAccountOfUri,
  spotifyAccountsInDidl,
  spotifyArtistRadioItem,
  spotifyQueueItem,
  spotifyTrackFromSonosUri,
  SPOTIFY_SOURCE_ID,
  withSpotifyAccount,
  withSpotifyToken,
  type QueuedItem,
  type SonosSpotifyAccount
} from "./spotifySonos.js";
import {
  buildServiceUri,
  detectLanIp,
  getPreset,
  listPresets,
  registerCustomService,
  type CustomServicePresetView,
  type RegisterCustomServiceResult
} from "./customServices.js";
import { discoverMusicServices, fetchSonosAccounts, type MusicServiceDiscovery, type SonosAccountsResponse } from "./musicServices.js";
import { parseZoneGroupState, zoneFromDeviceDescription } from "./topology.js";

export interface SmapiAccountScanOptions {
  sourceId?: string;
  groupId?: string;
  trackId?: string;
  sid?: number;
  serviceTokenMagic?: number;
  flags?: number;
  startSn?: number;
  endSn?: number;
  ext?: string;
  uriScheme?: "x-sonos-http" | "x-sonosapi-stream";
  descMode?: "anonymous" | "token";
  refreshServices?: boolean;
  playOnSuccess?: boolean;
  clearQueueBeforeEach?: boolean;
  stopAfterPlay?: boolean;
}

export interface SmapiSoapAttempt {
  ok: boolean;
  status?: number;
  faultCode?: string;
  message?: string;
}

export interface SmapiAccountScanAttempt {
  sn: number;
  uri: string;
  addUriToQueue: SmapiSoapAttempt;
  play?: SmapiSoapAttempt;
  outcome: "queue-rejected" | "queue-fault" | "queue-accepted" | "play-fault" | "play-accepted";
}

export interface SmapiAccountScanResult {
  sourceId: string;
  groupId: string;
  coordinatorId: string;
  coordinatorIp: string;
  sid: number;
  serviceTokenMagic: number;
  flags: number;
  uriScheme: string;
  descMode: "anonymous" | "token";
  trackId: string;
  startSn: number;
  endSn: number;
  playOnSuccess: boolean;
  clearQueueBeforeEach: boolean;
  serviceRefresh?: SmapiSoapAttempt;
  results: SmapiAccountScanAttempt[];
  summary: Record<string, number>;
  scannedAt: string;
}

const SMAPI_MISS_COOLDOWN_MS = 5 * 60 * 1000;
// Queueing a whole Spotify playlist makes the speaker resolve it before answering.
const ENQUEUE_TIMEOUT_MS = 20000;
// An enqueue looks up stream URLs only for the tracks that play next. The rest get
// theirs when Sonos opens them through the stream proxy: YouTube Music runs yt-dlp per
// track (seconds each), which would hold a whole playlist up for minutes.
const RESOLVE_AHEAD = 5;
// Sonos queues hold at most 1000 tracks, and AddMultipleURIsToQueue takes 16 at a time.
const QUEUE_MAX = 1000;
const ADD_MULTIPLE_MAX = 16;
// ContentDirectory answers at most 100 items per Browse.
const QUEUE_PAGE = 100;
// A long queue's listing is read again after this long even when its UpdateID says it
// hasn't changed, in case a speaker keeps the same UpdateID through an edit.
const QUEUE_LISTING_TTL_MS = 30_000;
// Speakers asked for the household's layout before giving up on it (each waits up to 5 s).
const TOPOLOGY_SEEDS = 3;
// Favorites and queues rarely change which Spotify accounts they use.
const SPOTIFY_ACCOUNTS_TTL_MS = 5 * 60 * 1000;


export class SonosService {
  private zones = new Map<string, SonosZone>();
  private groups = new Map<string, SonosGroup>();
  // Metadata for tracks enqueued as SMAPI URIs, keyed "sourceId\ntrackId".
  // S1 firmware normalizes queue DIDL (title becomes the raw URI), so
  // now-playing/queue views resolve display metadata from the source instead.
  private smapiTrackMeta = new Map<string, SourceTrackInfo>();
  // Keys whose metadata fetch failed recently (e.g. an unavailable YouTube video) →
  // expiry timestamp. Stops now-playing polls from re-running the expensive source
  // resolution every cycle for a track that can't be resolved.
  private smapiTrackMisses = new Map<string, number>();
  private lastDiscovery = 0;
  private rediscoveryTimer: ReturnType<typeof setTimeout> | undefined;
  private rediscoveryInProgress = false;
  private discoveryInFlight: Promise<void> | undefined;
  onSnapshot?: (snapshot: BridgeSnapshot) => void;
  // Fired with the current queue right before a replace-mode play destroys it, so a
  // listener can archive it for restore. Only emitted for multi-track music queues.
  onQueueArchive?: (archive: {
    coordinatorUuid: string;
    items: { sourceId: string; trackId: string; title: string; artist: string | null; album: string | null }[];
    startTrack: number | null;
  }) => void | Promise<void>;
  // Fired after every enqueue. For a replace that left a single track, `singleTrack` is
  // that track and `replaced` the multi-track queue it wiped (when there was one).
  onEnqueue?: (event: {
    groupId: string;
    mode: PlaybackMode;
    singleTrack?: { sourceId: string; trackId: string };
    replaced?: { items: { sourceId: string; trackId: string }[]; startTrack: number };
  }) => void;
  // The Sonos Spotify account picked in Settings ({ sid, sn, token }), if any.
  readSpotifyAccountChoice?: () => Promise<unknown>;
  // The Sonos Spotify logins removed in Settings ("sid:sn" list), if any.
  readRemovedSpotifyAccounts?: () => Promise<unknown>;
  private spotifyAccountCache: { accounts: SonosSpotifyAccount[]; expires: number } | undefined;
  // Each coordinator's queue past its first page, as last listed (queueListing).
  private queueListings = new Map<string, { updateId: string; items: QueueItem[]; at: number }>();

  constructor(private readonly config: BridgeConfig = loadConfig()) {}

  private publicHost(): string | null {
    return process.env.MISONOS_BRIDGE_PUBLIC_HOST ?? detectLanIp();
  }

  private scheduleRediscovery(reason: string): void {
    if (this.rediscoveryTimer || this.rediscoveryInProgress) return;
    console.warn(`[bridge] scheduling rediscovery (${reason})`);
    this.rediscoveryTimer = setTimeout(async () => {
      this.rediscoveryTimer = undefined;
      this.rediscoveryInProgress = true;
      try {
        const snapshot = await this.discover();
        this.onSnapshot?.(snapshot);
      } catch (error) {
        console.warn(`[bridge] rediscovery failed: ${error instanceof Error ? error.message : String(error)}`);
      } finally {
        this.rediscoveryInProgress = false;
      }
    }, 1500);
  }

  private async guardSoap<T>(zoneIdForLogging: string | undefined, action: () => Promise<T>): Promise<T> {
    try {
      return await action();
    } catch (error) {
      if (looksLikeConnectionFailure(error)) {
        this.scheduleRediscovery(zoneIdForLogging ? `zone ${zoneIdForLogging} unreachable` : "soap call failed");
      }
      throw error;
    }
  }

  async snapshot(forceDiscovery = false): Promise<BridgeSnapshot> {
    if (forceDiscovery || this.zones.size === 0 || Date.now() - this.lastDiscovery > 30_000) {
      await this.discover();
    }
    return this.currentSnapshot();
  }

  /**
   * The rooms as last seen, without waiting for a sweep (snapshot() waits 2.5 s or
   * more when the last one is over 30 s old). A stale view refreshes in the
   * background for the next call; topology events keep it current in between.
   */
  async cachedSnapshot(): Promise<BridgeSnapshot> {
    if (this.zones.size === 0) return this.snapshot();
    if (Date.now() - this.lastDiscovery > 30_000) void this.discover().catch(() => undefined);
    return this.currentSnapshot();
  }

  private currentSnapshot(): BridgeSnapshot {
    return {
      zones: [...this.zones.values()].filter((zone) => zone.visible),
      groups: [...this.groups.values()]
    };
  }

  async discover(): Promise<BridgeSnapshot> {
    // Collapse concurrent discoveries into a single sweep. The polling frontend
    // can otherwise fire many overlapping discoveries whose reuseAddr SSDP
    // sockets steal each other's multicast replies, so each sees zero devices.
    this.discoveryInFlight ??= this.runDiscovery().finally(() => {
      this.discoveryInFlight = undefined;
    });
    await this.discoveryInFlight;
    // Build the snapshot directly — never recurse through snapshot(), which would
    // loop forever whenever a sweep yields no zones.
    return this.currentSnapshot();
  }

  private async runDiscovery(): Promise<void> {
    const discovered = await discoverSsdp(this.config.discoveryTimeoutMs, this.publicHost());
    const manual = this.config.manualSpeakerIps.map((ipAddress) => ({
      ipAddress,
      location: `http://${ipAddress}:1400/xml/device_description.xml`
    }));

    const devices = [...manual, ...discovered];
    // A transient blip (or a sweep that loses the multicast race) yields zero
    // devices. Don't wipe a healthy topology over it — keep the last-known-good
    // zones so the UI doesn't blank out, and let the next sweep recover.
    if (devices.length === 0) {
      this.lastDiscovery = Date.now();
      return;
    }

    const zones = await Promise.all(
      devices.map(async (device) => {
        try {
          const response = await fetch(device.location, { signal: AbortSignal.timeout(3500) });
          return zoneFromDeviceDescription(device.ipAddress, device.location, await response.text());
        } catch {
          return {
            id: device.ipAddress,
            uuid: device.ipAddress,
            name: device.ipAddress,
            ipAddress: device.ipAddress,
            location: device.location,
            visible: true
          } satisfies SonosZone;
        }
      })
    );

    this.zones = new Map(zones.map((zone) => [zone.uuid, zone]));
    // Speakers that described themselves answer first; one that couldn't (off the
    // network, or a manual IP gone stale) has its address as its uuid.
    await this.refreshTopology([...zones].sort((a, b) => Number(b.uuid !== b.ipAddress) - Number(a.uuid !== a.ipAddress)));
    this.lastDiscovery = Date.now();
  }

  async nowPlaying(groupId: string): Promise<NowPlaying> {
    const group = await this.requireGroup(groupId);
    const coordinator = await this.requireZone(group.coordinatorId);
    return this.guardSoap(coordinator.uuid, async () => {
      const [position, transport, settings, crossfade, sleep] = await Promise.all([
        callSoap(coordinator.ipAddress, "AVTransport", "GetPositionInfo", { InstanceID: 0 }),
        callSoap(coordinator.ipAddress, "AVTransport", "GetTransportInfo", { InstanceID: 0 }),
        callSoap(coordinator.ipAddress, "AVTransport", "GetTransportSettings", { InstanceID: 0 }),
        callSoap(coordinator.ipAddress, "AVTransport", "GetCrossfadeMode", { InstanceID: 0 }),
        callSoap(coordinator.ipAddress, "AVTransport", "GetRemainingSleepTimerDuration", { InstanceID: 0 })
      ]);
      const baseUrl = `http://${coordinator.ipAddress}:1400`;
      const item = firstDidlItem(position.TrackMetaData, baseUrl);
      const smapiMeta = await this.smapiTrackForUri(position.TrackURI);
      const { repeat, shuffle } = parsePlayMode(settings.PlayMode);
      return {
        groupId,
        state: normalizePlaybackState(transport.CurrentTransportState),
        title: smapiMeta?.title ?? item?.title ?? cleanTrackTitle(position.TrackURI),
        artist: smapiMeta?.artist ?? item?.artist,
        album: smapiMeta?.album ?? item?.album,
        albumArtUri: proxyArtUri(smapiMeta?.albumArtUri ?? item?.albumArtUri ?? albumArtFromPosition(position, baseUrl)),
        duration: usableDuration(position.TrackDuration) ?? formatDuration(smapiMeta?.durationSeconds),
        position: position.RelTime,
        playlistPosition: numericPosition(position.Track),
        uri: position.TrackURI,
        songUri: item?.uri && item.uri !== position.TrackURI ? item.uri : undefined,
        repeat,
        shuffle,
        crossfade: crossfade.CrossfadeMode === "1",
        sleepTimerSeconds: parseSonosDuration(sleep.RemainingSleepTimerDuration),
        isLive: smapiMeta?.isLive,
        updatedAt: new Date().toISOString()
      };
    });
  }

  async setSleepTimer(groupId: string, seconds: number): Promise<NowPlaying> {
    const group = await this.requireGroup(groupId);
    const coordinator = await this.requireZone(group.coordinatorId);
    await callSoap(coordinator.ipAddress, "AVTransport", "ConfigureSleepTimer", {
      InstanceID: 0,
      // Empty string cancels the timer; otherwise HH:MM:SS.
      NewSleepTimerDuration: seconds > 0 ? formatSonosDuration(seconds) : ""
    });
    return this.nowPlaying(groupId);
  }

  async setPlaybackMode(groupId: string, repeat: RepeatMode, shuffle: boolean): Promise<NowPlaying> {
    const group = await this.requireGroup(groupId);
    const coordinator = await this.requireZone(group.coordinatorId);
    await callSoap(coordinator.ipAddress, "AVTransport", "SetPlayMode", {
      InstanceID: 0,
      NewPlayMode: toPlayMode(repeat, shuffle)
    });
    return this.nowPlaying(groupId);
  }

  async setCrossfade(groupId: string, enabled: boolean): Promise<NowPlaying> {
    const group = await this.requireGroup(groupId);
    const coordinator = await this.requireZone(group.coordinatorId);
    await callSoap(coordinator.ipAddress, "AVTransport", "SetCrossfadeMode", {
      InstanceID: 0,
      CrossfadeMode: enabled ? 1 : 0
    });
    return this.nowPlaying(groupId);
  }

  // Map an x-sonos-http SMAPI URI back to source-track metadata. Cache-first;
  // falls back to fetching from the source (e.g. after a bridge restart).
  private async smapiTrackForUri(uri: string | undefined): Promise<SourceTrackInfo | undefined> {
    // Recover the source ref from EITHER an x-sonos-http SMAPI URI or our
    // /api/stream proxy URL — otherwise proxy-streamed tracks (radio, podcasts,
    // LMA) can't reach their enqueue-time metadata, and now-playing falls back to
    // the URL filename ("CNN.mp3") with no art.
    const parsed = this.queueUriToRef(uri);
    if (!parsed) return undefined;
    const key = `${parsed.sourceId}\n${parsed.trackId}`;
    const cached = this.smapiTrackMeta.get(key);
    if (cached) return cached;
    // Skip re-fetching a key that failed recently (e.g. unavailable video) so polls
    // don't hammer the source. Retried after the cooldown in case it was transient.
    const missUntil = this.smapiTrackMisses.get(key);
    if (missUntil !== undefined && missUntil > Date.now()) return undefined;
    try {
      // Only the metadata: now-playing has no use for a stream URL.
      const track = await fetchTrack(parsed.sourceId, parsed.trackId, { stream: false });
      this.smapiTrackMeta.set(key, track);
      this.smapiTrackMisses.delete(key);
      return track;
    } catch {
      this.smapiTrackMisses.set(key, Date.now() + SMAPI_MISS_COOLDOWN_MS);
      return undefined;
    }
  }

  private smapiTrackFromCache(uri: string | undefined): SourceTrackInfo | undefined {
    const parsed = this.queueUriToRef(uri);
    if (!parsed) return undefined;
    return this.smapiTrackMeta.get(`${parsed.sourceId}\n${parsed.trackId}`);
  }

  async queue(groupId: string): Promise<QueueItem[]> {
    const group = await this.requireGroup(groupId);
    const coordinator = await this.requireZone(group.coordinatorId);
    return this.guardSoap(coordinator.uuid, async () => {
      const items = await this.queueListing(coordinator);
      // Cache-only enrichment (no per-item source fetches in a polling path).
      return items.map((item) => {
        const meta = this.smapiTrackFromCache(item.uri);
        const ref = this.queueUriToRef(item.uri);
        return {
          ...item,
          title: meta?.title ?? cleanTrackTitle(item.title),
          artist: meta?.artist ?? item.artist,
          album: meta?.album ?? item.album,
          albumArtUri: proxyArtUri(meta?.albumArtUri ?? item.albumArtUri),
          sourceId: ref?.sourceId,
          trackId: ref?.trackId
        };
      });
    });
  }

  /**
   * The whole queue as the speaker lists it, up to Sonos's 1000 tracks, 100 per Browse.
   * The queue's UpdateID changes with every edit, so while it stays the same a long
   * queue costs the first page alone: open apps poll this every few seconds.
   */
  private async queueListing(coordinator: SonosZone): Promise<QueueItem[]> {
    const baseUrl = `http://${coordinator.ipAddress}:1400`;
    const browse = (start: number) => callSoap(coordinator.ipAddress, "ContentDirectory", "Browse", {
      ObjectID: "Q:0",
      BrowseFlag: "BrowseDirectChildren",
      Filter: "*",
      StartingIndex: start,
      RequestedCount: QUEUE_PAGE,
      SortCriteria: ""
    });
    const first = await browse(0);
    const items = parseDidlItems(first.Result, baseUrl);
    const total = Math.min(Number.parseInt(first.TotalMatches ?? "0", 10) || 0, QUEUE_MAX);
    if (total <= items.length) {
      this.queueListings.delete(coordinator.uuid);
      return items;
    }
    const updateId = first.UpdateID ?? "";
    const known = this.queueListings.get(coordinator.uuid);
    if (known && updateId && known.updateId === updateId && known.items.length === total && Date.now() - known.at < QUEUE_LISTING_TTL_MS) {
      return known.items;
    }
    while (items.length < total) {
      const page = parseDidlItems((await browse(items.length)).Result, baseUrl);
      if (page.length === 0) break;
      items.push(...page);
    }
    this.queueListings.set(coordinator.uuid, { updateId, items, at: Date.now() });
    return items;
  }

  async removeQueueTrack(groupId: string, index: number): Promise<QueueItem[]> {
    const group = await this.requireGroup(groupId);
    const coordinator = await this.requireZone(group.coordinatorId);
    await this.guardSoap(coordinator.uuid, async () => {
      await callSoap(coordinator.ipAddress, "AVTransport", "RemoveTrackRangeFromQueue", {
        InstanceID: 0,
        UpdateID: 0,
        StartingIndex: index + 1, // Sonos queue positions are 1-based
        NumberOfTracks: 1
      });
    });
    return this.queue(groupId);
  }

  async clearQueue(groupId: string): Promise<QueueItem[]> {
    const group = await this.requireGroup(groupId);
    const coordinator = await this.requireZone(group.coordinatorId);
    await this.guardSoap(coordinator.uuid, async () => {
      await callSoap(coordinator.ipAddress, "AVTransport", "RemoveAllTracksFromQueue", { InstanceID: 0 });
    });
    return this.queue(groupId);
  }

  async reorderQueueTrack(groupId: string, fromIndex: number, toIndex: number): Promise<QueueItem[]> {
    const group = await this.requireGroup(groupId);
    const coordinator = await this.requireZone(group.coordinatorId);
    if (fromIndex !== toIndex && fromIndex >= 0 && toIndex >= 0) {
      // ReorderTracksInQueue: move NumberOfTracks starting at StartingIndex to
      // before InsertBefore — all 1-based, evaluated against the pre-move queue.
      // Moving down lands one further along (the source slot collapses), so +2.
      const insertBefore = toIndex < fromIndex ? toIndex + 1 : toIndex + 2;
      await this.guardSoap(coordinator.uuid, async () => {
        await callSoap(coordinator.ipAddress, "AVTransport", "ReorderTracksInQueue", {
          InstanceID: 0,
          UpdateID: 0,
          StartingIndex: fromIndex + 1,
          NumberOfTracks: 1,
          InsertBefore: insertBefore
        });
      });
    }
    return this.queue(groupId);
  }

  async transport(groupId: string, action: TransportAction): Promise<NowPlaying> {
    const group = await this.requireGroup(groupId);
    const coordinator = await this.requireZone(group.coordinatorId);
    const soapAction = {
      play: "Play",
      pause: "Pause",
      stop: "Stop",
      next: "Next",
      previous: "Previous"
    } satisfies Record<TransportAction, string>;
    const args = action === "play" ? { InstanceID: 0, Speed: 1 } : { InstanceID: 0 };
    try {
      await callSoap(coordinator.ipAddress, "AVTransport", soapAction[action], args);
    } catch (error) {
      // 701 "Transition not available" on Play means the coordinator's transport
      // isn't pointed at its queue (e.g. tracks were enqueued without playing, or
      // the speaker was idle). Point it at the queue and retry once.
      if (action === "play" && error instanceof SonosSoapError && error.faultCode === "701") {
        await callSoap(coordinator.ipAddress, "AVTransport", "SetAVTransportURI", {
          InstanceID: 0,
          CurrentURI: `x-rincon-queue:${coordinator.uuid}#0`,
          CurrentURIMetaData: ""
        });
        await callSoap(coordinator.ipAddress, "AVTransport", "Play", { InstanceID: 0, Speed: 1 });
      } else {
        throw error;
      }
    }
    return this.nowPlayingSettled(groupId);
  }

  async seekToPosition(groupId: string, positionSeconds: number): Promise<NowPlaying> {
    const group = await this.requireGroup(groupId);
    const coordinator = await this.requireZone(group.coordinatorId);
    const hh = Math.floor(positionSeconds / 3600);
    const mm = Math.floor((positionSeconds % 3600) / 60);
    const ss = Math.floor(positionSeconds % 60);
    const target = `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}:${String(ss).padStart(2, "0")}`;
    await callSoap(coordinator.ipAddress, "AVTransport", "Seek", {
      InstanceID: 0,
      Unit: "REL_TIME",
      Target: target
    });
    return this.nowPlayingSettled(groupId);
  }

  async playQueueIndex(groupId: string, index: number): Promise<NowPlaying> {
    const group = await this.requireGroup(groupId);
    const coordinator = await this.requireZone(group.coordinatorId);
    const seekTrack = () => callSoap(coordinator.ipAddress, "AVTransport", "Seek", {
      InstanceID: 0,
      Unit: "TRACK_NR",
      Target: index
    });
    try {
      await seekTrack();
    } catch (error) {
      // A track-number seek only works while the transport plays the queue. When it's
      // on something else (a radio station, line-in, a single stream), point it back
      // at the queue and seek again, so playing a queue row continues through the
      // rest of the queue. Already on the queue means the seek itself was bad.
      if (!(error instanceof SonosSoapError)) throw error;
      const media = await callSoap(coordinator.ipAddress, "AVTransport", "GetMediaInfo", { InstanceID: 0 });
      if (programOfUri(media.CurrentURI ?? "") === "queue") throw error;
      await callSoap(coordinator.ipAddress, "AVTransport", "SetAVTransportURI", {
        InstanceID: 0,
        CurrentURI: `x-rincon-queue:${coordinator.uuid}#0`,
        CurrentURIMetaData: ""
      });
      await seekTrack();
    }
    await callSoap(coordinator.ipAddress, "AVTransport", "Play", { InstanceID: 0, Speed: 1 });
    return this.nowPlayingSettled(groupId);
  }

  async zoneVolume(zoneId: string): Promise<VolumeState> {
    const zone = await this.requireZone(zoneId);
    return this.guardSoap(zone.uuid, async () => {
      const [volume, mute] = await Promise.all([
        callSoap(zone.ipAddress, "RenderingControl", "GetVolume", {
          InstanceID: 0,
          Channel: "Master"
        }),
        callSoap(zone.ipAddress, "RenderingControl", "GetMute", {
          InstanceID: 0,
          Channel: "Master"
        })
      ]);
      return {
        id: zone.id,
        volume: clampVolume(Number.parseInt(volume.CurrentVolume ?? "0", 10)),
        muted: mute.CurrentMute === "1"
      };
    });
  }

  async setVolume(zoneId: string, payload: VolumePayload): Promise<VolumeState> {
    const zone = await this.requireZone(zoneId);
    let nextVolume = payload.volume;
    if (nextVolume === undefined) {
      nextVolume = (await this.zoneVolume(zoneId)).volume + (payload.delta ?? 0);
    }
    const volume = clampVolume(nextVolume);
    await callSoap(zone.ipAddress, "RenderingControl", "SetVolume", {
      InstanceID: 0,
      Channel: "Master",
      DesiredVolume: volume
    });
    if (payload.muted !== undefined) {
      await this.setZoneMute(zoneId, payload.muted);
    }
    return this.zoneVolume(zoneId);
  }

  async setZoneMute(zoneId: string, muted: boolean): Promise<VolumeState> {
    const zone = await this.requireZone(zoneId);
    await callSoap(zone.ipAddress, "RenderingControl", "SetMute", {
      InstanceID: 0,
      Channel: "Master",
      DesiredMute: muted ? 1 : 0
    });
    return this.zoneVolume(zoneId);
  }

  async zoneEq(zoneId: string): Promise<EqState> {
    const zone = await this.requireZone(zoneId);
    return this.guardSoap(zone.uuid, async () => {
      // Bass/Treble are master-only (no Channel arg); Loudness is per-channel.
      const [bass, treble, loudness, subGain] = await Promise.all([
        callSoap(zone.ipAddress, "RenderingControl", "GetBass", { InstanceID: 0 }),
        callSoap(zone.ipAddress, "RenderingControl", "GetTreble", { InstanceID: 0 }),
        callSoap(zone.ipAddress, "RenderingControl", "GetLoudness", { InstanceID: 0, Channel: "Master" }),
        // Every player answers for a Sub, so only ask where the room really has one.
        zone.hasSub ? callSoap(zone.ipAddress, "RenderingControl", "GetEQ", { InstanceID: 0, EQType: "SubGain" }) : undefined
      ]);
      return {
        id: zone.id,
        bass: clampEq(Number.parseInt(bass.CurrentBass ?? "0", 10)),
        treble: clampEq(Number.parseInt(treble.CurrentTreble ?? "0", 10)),
        loudness: loudness.CurrentLoudness === "1",
        ...(subGain ? { subGain: clampSubGain(Number.parseInt(subGain.CurrentValue ?? "0", 10)) } : {})
      };
    });
  }

  async setZoneEq(zoneId: string, payload: EqPayload): Promise<EqState> {
    const zone = await this.requireZone(zoneId);
    if (payload.bass !== undefined) {
      await callSoap(zone.ipAddress, "RenderingControl", "SetBass", { InstanceID: 0, DesiredBass: clampEq(payload.bass) });
    }
    if (payload.treble !== undefined) {
      await callSoap(zone.ipAddress, "RenderingControl", "SetTreble", { InstanceID: 0, DesiredTreble: clampEq(payload.treble) });
    }
    if (payload.loudness !== undefined) {
      await callSoap(zone.ipAddress, "RenderingControl", "SetLoudness", {
        InstanceID: 0,
        Channel: "Master",
        DesiredLoudness: payload.loudness ? 1 : 0
      });
    }
    if (payload.subGain !== undefined) {
      if (!zone.hasSub) throw new Error(`${zone.name} has no Sub`);
      await callSoap(zone.ipAddress, "RenderingControl", "SetEQ", {
        InstanceID: 0,
        EQType: "SubGain",
        DesiredValue: clampSubGain(payload.subGain)
      });
    }
    return this.zoneEq(zoneId);
  }

  async groupVolume(groupId: string): Promise<VolumeState> {
    const group = await this.requireGroup(groupId);
    const coordinator = await this.requireZone(group.coordinatorId);
    return this.guardSoap(coordinator.uuid, async () => {
      const [volume, mute] = await Promise.all([
        callSoap(coordinator.ipAddress, "GroupRenderingControl", "GetGroupVolume", { InstanceID: 0 }),
        callSoap(coordinator.ipAddress, "GroupRenderingControl", "GetGroupMute", { InstanceID: 0 })
      ]);
      return {
        id: group.id,
        volume: clampVolume(Number.parseInt(volume.CurrentVolume ?? "0", 10)),
        muted: mute.CurrentMute === "1"
      };
    });
  }

  async setGroupVolume(groupId: string, payload: VolumePayload): Promise<VolumeState> {
    const group = await this.requireGroup(groupId);
    const coordinator = await this.requireZone(group.coordinatorId);
    let nextVolume = payload.volume;
    if (nextVolume === undefined) {
      nextVolume = (await this.groupVolume(groupId)).volume + (payload.delta ?? 0);
    }
    await callSoap(coordinator.ipAddress, "GroupRenderingControl", "SetGroupVolume", {
      InstanceID: 0,
      DesiredVolume: clampVolume(nextVolume)
    });
    if (payload.muted !== undefined) {
      await this.setGroupMute(groupId, payload.muted);
    }
    return this.groupVolume(groupId);
  }

  async setGroupMute(groupId: string, muted: boolean): Promise<VolumeState> {
    const group = await this.requireGroup(groupId);
    const coordinator = await this.requireZone(group.coordinatorId);
    await callSoap(coordinator.ipAddress, "GroupRenderingControl", "SetGroupMute", {
      InstanceID: 0,
      DesiredMute: muted ? 1 : 0
    });
    return this.groupVolume(groupId);
  }

  async joinZoneToGroup(zoneId: string, groupId: string): Promise<BridgeSnapshot> {
    const zone = await this.requireZone(zoneId);
    const group = await this.requireGroup(groupId);
    if (zone.groupId === group.id && zone.coordinatorId === group.coordinatorId) {
      return this.snapshot();
    }
    const coordinator = await this.requireZone(group.coordinatorId);
    await callSoap(zone.ipAddress, "AVTransport", "SetAVTransportURI", {
      InstanceID: 0,
      CurrentURI: `x-rincon:${coordinator.uuid}`,
      CurrentURIMetaData: ""
    });
    await sleep(1200);
    return this.discover();
  }

  /**
   * "Mirror to all rooms": every other group plays what this one plays, each on its own.
   * Nothing is grouped, so every room keeps its own volume and controls. A queue is
   * copied and started at the same song and second (the room's own queue is kept in
   * Recent queues first); a radio, line-in or other stream is tuned in as it is. They
   * start together but aren't kept in sync: a skip in one room stays in that room.
   */
  async mirrorPlayback(groupId: string): Promise<MirrorResult> {
    const group = await this.requireGroup(groupId);
    const source = await this.requireZone(group.coordinatorId);
    const targets = [...this.groups.values()].filter((other) => other.id !== group.id);
    if (targets.length === 0) return { mirrored: [], failed: [] };
    const ip = source.ipAddress;
    const [media, transport, settings] = await this.guardSoap(source.uuid, () => Promise.all([
      callSoap(ip, "AVTransport", "GetMediaInfo", { InstanceID: 0 }),
      callSoap(ip, "AVTransport", "GetTransportInfo", { InstanceID: 0 }),
      callSoap(ip, "AVTransport", "GetTransportSettings", { InstanceID: 0 })
    ]));
    const current = media.CurrentURI ?? "";
    const playing = normalizePlaybackState(transport.CurrentTransportState) === "PLAYING";
    if (!current) throw new Error(`Nothing is playing in ${roomsOf(group)}`);
    // Spotify Connect, AirPlay and the TV belong to the speaker they play on.
    if (/^x-sonos-(?:vli|htastream):/i.test(current)) {
      throw new Error(`${roomsOf(group)} plays from Spotify Connect, AirPlay or the TV, which only grouping can share`);
    }
    const fromQueue = programOfUri(current) === "queue";
    const sourceMode = parsePlayMode(settings.PlayMode);
    const entries = fromQueue ? (await this.queuedItems(ip)).map(queuedItemAsIs) : [];
    if (fromQueue && entries.length === 0) throw new Error(`The queue in ${roomsOf(group)} is empty`);

    // Every room gets the music ready (the queue copied, or the stream tuned in)...
    const prepared = await Promise.allSettled(targets.map(async (target) => {
      const coordinator = await this.requireZone(target.coordinatorId);
      const to = coordinator.ipAddress;
      await this.guardSoap(coordinator.uuid, async () => {
        if (fromQueue) {
          await this.archiveQueueBeforeReplace(target.id, coordinator.uuid, to);
          await callSoap(to, "AVTransport", "RemoveAllTracksFromQueue", { InstanceID: 0 });
          await this.addQueueEntries(to, entries);
          await callSoap(to, "AVTransport", "SetAVTransportURI", { InstanceID: 0, CurrentURI: `x-rincon-queue:${coordinator.uuid}#0`, CurrentURIMetaData: "" });
          // Unshuffled for now, so the song number below counts in the order the songs
          // went in (the source's order as it lists it, shuffled or not).
          if (settings.PlayMode) await callSoap(to, "AVTransport", "SetPlayMode", { InstanceID: 0, NewPlayMode: toPlayMode(sourceMode.repeat, false) });
        } else {
          await callSoap(to, "AVTransport", "SetAVTransportURI", { InstanceID: 0, CurrentURI: current, CurrentURIMetaData: media.CurrentURIMetaData ?? "" });
        }
      });
      return coordinator;
    }));

    // ...then they all start from where the source is by now, together.
    const position: Record<string, string | undefined> = fromQueue
      ? await callSoap(ip, "AVTransport", "GetPositionInfo", { InstanceID: 0 }).catch(() => ({}))
      : {};
    const track = Math.min(Math.max(1, numericPosition(position.Track) ?? 1), entries.length || 1);
    const at = usableSeekTime(position.RelTime);
    const started = await Promise.allSettled(prepared.map(async (ready) => {
      if (ready.status === "rejected") throw ready.reason;
      const to = ready.value.ipAddress;
      if (fromQueue) {
        await callSoap(to, "AVTransport", "Seek", { InstanceID: 0, Unit: "TRACK_NR", Target: String(track) });
        if (at) await callSoap(to, "AVTransport", "Seek", { InstanceID: 0, Unit: "REL_TIME", Target: at }).catch(() => undefined);
        // Shuffled again from the song it's on, like the source.
        if (sourceMode.shuffle && settings.PlayMode) await callSoap(to, "AVTransport", "SetPlayMode", { InstanceID: 0, NewPlayMode: settings.PlayMode });
      }
      if (playing) await callSoap(to, "AVTransport", "Play", { InstanceID: 0, Speed: 1 });
    }));

    const result: MirrorResult = { mirrored: [], failed: [] };
    started.forEach((outcome, index) => {
      const room = roomsOf(targets[index]);
      if (outcome.status === "fulfilled") result.mirrored.push(room);
      else result.failed.push({ room, error: outcome.reason instanceof Error ? outcome.reason.message : String(outcome.reason) });
    });
    if (result.mirrored.length === 0) {
      const first = started.find((outcome): outcome is PromiseRejectedResult => outcome.status === "rejected");
      throw first?.reason ?? new Error("No room could play it");
    }
    return result;
  }

  async promoteZoneToCoordinator(zoneId: string): Promise<BridgeSnapshot> {
    const zone = await this.requireZone(zoneId);
    if (!zone.groupId) throw new Error("Zone is not in a group");
    const group = await this.requireGroup(zone.groupId);
    if (group.coordinatorId === zone.uuid) return this.snapshot();
    const coordinator = await this.requireZone(group.coordinatorId);
    await callSoap(coordinator.ipAddress, "AVTransport", "DelegateGroupCoordinationTo", {
      InstanceID: 0,
      NewCoordinator: zone.uuid,
      RejoinGroup: 1
    });
    await sleep(1200);
    return this.discover();
  }

  async makeZoneStandalone(zoneId: string): Promise<BridgeSnapshot> {
    const zone = await this.requireZone(zoneId);
    await callSoap(zone.ipAddress, "AVTransport", "BecomeCoordinatorOfStandaloneGroup", {
      InstanceID: 0
    });
    await sleep(1200);
    return this.discover();
  }

  async listMusicServices(): Promise<MusicServiceDiscovery> {
    const seed = await this.firstVisibleZone();
    return discoverMusicServices(seed);
  }

  async listSonosAccounts(): Promise<SonosAccountsResponse> {
    const seed = await this.firstVisibleZone();
    return fetchSonosAccounts(seed);
  }

  async deviceInfo(zoneId: string): Promise<SonosDeviceInfo> {
    const zone = await this.requireZone(zoneId);
    return fetchDeviceInfo(zone);
  }

  listSources(disabled?: ReadonlySet<string>): Promise<SourceDescriptor[]> {
    return listSources(disabled);
  }

  browseSource(sourceId: string, id?: string, profile?: string): Promise<SourceBrowseResponse> {
    return browseSource(sourceId, id, profile);
  }

  searchSource(sourceId: string, query: string, type?: string, profile?: string): Promise<SourceBrowseResponse> {
    return searchSource(sourceId, query, type, profile);
  }

  sourceAuthStatus(sourceId: string): Promise<unknown> {
    return sourceAuthStatus(sourceId);
  }

  sourceAuthSetCookies(sourceId: string, raw: string): Promise<unknown> {
    return sourceAuthSetCookies(sourceId, raw);
  }

  sourceAuthClearCookies(sourceId: string): Promise<unknown> {
    return sourceAuthClearCookies(sourceId);
  }

  sourceSubscriptions(sourceId: string): Promise<unknown> {
    return sourceSubscriptions(sourceId);
  }

  sourceAuthLogin(sourceId: string, redirectUri: string, profile?: string): Promise<{ url: string }> {
    return sourceAuthLogin(sourceId, redirectUri, profile);
  }

  sourceAuthCallback(sourceId: string, query: URLSearchParams): Promise<unknown> {
    return sourceAuthCallback(sourceId, query);
  }

  sourceAuthLogout(sourceId: string, profile?: string): Promise<unknown> {
    return sourceAuthLogout(sourceId, profile);
  }

  // The Spotify accounts linked on this Sonos system, read off the Spotify items in
  // Sonos Favorites and the current queues, most used first.
  async spotifyAccounts(refresh = false): Promise<SonosSpotifyAccount[]> {
    const cached = this.spotifyAccountCache;
    if (!refresh && cached && cached.expires > Date.now()) return cached.accounts;
    const seed = await this.firstVisibleZone();
    const coordinators = [...this.groups.values()]
      .map((group) => this.zones.get(group.coordinatorId))
      .filter((zone): zone is SonosZone => !!zone);
    const listings = await Promise.all([
      { ip: seed.ipAddress, objectId: "FV:2" },
      ...coordinators.map((zone) => ({ ip: zone.ipAddress, objectId: "Q:0" }))
    ].map(async ({ ip, objectId }) => {
      try {
        const response = await callSoap(ip, "ContentDirectory", "Browse", {
          ObjectID: objectId,
          BrowseFlag: "BrowseDirectChildren",
          Filter: "*",
          StartingIndex: 0,
          RequestedCount: 200,
          SortCriteria: ""
        });
        return spotifyAccountsInDidl(response.Result);
      } catch {
        return [];
      }
    }));
    const accounts = mergeSpotifyAccounts(listings);
    this.spotifyAccountCache = { accounts, expires: Date.now() + SPOTIFY_ACCOUNTS_TTL_MS };
    return accounts;
  }

  async spotifyAccountsView(refresh = false): Promise<SpotifyAccountsView> {
    const { accounts, removed } = await this.listedSpotifyAccounts(refresh);
    const selected = await this.selectSpotifyAccount(accounts);
    return { accounts, selected, removed };
  }

  // The logins Settings and the main screen offer: all but those removed in Settings.
  private async listedSpotifyAccounts(refresh = false): Promise<{ accounts: SonosSpotifyAccount[]; removed: string[] }> {
    const all = await this.spotifyAccounts(refresh).catch(() => []);
    const value = await this.readRemovedSpotifyAccounts?.().catch(() => undefined);
    const removed = Array.isArray(value) ? value.filter((key): key is string => typeof key === "string") : [];
    return { accounts: all.filter((account) => !removed.includes(`${account.sid}:${account.sn}`)), removed };
  }

  // MISONOS_SPOTIFY_SN wins, then the account picked in Settings, then the one most
  // Spotify favorites use.
  private async selectSpotifyAccount(accounts: SonosSpotifyAccount[]): Promise<SpotifyAccountsView["selected"]> {
    const envSn = Number.parseInt(process.env.MISONOS_SPOTIFY_SN ?? "", 10);
    if (Number.isInteger(envSn)) {
      const envSid = Number.parseInt(process.env.MISONOS_SPOTIFY_SID ?? "", 10);
      const found = accounts.find((account) => account.sn === envSn && (!Number.isInteger(envSid) || account.sid === envSid));
      const sid = Number.isInteger(envSid) ? envSid : found?.sid ?? 9;
      const token = process.env.MISONOS_SPOTIFY_ACCOUNT_TOKEN || found?.token || defaultSpotifyToken(sid);
      return { sid, sn: envSn, token, origin: "env" };
    }
    const choice = await this.readSpotifyAccountChoice?.().catch(() => undefined);
    if (isSpotifyAccountChoice(choice)) {
      // The stored token keeps a choice usable after its favorites are gone.
      const found = accounts.find((account) => account.sid === choice.sid && account.sn === choice.sn);
      return { sid: choice.sid, sn: choice.sn, token: found?.token ?? choice.token ?? defaultSpotifyToken(choice.sid), origin: "preference" };
    }
    const best = accounts[0];
    return best ? { sid: best.sid, sn: best.sn, token: best.token, origin: "auto" } : undefined;
  }

  private async spotifyPlaybackAccount(): Promise<Pick<SonosSpotifyAccount, "sid" | "sn" | "token">> {
    const account = await this.selectSpotifyAccount((await this.listedSpotifyAccounts()).accounts);
    if (!account) {
      throw new Error(
        "MiSonos can't tell which Spotify account Sonos should play with. In the Sonos app, add any Spotify song to Sonos Favorites, or set MISONOS_SPOTIFY_SN."
      );
    }
    return account;
  }

  sourcePin(sourceId: string, id: string, pinned: boolean): Promise<unknown> {
    return sourcePin(sourceId, id, pinned);
  }

  fetchSourceTrack(sourceId: string, id: string): Promise<SourceTrackInfo> {
    return fetchTrack(sourceId, id);
  }

  async scanSmapiAccountIndices(options: SmapiAccountScanOptions): Promise<SmapiAccountScanResult> {
    const sourceId = options.sourceId ?? "youtube-music";
    const baseSmapi = SMAPI_SOURCE_INFO[sourceId];
    if (!baseSmapi && options.sid === undefined) throw new Error(`No SMAPI source info for ${sourceId}`);

    const sid = options.sid ?? baseSmapi?.sid;
    const serviceTokenMagic = options.serviceTokenMagic ?? baseSmapi?.serviceTokenMagic;
    if (sid === undefined || serviceTokenMagic === undefined) {
      throw new Error("sid and serviceTokenMagic are required for unknown SMAPI sources");
    }
    const startSn = options.startSn ?? 0;
    const endSn = options.endSn ?? 255;
    if (!Number.isInteger(startSn) || !Number.isInteger(endSn) || startSn < 0 || endSn > 255 || startSn > endSn) {
      throw new Error("startSn/endSn must be an inclusive range inside 0..255");
    }
    if (endSn - startSn > 255) throw new Error("SMAPI sn scan range is too large");

    const group = options.groupId
      ? await this.requireGroup(options.groupId)
      : await this.firstGroup();
    const coordinator = await this.requireZone(group.coordinatorId);
    const track = await this.scanTrack(sourceId, options.trackId);
    const ext = options.ext ?? extensionForMime(track.mimeType);
    const flags = options.flags ?? 8224;
    const uriScheme = options.uriScheme ?? "x-sonos-http";
    const descMode = options.descMode ?? baseSmapi?.descMode ?? "anonymous";
    const refreshServices = options.refreshServices ?? true;
    const playOnSuccess = options.playOnSuccess ?? false;
    const clearQueueBeforeEach = options.clearQueueBeforeEach ?? playOnSuccess;
    const stopAfterPlay = options.stopAfterPlay ?? true;

    const serviceRefresh = refreshServices
      ? await this.trySoap(coordinator.ipAddress, "MusicServices", "UpdateAvailableServices")
      : undefined;
    const results: SmapiAccountScanAttempt[] = [];

    for (let sn = startSn; sn <= endSn; sn += 1) {
      if (clearQueueBeforeEach) {
        await this.trySoap(coordinator.ipAddress, "AVTransport", "RemoveAllTracksFromQueue", { InstanceID: 0 });
      }

      const smapi = { sid, sn, serviceTokenMagic };
      const uri = buildSmapiUri(track.id, ext, smapi, flags, uriScheme);
      const metadata = buildSmapiDidl({ ...track, id: track.id, url: uri }, smapi, descMode);
      const attempt: SmapiAccountScanAttempt = { sn, uri, addUriToQueue: { ok: false }, outcome: "queue-rejected" };
      results.push(attempt);

      const enqueue = await this.trySoap(coordinator.ipAddress, "AVTransport", "AddURIToQueue", {
        InstanceID: 0,
        EnqueuedURI: uri,
        EnqueuedURIMetaData: metadata,
        DesiredFirstTrackNumberEnqueued: 0,
        EnqueueAsNext: 0
      });
      attempt.addUriToQueue = enqueue;
      if (!enqueue.ok) {
        attempt.outcome = enqueue.faultCode === "800" ? "queue-rejected" : "queue-fault";
        continue;
      }

      attempt.outcome = "queue-accepted";
      if (!playOnSuccess) continue;

      await this.trySoap(coordinator.ipAddress, "AVTransport", "SetAVTransportURI", {
        InstanceID: 0,
        CurrentURI: `x-rincon-queue:${coordinator.uuid}#0`,
        CurrentURIMetaData: ""
      });
      await this.trySoap(coordinator.ipAddress, "AVTransport", "Seek", { InstanceID: 0, Unit: "TRACK_NR", Target: "1" });
      const play = await this.trySoap(coordinator.ipAddress, "AVTransport", "Play", { InstanceID: 0, Speed: 1 });
      attempt.play = play;
      attempt.outcome = play.ok ? "play-accepted" : "play-fault";

      if (stopAfterPlay) {
        await this.trySoap(coordinator.ipAddress, "AVTransport", "Stop", { InstanceID: 0 });
      }
    }

    return {
      sourceId,
      groupId: group.id,
      coordinatorId: coordinator.uuid,
      coordinatorIp: coordinator.ipAddress,
      sid,
      serviceTokenMagic,
      flags,
      uriScheme,
      descMode,
      trackId: track.id,
      startSn,
      endSn,
      playOnSuccess,
      clearQueueBeforeEach,
      serviceRefresh,
      results,
      summary: summarizeSmapiScan(results),
      scannedAt: new Date().toISOString()
    };
  }

  async playSourceItems(options: { sourceId: string; trackIds: string[]; groupId: string; mode: PlaybackMode; autoplay?: boolean }): Promise<NowPlaying> {
    if (options.trackIds.length === 0) throw new Error("trackIds must be non-empty");
    // Single-source adapter over the mixed-source enqueue path (behavior identical).
    return this.enqueueTrackRefs(
      options.trackIds.map((trackId) => ({ sourceId: options.sourceId, trackId })),
      options.groupId,
      options.mode,
      options.autoplay
    );
  }

  /**
   * Enqueue an ordered list of tracks that may span multiple sources (e.g. a playlist).
   * `startTrack` (1-based) lets a replace-mode play begin partway in — used for
   * per-playlist resume; ignored for append/next modes.
   */
  async playTrackRefs(refs: { sourceId: string; trackId: string }[], groupId: string, mode: PlaybackMode, startTrack = 1): Promise<NowPlaying> {
    if (refs.length === 0) throw new Error("No tracks to play");
    return this.enqueueTrackRefs(refs, groupId, mode, true, startTrack);
  }

  private async enqueueTrackRefs(refs: { sourceId: string; trackId: string }[], groupId: string, mode: PlaybackMode, autoplay = true, startTrack = 1): Promise<NowPlaying> {
    if (refs.length === 0) throw new Error("trackIds must be non-empty");
    const group = await this.requireGroup(groupId);
    const coordinator = await this.requireZone(group.coordinatorId);
    // A replace starts at startTrack; next/append play the new tracks from their first.
    const firstToPlay = mode === "replace" ? Math.min(Math.max(1, Math.trunc(startTrack)), refs.length) - 1 : 0;
    const queueItems = await this.queueItemsFor(refs, coordinator, firstToPlay);

    let replaced: { items: { sourceId: string; trackId: string }[]; startTrack: number } | undefined;
    let tracksAdded = 0;
    if (mode === "replace") {
      // About to wipe the queue — give a listener the chance to archive it first.
      replaced = await this.archiveQueueBeforeReplace(groupId, coordinator.uuid, coordinator.ipAddress);
      await callSoap(coordinator.ipAddress, "AVTransport", "RemoveAllTracksFromQueue", { InstanceID: 0 });
      for (const item of queueItems) {
        const added = await callSoap(coordinator.ipAddress, "AVTransport", "AddURIToQueue", {
          InstanceID: 0,
          EnqueuedURI: item.uri,
          EnqueuedURIMetaData: item.metadata,
          DesiredFirstTrackNumberEnqueued: 0,
          EnqueueAsNext: 0
        }, ENQUEUE_TIMEOUT_MS);
        // A container (a whole Spotify album or playlist) adds all its tracks at once.
        tracksAdded += Math.max(1, Number.parseInt(added.NumTracksAdded ?? "1", 10) || 1);
      }
      await callSoap(coordinator.ipAddress, "AVTransport", "SetAVTransportURI", {
        InstanceID: 0,
        CurrentURI: `x-rincon-queue:${coordinator.uuid}#0`,
        CurrentURIMetaData: ""
      });
      // Resume support: begin at `startTrack` (clamped to the queue) instead of track 1.
      const firstTrack = Math.min(Math.max(1, Math.trunc(startTrack)), queueItems.length);
      await callSoap(coordinator.ipAddress, "AVTransport", "Seek", { InstanceID: 0, Unit: "TRACK_NR", Target: String(firstTrack) });
      // Skip Play when the caller wants to inherit the prior transport state —
      // e.g. switching radio presets while paused shouldn't start playback.
      if (autoplay) await callSoap(coordinator.ipAddress, "AVTransport", "Play", { InstanceID: 0, Speed: 1 });
    } else if (mode === "next") {
      // EnqueueAsNext=1 alone isn't reliable on Sonos S1 — it can append. Read
      // the current track number and insert explicitly at currentTrack+1.
      const position = await callSoap(coordinator.ipAddress, "AVTransport", "GetPositionInfo", { InstanceID: 0 });
      const currentTrack = Number.parseInt(position.Track ?? "0", 10);
      let insertAt = Number.isFinite(currentTrack) && currentTrack > 0 ? currentTrack + 1 : 1;
      // Walk in order; each successive insert goes right after the previous one
      // so the selected set lands contiguous after the currently playing track.
      for (const item of queueItems) {
        const added = await callSoap(coordinator.ipAddress, "AVTransport", "AddURIToQueue", {
          InstanceID: 0,
          EnqueuedURI: item.uri,
          EnqueuedURIMetaData: item.metadata,
          DesiredFirstTrackNumberEnqueued: insertAt,
          EnqueueAsNext: 1
        }, ENQUEUE_TIMEOUT_MS);
        // A container (a whole Spotify album or playlist) adds all its tracks at once.
        insertAt += Math.max(1, Number.parseInt(added.NumTracksAdded ?? "1", 10) || 1);
      }
    } else {
      await this.appendQueueItems(coordinator.ipAddress, queueItems);
    }

    this.onEnqueue?.({ groupId, mode, singleTrack: mode === "replace" && tracksAdded === 1 ? refs[0] : undefined, replaced });
    return this.nowPlaying(groupId);
  }

  /** Where the room is in its queue, when the queue is what it plays (not a stream, Spotify Connect, …). */
  async queuePosition(groupId: string): Promise<{ track: number; tracks: number } | undefined> {
    const group = await this.requireGroup(groupId);
    const coordinator = await this.requireZone(group.coordinatorId);
    const [media, position] = await Promise.all([
      callSoap(coordinator.ipAddress, "AVTransport", "GetMediaInfo", { InstanceID: 0 }),
      callSoap(coordinator.ipAddress, "AVTransport", "GetPositionInfo", { InstanceID: 0 })
    ]);
    if (programOfUri(media.CurrentURI ?? "") !== "queue") return undefined;
    const track = numericPosition(position.Track);
    const tracks = Number.parseInt(media.NrTracks ?? "0", 10);
    if (!track || !Number.isFinite(tracks) || tracks < track) return undefined;
    return { track, tracks };
  }

  /**
   * Keeps the song playing and puts `refs` after it, in place of the rest of the queue
   * (a song radio from the song playing now). The queue is archived first, like a replace.
   */
  async replaceUpcoming(groupId: string, refs: { sourceId: string; trackId: string }[]): Promise<NowPlaying> {
    if (refs.length === 0) throw new Error("No tracks to play");
    let position = await this.queuePosition(groupId);
    if (!position) return this.enqueueTrackRefs(refs, groupId, "replace");
    const group = await this.requireGroup(groupId);
    const coordinator = await this.requireZone(group.coordinatorId);
    // Look the songs up before anything leaves the queue, so a failed lookup changes nothing.
    const queueItems = await this.queueItemsFor(refs, coordinator);
    // "After the song" means in the real order, so the shuffle goes off, and stays off:
    // back on, it would mix the songs played before this one in with the radio.
    if (await this.unshuffle(coordinator.ipAddress)) {
      position = await this.queuePosition(groupId);
      if (!position) return this.enqueueTrackRefs(refs, groupId, "replace");
    }
    await this.archiveQueueBeforeReplace(groupId, coordinator.uuid, coordinator.ipAddress);
    const after = position.tracks - position.track;
    if (after > 0) {
      await callSoap(coordinator.ipAddress, "AVTransport", "RemoveTrackRangeFromQueue", {
        InstanceID: 0,
        UpdateID: 0,
        StartingIndex: position.track + 1,
        NumberOfTracks: after
      });
    }
    await this.appendQueueItems(coordinator.ipAddress, queueItems);
    this.onEnqueue?.({ groupId, mode: "end" });
    return this.nowPlaying(groupId);
  }

  private async appendQueueItems(ip: string, queueItems: { uri: string; metadata: string }[]): Promise<void> {
    for (const item of queueItems) {
      await callSoap(ip, "AVTransport", "AddURIToQueue", {
        InstanceID: 0,
        EnqueuedURI: item.uri,
        EnqueuedURIMetaData: item.metadata,
        DesiredFirstTrackNumberEnqueued: 0,
        EnqueueAsNext: 0
      }, ENQUEUE_TIMEOUT_MS);
    }
  }

  /** What Sonos queues for each track: a URI and its DIDL metadata. */
  private async queueItemsFor(refs: { sourceId: string; trackId: string }[], coordinator: SonosZone, firstToPlay = 0): Promise<{ uri: string; metadata: string }[]> {
    // Every queued URI goes through the proxy or SMAPI (or is a Spotify URI, which comes
    // back either way), so most tracks need only their metadata here. The next few get
    // their stream found now, so they start at once and a dead one fails the enqueue.
    const resolveNow = (index: number) => index >= firstToPlay && index < firstToPlay + RESOLVE_AHEAD;
    const tracks = await Promise.all(refs.map((ref, index) => fetchTrack(ref.sourceId, ref.trackId, resolveNow(index) ? {} : { stream: false }).catch((error: unknown): SourceTrackInfo => {
      // A Spotify URI plays through Sonos's own Spotify link, so it still plays when the
      // source can't describe it (signed out, Web API down): Sonos fills in the metadata.
      if (ref.sourceId === SPOTIFY_SOURCE_ID && isSpotifyUri(ref.trackId)) {
        return { id: ref.trackId, title: "", url: ref.trackId };
      }
      throw error;
    })));
    tracks.forEach((track, index) => {
      if (track.title) this.smapiTrackMeta.set(`${refs[index].sourceId}\n${refs[index].trackId}`, track);
    });
    const spotify = tracks.some((track) => isSpotifyUri(track.url)) ? await this.spotifyPlaybackAccount() : undefined;
    const bridgeHost = this.publicHost();
    if (!bridgeHost) throw new Error("Could not determine bridge LAN IP for stream proxy");
    // S1 firmware drops DIDL metadata on plain-http audio/mp4 URIs, so SMAPI
    // sources (YT Music) must go out as x-sonos-http:…sid= there — which only
    // resolves once the service is registered via the speaker's customsd page.
    // S2 firmware (a) honors buildDidl's metadata on plain http — verified on
    // 86.2: title/artist/album/art all stick — and (b) returns 403 for customsd,
    // so on S2 we route those sources through the stream proxy like every other
    // source: full metadata in Now Playing, and no registration required.
    const coordinatorIsS2 = coordinator.swGen === 2;
    const bridgeBase = `http://${bridgeHost}:${this.config.port}`;
    const queueItems = tracks.map((rawTrack, index) => {
      if (spotify && isSpotifyUri(rawTrack.url)) return spotifyQueueItem(rawTrack, spotify);
      const ref = refs[index];
      const track = { ...rawTrack, albumArtUri: speakerArtUrl(rawTrack.albumArtUri, bridgeBase) };
      const ext = extensionForMime(track.mimeType);
      const titleSlug = urlSafeSlug(track.title);
      const proxyUrl = `${bridgeBase}/api/stream/${encodeURIComponent(ref.sourceId)}/${encodeURIComponent(ref.trackId)}/${titleSlug}${ext}`;
      // For sources registered as a Sonos SMAPI custom service (sid 240 by
      // default), use an x-sonos-http URI so Sonos calls our SMAPI endpoint
      // for the actual URL + metadata. Required for non-mp3 streams
      // (audio/mp4) where S1 ignores DIDL on plain http URIs.
      const smapi = SMAPI_SOURCE_INFO[ref.sourceId];
      if (smapi && !coordinatorIsS2) {
        // sid here is the raw sid in the URI; serviceTokenMagic (sid*256) is
        // what goes into the <desc> SA_RINCON binding, not the URI sid.
        const smapiUri = `x-sonos-http:${encodeURIComponent(ref.trackId)}${ext}?sid=${smapi.sid}&flags=8224&sn=${smapi.sn}`;
        const metadata = buildSmapiDidl({
          ...track,
          id: ref.trackId,
          url: smapiUri
        }, smapi);
        return { uri: smapiUri, metadata };
      }
      const proxiedTrack: SourceTrackInfo = { ...track, url: proxyUrl };
      return { uri: proxyUrl, metadata: buildDidl(proxiedTrack) };
    });
    return queueItems;
  }

  /**
   * Move what the group plays from Spotify onto another Spotify login: Spotify radio is
   * tuned again on it, and every Spotify song in the queue is queued again on it, from
   * the same song and second. Other songs in the queue stay as they are. Returns how
   * many entries moved (0 when nothing played from Spotify, or it was on that login).
   */
  async moveSpotifyToAccount(groupId: string, account: Pick<SonosSpotifyAccount, "sid" | "sn" | "token">): Promise<{ moved: number; nowPlaying: NowPlaying }> {
    const group = await this.requireGroup(groupId);
    const coordinator = await this.requireZone(group.coordinatorId);
    const ip = coordinator.ipAddress;
    const moved = await this.guardSoap(coordinator.uuid, async () => {
      const [media, transport] = await Promise.all([
        callSoap(ip, "AVTransport", "GetMediaInfo", { InstanceID: 0 }),
        callSoap(ip, "AVTransport", "GetTransportInfo", { InstanceID: 0 })
      ]);
      const playing = normalizePlaybackState(transport.CurrentTransportState) === "PLAYING";
      const current = media.CurrentURI ?? "";

      // Spotify radio, which the transport plays directly: tune it again.
      if (isSonosSpotifyUri(current)) {
        const on = spotifyAccountOfUri(current);
        if (on?.sid === account.sid && on.sn === account.sn) return 0;
        await callSoap(ip, "AVTransport", "SetAVTransportURI", {
          InstanceID: 0,
          CurrentURI: withSpotifyAccount(current, account),
          CurrentURIMetaData: withSpotifyToken(media.CurrentURIMetaData ?? "", account.token)
        });
        if (playing) await callSoap(ip, "AVTransport", "Play", { InstanceID: 0, Speed: 1 });
        return 1;
      }
      // Spotify Connect, the TV, line-in: not MiSonos's to move.
      if (programOfUri(current) !== "queue") return 0;

      const songsToMove = (items: QueuedItem[]) => items.filter((item) => {
        if (!isSonosSpotifyUri(item.uri)) return false;
        const on = spotifyAccountOfUri(item.uri);
        return !(on?.sid === account.sid && on.sn === account.sn);
      }).length;
      let items = await this.queuedItems(ip);
      if (songsToMove(items) === 0) return 0;

      // The copy goes after the queue in its real order, so the shuffle is off while it moves.
      const shuffled = await this.unshuffle(ip);
      try {
        if (shuffled) items = await this.queuedItems(ip);
        const toMove = songsToMove(items);
        const entries = items.map((item) => queuedItemOnAccount(item, account));
        const position = await callSoap(ip, "AVTransport", "GetPositionInfo", { InstanceID: 0 });
        const count = items.length;
        // Find the song by its URI too, in case the number still counts in the shuffled order.
        const reported = numericPosition(position.Track) ?? 1;
        const found = items[reported - 1]?.uri === position.TrackURI ? reported : items.findIndex((item) => item.uri === position.TrackURI) + 1;
        const track = Math.min(Math.max(1, found || reported), count);
        const at = usableSeekTime(position.RelTime);
        const seekTime = async () => {
          if (at) await callSoap(ip, "AVTransport", "Seek", { InstanceID: 0, Unit: "REL_TIME", Target: at }).catch(() => undefined);
        };
        if (count * 2 <= QUEUE_MAX) {
          // Without a gap: queue the moved copy after the queue, go on from the same song
          // in it, then drop the old entries in front of it.
          await this.addQueueEntries(ip, entries);
          await callSoap(ip, "AVTransport", "Seek", { InstanceID: 0, Unit: "TRACK_NR", Target: String(count + track) });
          await seekTime();
          if (playing) await callSoap(ip, "AVTransport", "Play", { InstanceID: 0, Speed: 1 });
          await callSoap(ip, "AVTransport", "RemoveTrackRangeFromQueue", { InstanceID: 0, UpdateID: 0, StartingIndex: 1, NumberOfTracks: count });
        } else {
          await callSoap(ip, "AVTransport", "RemoveAllTracksFromQueue", { InstanceID: 0 });
          await this.addQueueEntries(ip, entries);
          await callSoap(ip, "AVTransport", "SetAVTransportURI", { InstanceID: 0, CurrentURI: `x-rincon-queue:${coordinator.uuid}#0`, CurrentURIMetaData: "" });
          await callSoap(ip, "AVTransport", "Seek", { InstanceID: 0, Unit: "TRACK_NR", Target: String(track) });
          await seekTime();
          if (playing) await callSoap(ip, "AVTransport", "Play", { InstanceID: 0, Speed: 1 });
        }
        return toMove;
      } finally {
        // Back on, it keeps the song playing and shuffles the rest anew. It waits until the
        // song has started: a real speaker once lost the song and stopped around here.
        if (shuffled) {
          await this.untilStarted(ip);
          await callSoap(ip, "AVTransport", "SetPlayMode", { InstanceID: 0, NewPlayMode: shuffled }).catch(() => undefined);
        }
      }
    });
    return { moved, nowPlaying: await this.nowPlayingSettled(groupId) };
  }

  /** Spotify radio for an artist on the group, through a Spotify login. The queue stays as it is. */
  async playSpotifyArtistRadio(groupId: string, artist: { id: string; name: string }, account?: Pick<SonosSpotifyAccount, "sid" | "sn" | "token">): Promise<NowPlaying> {
    const group = await this.requireGroup(groupId);
    const coordinator = await this.requireZone(group.coordinatorId);
    const login = account ?? await this.spotifyPlaybackAccount();
    const { uri, metadata } = spotifyArtistRadioItem(artist, login);
    await this.guardSoap(coordinator.uuid, async () => {
      await callSoap(coordinator.ipAddress, "AVTransport", "SetAVTransportURI", { InstanceID: 0, CurrentURI: uri, CurrentURIMetaData: metadata });
      await callSoap(coordinator.ipAddress, "AVTransport", "Play", { InstanceID: 0, Speed: 1 });
    });
    return this.nowPlayingSettled(groupId);
  }

  /** The household's Spotify login a URI plays on, with its token. */
  async spotifyAccountForUri(uri: string | undefined): Promise<Pick<SonosSpotifyAccount, "sid" | "sn" | "token"> | undefined> {
    const on = spotifyAccountOfUri(uri);
    if (!on) return undefined;
    const known = (await this.spotifyAccounts().catch(() => [])).find((account) => account.sid === on.sid && account.sn === on.sn);
    return known ? { sid: known.sid, sn: known.sn, token: known.token } : undefined;
  }

  // The whole queue as ContentDirectory lists it, page by page.
  private async queuedItems(ip: string): Promise<QueuedItem[]> {
    const items: QueuedItem[] = [];
    for (let start = 0; start < QUEUE_MAX; start += 100) {
      const response = await callSoap(ip, "ContentDirectory", "Browse", {
        ObjectID: "Q:0",
        BrowseFlag: "BrowseDirectChildren",
        Filter: "*",
        StartingIndex: start,
        RequestedCount: 100,
        SortCriteria: ""
      });
      const blocks = allTagBlocks(response.Result ?? "", "item");
      const parsed = parseDidlItems(response.Result, `http://${ip}:1400`);
      blocks.forEach((xml, index) => {
        const item = parsed[index];
        items.push({ uri: item?.uri ?? tagText(xml, "res") ?? "", xml, title: item?.title ?? "", artist: item?.artist, album: item?.album, albumArtUri: item?.albumArtUri });
      });
      const total = Number.parseInt(response.TotalMatches ?? "0", 10);
      if (blocks.length === 0 || items.length >= total) break;
    }
    return items;
  }

  // Append entries to the queue, 16 per call; one by one if the speaker won't take several.
  /**
   * Turns the shuffle off, if it's on, and returns the play mode to set back afterwards.
   * Sonos lists a shuffled queue, seeks in it and removes from it in the shuffled order,
   * but adds songs to the end of the real one (and somewhere in the middle of the
   * shuffled one), so anything that counts queue positions works with the shuffle off.
   * Turning it off keeps the song playing, at its place in the real order.
   */
  private async unshuffle(ip: string): Promise<string | undefined> {
    const settings = await callSoap(ip, "AVTransport", "GetTransportSettings", { InstanceID: 0 });
    const { repeat, shuffle } = parsePlayMode(settings.PlayMode);
    if (!shuffle) return undefined;
    await callSoap(ip, "AVTransport", "SetPlayMode", { InstanceID: 0, NewPlayMode: toPlayMode(repeat, false) });
    return settings.PlayMode;
  }

  /** Waits, up to a few seconds, while the speaker is still starting a song (TRANSITIONING). */
  private async untilStarted(ip: string): Promise<void> {
    for (let waited = 0; waited < 6000; waited += 300) {
      const transport = await callSoap(ip, "AVTransport", "GetTransportInfo", { InstanceID: 0 }).catch(() => undefined);
      if (transport?.CurrentTransportState !== "TRANSITIONING") return;
      await sleep(300);
    }
  }

  private async addQueueEntries(ip: string, entries: { uri: string; metadata: string }[]): Promise<void> {
    for (let start = 0; start < entries.length; start += ADD_MULTIPLE_MAX) {
      const chunk = entries.slice(start, start + ADD_MULTIPLE_MAX);
      try {
        await callSoap(ip, "AVTransport", "AddMultipleURIsToQueue", {
          InstanceID: 0,
          UpdateID: 0,
          NumberOfURIs: chunk.length,
          EnqueuedURIs: chunk.map((entry) => entry.uri).join(" "),
          EnqueuedURIsMetaData: chunk.map((entry) => entry.metadata).join(" "),
          ContainerURI: "",
          ContainerMetaData: "",
          DesiredFirstTrackNumberEnqueued: 0,
          EnqueueAsNext: 0
        }, ENQUEUE_TIMEOUT_MS);
      } catch (error) {
        if (!(error instanceof SonosSoapError)) throw error;
        for (const entry of chunk) {
          await callSoap(ip, "AVTransport", "AddURIToQueue", {
            InstanceID: 0,
            EnqueuedURI: entry.uri,
            EnqueuedURIMetaData: entry.metadata,
            DesiredFirstTrackNumberEnqueued: 0,
            EnqueueAsNext: 0
          }, ENQUEUE_TIMEOUT_MS);
        }
      }
    }
  }

  /** Parse the current queue back into source track refs (for "save queue as playlist"). */
  async queueTrackRefs(groupId: string): Promise<{ items: Array<{ sourceId: string; trackId: string; title: string; artist: string | null; album: string | null }>; skipped: number }> {
    const queue = await this.queue(groupId);
    const items: Array<{ sourceId: string; trackId: string; title: string; artist: string | null; album: string | null }> = [];
    let skipped = 0;
    for (const entry of queue) {
      const ref = this.queueUriToRef(entry.uri);
      if (!ref) {
        skipped++;
        continue;
      }
      items.push({
        sourceId: ref.sourceId,
        trackId: ref.trackId,
        title: entry.title,
        artist: entry.artist ?? null,
        album: entry.album ?? null
      });
    }
    return { items, skipped };
  }

  /** Public wrapper for callers (e.g. resume capture) that need the source ref of a now-playing URI. */
  refFromQueueUri(uri: string | undefined): { sourceId: string; trackId: string } | undefined {
    return this.queueUriToRef(uri);
  }

  /** The source track a room is playing, also when only its metadata names it (Spotify Connect). */
  refFromNowPlaying(nowPlaying: Pick<NowPlaying, "uri" | "songUri">): { sourceId: string; trackId: string } | undefined {
    return this.queueUriToRef(nowPlaying.uri) ?? this.queueUriToRef(nowPlaying.songUri);
  }

  /**
   * Snapshot the current queue and hand it to `onQueueArchive` before a replace wipes
   * it. Only multi-track queues are archived (a lone live radio stream isn't worth
   * keeping, and naturally excludes empty/line-in/TV sources, which aren't queue-based).
   * Returns the archived queue. Best-effort: never throws — archiving must not block or
   * fail playback.
   */
  private async archiveQueueBeforeReplace(groupId: string, coordinatorUuid: string, coordinatorIp: string): Promise<{ items: { sourceId: string; trackId: string }[]; startTrack: number } | undefined> {
    if (!this.onQueueArchive && !this.onEnqueue) return undefined;
    try {
      const snapshot = await this.queueTrackRefs(groupId);
      if (snapshot.items.length < 2) return undefined;
      const position = await callSoap(coordinatorIp, "AVTransport", "GetPositionInfo", { InstanceID: 0 });
      const startTrack = numericPosition(position.Track) ?? 1;
      await this.onQueueArchive?.({ coordinatorUuid, items: snapshot.items, startTrack });
      return { items: snapshot.items, startTrack };
    } catch (error) {
      console.warn(`[bridge] queue archive skipped: ${error instanceof Error ? error.message : String(error)}`);
      return undefined;
    }
  }

  /** Recover {sourceId, trackId} from a queue item URI (SMAPI x-sonos-http, Sonos Spotify or our stream-proxy URL). */
  private queueUriToRef(uri: string | undefined): { sourceId: string; trackId: string } | undefined {
    if (!uri) return undefined;
    const smapi = parseSmapiUri(uri);
    if (smapi) return smapi;
    const spotifyTrack = spotifyTrackFromSonosUri(uri);
    if (spotifyTrack) return { sourceId: SPOTIFY_SOURCE_ID, trackId: spotifyTrack };
    let pathname = uri;
    if (/^https?:\/\//i.test(uri)) {
      try {
        pathname = new URL(uri).pathname;
      } catch {
        return undefined;
      }
    }
    const match = pathname.match(/^\/api\/stream\/([^/]+)\/([^/]+?)(?:\.[A-Za-z0-9]{2,5})?(?:\/[^/]+)?$/);
    if (!match) return undefined;
    return { sourceId: decodeURIComponent(match[1]), trackId: decodeURIComponent(match[2]) };
  }

  listCustomServicePresets(): CustomServicePresetView[] {
    return listPresets();
  }

  async registerCustomServiceOnZone(options: {
    presetId: string;
    zoneId: string;
    hostOverride?: string;
    uriOverride?: string;
    secureUri?: string;
  }): Promise<RegisterCustomServiceResult> {
    const preset = getPreset(options.presetId);
    if (!preset) throw new Error(`Unknown preset: ${options.presetId}`);
    const zone = await this.requireZone(options.zoneId);
    // S2 firmware removed the customsd page (returns 403), so on-speaker
    // registration isn't possible there — and isn't needed: MiSonos streams
    // these sources directly with full metadata. Short-circuit with a clear
    // result instead of POSTing into a guaranteed 403.
    if (zone.swGen === 2) {
      return {
        status: 0,
        body: "S2 firmware has no customsd page, so on-speaker registration isn't available. MiSonos plays this source directly with full metadata — no registration needed.",
        attemptedUri: options.uriOverride ?? "",
        speakerIp: zone.ipAddress,
        registrationUnavailable: true
      };
    }
    const host = options.hostOverride ?? detectLanIp();
    if (!options.uriOverride && !host) throw new Error("Could not detect LAN IP; provide uri override");
    const uri = options.uriOverride ?? buildServiceUri(preset, host as string);
    // Use the preset's own slot id so services don't clobber each other on sid 240.
    return registerCustomService({ speakerIp: zone.ipAddress, preset, uri, secureUri: options.secureUri, sid: String(preset.sid) });
  }

  async listDevices(): Promise<SonosDeviceInfo[]> {
    await this.snapshot();
    // Every speaker, hidden members of a bonded room included (the second half of a
    // stereo pair, a Sub, surrounds), filed under that room after its main speaker.
    const entries = await Promise.all([...this.zones.values()].map(async (zone) => {
      const info = await fetchDeviceInfo(zone);
      const room = zone.bondedTo ? this.zones.get(zone.bondedTo) : undefined;
      return { info: room ? { ...info, roomName: room.name } : info, visible: zone.visible };
    }));
    return entries
      .sort((a, b) =>
        a.info.roomName.localeCompare(b.info.roomName) ||
        Number(b.visible) - Number(a.visible) ||
        a.info.zoneName.localeCompare(b.info.zoneName))
      .map((entry) => entry.info);
  }

  async browseContainer(options: {
    objectId: string;
    startingIndex?: number;
    requestedCount?: number;
    filter?: string;
    sortCriteria?: string;
  }): Promise<{ raw: string; items: QueueItem[]; numberReturned?: string; totalMatches?: string }> {
    const seed = await this.firstVisibleZone();
    const response = await callSoap(seed.ipAddress, "ContentDirectory", "Browse", {
      ObjectID: options.objectId,
      BrowseFlag: "BrowseDirectChildren",
      Filter: options.filter ?? "*",
      StartingIndex: options.startingIndex ?? 0,
      RequestedCount: options.requestedCount ?? 25,
      SortCriteria: options.sortCriteria ?? ""
    });
    return {
      raw: response.Result ?? "",
      items: parseDidlItems(response.Result, `http://${seed.ipAddress}:1400`),
      numberReturned: response.NumberReturned,
      totalMatches: response.TotalMatches
    };
  }

  async searchContainer(options: {
    containerId: string;
    searchCriteria: string;
    startingIndex?: number;
    requestedCount?: number;
    filter?: string;
    sortCriteria?: string;
  }): Promise<{ raw: string; items: QueueItem[]; numberReturned?: string; totalMatches?: string }> {
    const seed = await this.firstVisibleZone();
    const response = await callSoap(seed.ipAddress, "ContentDirectory", "Search", {
      ContainerID: options.containerId,
      SearchCriteria: options.searchCriteria,
      Filter: options.filter ?? "*",
      StartingIndex: options.startingIndex ?? 0,
      RequestedCount: options.requestedCount ?? 25,
      SortCriteria: options.sortCriteria ?? ""
    });
    return {
      raw: response.Result ?? "",
      items: parseDidlItems(response.Result, `http://${seed.ipAddress}:1400`),
      numberReturned: response.NumberReturned,
      totalMatches: response.TotalMatches
    };
  }

  private async firstGroup(): Promise<SonosGroup> {
    await this.snapshot();
    const group = [...this.groups.values()][0];
    if (!group) throw new Error("No reachable Sonos group");
    return group;
  }

  private async firstVisibleZone(): Promise<SonosZone> {
    await this.snapshot();
    const zone = [...this.zones.values()].find((candidate) => candidate.visible);
    if (!zone) throw new Error("No reachable Sonos zone");
    return zone;
  }

  // --- Alarms (AlarmClock; household-wide — call any reachable speaker) ---

  async listAlarms(): Promise<Alarm[]> {
    const seed = await this.firstVisibleZone();
    return this.guardSoap(seed.uuid, async () => {
      const result = await callSoap(seed.ipAddress, "AlarmClock", "ListAlarms");
      const roomNames = new Map([...this.zones.values()].map((zone) => [zone.uuid, zone.name]));
      return parseAlarmList(result.CurrentAlarmList ?? "", roomNames).sort((a, b) => a.startTime.localeCompare(b.startTime));
    });
  }

  async createAlarm(input: AlarmInput): Promise<Alarm[]> {
    const seed = await this.firstVisibleZone();
    const programUri = programUriFor(input.program, input.roomUuid, input.programUri);
    await callSoap(seed.ipAddress, "AlarmClock", "CreateAlarm", {
      StartLocalTime: normalizeClock(input.startTime),
      Duration: formatClock(input.durationSeconds ?? 7200),
      Recurrence: encodeRecurrence(input.recurrence),
      Enabled: input.enabled ? 1 : 0,
      RoomUUID: input.roomUuid,
      ProgramURI: programUri,
      ProgramMetaData: input.programMetaData ?? "",
      PlayMode: input.playMode ?? "NORMAL",
      Volume: clampVolume(input.volume),
      IncludeLinkedZones: input.includeLinkedZones ? 1 : 0
    });
    return this.listAlarms();
  }

  async updateAlarm(id: string, input: AlarmInput): Promise<Alarm[]> {
    const existing = (await this.listAlarms()).find((alarm) => alarm.id === id);
    if (!existing) throw new Error(`Unknown alarm: ${id}`);
    const roomUuid = input.roomUuid || existing.roomUuid;
    // Preserve the program (URI + metadata) whenever the label is unchanged — covers
    // Sonos-app alarms whose "other" content MiSonos can't author.
    const programUri = input.program === existing.program
      ? existing.programUri
      : programUriFor(input.program, roomUuid, input.programUri ?? existing.programUri);
    const programMetaData = programUri === existing.programUri ? existing.programMetaData : (input.programMetaData ?? "");
    const seed = await this.firstVisibleZone();
    await callSoap(seed.ipAddress, "AlarmClock", "UpdateAlarm", {
      ID: id,
      StartLocalTime: normalizeClock(input.startTime),
      Duration: formatClock(input.durationSeconds ?? existing.durationSeconds),
      Recurrence: encodeRecurrence(input.recurrence),
      Enabled: input.enabled ? 1 : 0,
      RoomUUID: roomUuid,
      ProgramURI: programUri,
      ProgramMetaData: programMetaData,
      PlayMode: input.playMode ?? existing.playMode,
      Volume: clampVolume(input.volume),
      IncludeLinkedZones: input.includeLinkedZones ? 1 : 0
    });
    return this.listAlarms();
  }

  async deleteAlarm(id: string): Promise<Alarm[]> {
    const seed = await this.firstVisibleZone();
    await callSoap(seed.ipAddress, "AlarmClock", "DestroyAlarm", { ID: id });
    return this.listAlarms();
  }

  private async scanTrack(sourceId: string, trackId: string | undefined): Promise<SourceTrackInfo> {
    if (trackId) return fetchTrack(sourceId, trackId);
    return {
      id: "misonos-smapi-sn-scan",
      title: "MiSonos SMAPI SN Scan",
      artist: "MiSonos",
      album: "Diagnostics",
      url: "",
      mimeType: "audio/mp4"
    };
  }

  private async trySoap(
    ipAddress: string,
    serviceType: ServiceType,
    action: string,
    args: Record<string, unknown> = {}
  ): Promise<SmapiSoapAttempt> {
    try {
      await callSoap(ipAddress, serviceType, action, args);
      return { ok: true };
    } catch (error) {
      if (error instanceof SonosSoapError) {
        return { ok: false, status: error.status, faultCode: error.faultCode, message: error.message };
      }
      return { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
  }

  // Every speaker knows the whole household's layout, so ask them in turn until one
  // answers: one speaker that can't be reached mustn't split every group into its rooms.
  private async refreshTopology(seeds: SonosZone[]): Promise<void> {
    if (seeds.length === 0) {
      this.groups = new Map();
      return;
    }
    for (const seed of seeds.slice(0, TOPOLOGY_SEEDS)) {
      let response: Record<string, string>;
      try {
        response = await callSoap(seed.ipAddress, "ZoneGroupTopology", "GetZoneGroupState");
      } catch {
        continue;
      }
      const topology = parseZoneGroupState(response.ZoneGroupState);
      if (topology.zones.length === 0 && (response.ZoneGroupState ?? "").trim().length > 0) {
        // A non-empty topology that parses to nothing means we can't read this layout,
        // not that the household is empty. Keep whatever discovery already found rather
        // than wiping it — an empty zone list is indistinguishable from a network failure.
        console.warn("[bridge] ZoneGroupState parsed to zero zones; falling back to solo groups");
        this.groups = soloGroupsFor(this.zones);
        return;
      }
      this.zones = new Map(topology.zones.map((zone) => [zone.uuid, zone]));
      this.groups = new Map(topology.groups.map((group) => [group.id, group]));
      return;
    }
    this.groups = soloGroupsFor(this.zones);
  }

  async nowPlayingSettled(groupId: string): Promise<NowPlaying> {
    let latest = await this.nowPlaying(groupId);
    for (let attempt = 0; attempt < 4 && latest.state === "TRANSITIONING"; attempt += 1) {
      await sleep(650);
      latest = await this.nowPlaying(groupId);
    }
    return latest;
  }

  private async requireGroup(groupId: string): Promise<SonosGroup> {
    await this.snapshot();
    const group = this.groups.get(groupId);
    if (!group) throw new Error(`Unknown Sonos group: ${groupId}`);
    return group;
  }

  private async requireZone(zoneId: string): Promise<SonosZone> {
    await this.snapshot();
    const zone = this.zones.get(zoneId) ?? [...this.zones.values()].find((candidate) => candidate.ipAddress === zoneId);
    if (!zone) throw new Error(`Unknown Sonos zone: ${zoneId}`);
    return zone;
  }
}

// A group's rooms by name, the way the app lists them: "Office + Living Room".
function roomsOf(group: SonosGroup): string {
  const visible = group.zones.filter((zone) => zone.visible);
  return (visible.length > 0 ? visible : group.zones).map((zone) => zone.name).join(" + ") || group.coordinatorName;
}

// When the real topology is unreadable, every discovered zone becomes its own group so
// group-keyed operations still work. Derived from the zones we hold, so the two never drift.
function soloGroupsFor(zones: Map<string, SonosZone>): Map<string, SonosGroup> {
  return new Map(
    [...zones.values()].map((zone) => [
      zone.uuid,
      { id: zone.uuid, coordinatorId: zone.uuid, coordinatorName: zone.name, zones: [zone] }
    ])
  );
}

// Never surface a raw playback URI as a track title (happens when source metadata
// can't be resolved, e.g. an unavailable video). Show a friendly placeholder instead.
function cleanTrackTitle(value: string | undefined): string {
  if (!value) return "Nothing playing";
  if (/^(?:x-sonos-http|x-sonosapi-stream|x-rincon|https?):/i.test(value)) return "Unknown track";
  return value;
}

// A REL_TIME worth seeking back to: "0:03:12", not the start or "NOT_IMPLEMENTED".
function usableSeekTime(value: string | undefined): string | undefined {
  if (!value || !/^\d+:\d{2}:\d{2}$/.test(value)) return undefined;
  return /^0+:00:0[0-2]$/.test(value) ? undefined : value;
}

function normalizePlaybackState(value: string | undefined): PlaybackState {
  if (value === "PLAYING" || value === "PAUSED_PLAYBACK" || value === "STOPPED" || value === "TRANSITIONING" || value === "NO_MEDIA_PRESENT") {
    return value;
  }
  return "UNKNOWN";
}

// GetRemainingSleepTimerDuration returns "H:MM:SS" (or "" when off).
function parseSonosDuration(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const parts = value.split(":").map((part) => Number.parseInt(part, 10));
  if (parts.some((part) => Number.isNaN(part))) return undefined;
  let seconds = 0;
  for (const part of parts) seconds = seconds * 60 + part;
  return seconds > 0 ? seconds : undefined;
}

function formatSonosDuration(totalSeconds: number): string {
  const seconds = Math.max(0, Math.round(totalSeconds));
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  return `${h}:${m.toString().padStart(2, "0")}:${s.toString().padStart(2, "0")}`;
}

// --- Alarm helpers (pure; exported for unit tests) ---

export function encodeRecurrence(recurrence: AlarmRecurrence): string {
  if (recurrence === "once") return "ONCE";
  if (recurrence === "daily") return "DAILY";
  if (recurrence === "weekdays") return "WEEKDAYS";
  if (recurrence === "weekends") return "WEEKENDS";
  const days = [...new Set(recurrence.days)].filter((day) => day >= 0 && day <= 6).sort((a, b) => a - b);
  return days.length > 0 ? `ON_${days.join("")}` : "ONCE";
}

export function decodeRecurrence(value: string | undefined): AlarmRecurrence {
  switch (value) {
    case "DAILY": return "daily";
    case "WEEKDAYS": return "weekdays";
    case "WEEKENDS": return "weekends";
    case "ONCE": case "": case undefined: return "once";
  }
  if (value.startsWith("ON_")) {
    const days = [...value.slice(3)].map(Number).filter((day) => day >= 0 && day <= 6);
    return days.length > 0 ? { days } : "once";
  }
  return "once"; // unknown future value → safe display default
}

// AlarmClock wants strict HH:MM:SS (2-digit hours, unlike formatSonosDuration).
export function formatClock(totalSeconds: number): string {
  const seconds = Math.max(0, Math.round(totalSeconds));
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  return [h, m, s].map((part) => part.toString().padStart(2, "0")).join(":");
}

export function normalizeClock(value: string): string {
  const parts = value.split(":");
  while (parts.length < 3) parts.push("00");
  return parts.slice(0, 3).map((part) => (part || "0").padStart(2, "0")).join(":");
}

export function programOfUri(uri: string): AlarmProgram {
  if (uri === "x-rincon-buzzer:0") return "chime";
  if (/^x-rincon-queue:.+#0$/.test(uri)) return "queue";
  return "other";
}

function programUriFor(program: AlarmProgram, roomUuid: string, fallbackUri?: string): string {
  if (program === "chime") return "x-rincon-buzzer:0";
  if (program === "queue") return `x-rincon-queue:${roomUuid}#0`;
  if (fallbackUri) return fallbackUri;
  throw new Error("Custom alarm program requires an explicit programUri");
}

export function parseAlarmList(xml: string, roomNames: Map<string, string>): Alarm[] {
  return selfClosingTags(xml, "Alarm").map((block) => {
    const programUri = attrText(block, "ProgramURI") ?? "";
    const roomUuid = attrText(block, "RoomUUID") ?? "";
    return {
      id: attrText(block, "ID") ?? "",
      startTime: attrText(block, "StartTime") ?? "00:00:00",
      durationSeconds: parseSonosDuration(attrText(block, "Duration")) ?? 0,
      recurrence: decodeRecurrence(attrText(block, "Recurrence")),
      enabled: attrText(block, "Enabled") === "1",
      roomUuid,
      roomName: roomNames.get(roomUuid),
      program: programOfUri(programUri),
      programUri,
      programMetaData: attrText(block, "ProgramMetaData") ?? "",
      playMode: attrText(block, "PlayMode") ?? "NORMAL",
      volume: clampVolume(Number.parseInt(attrText(block, "Volume") ?? "0", 10)),
      includeLinkedZones: attrText(block, "IncludeLinkedZones") === "1"
    };
  });
}

// Sonos combines repeat + shuffle into a single AVTransport PlayMode string.
function parsePlayMode(value: string | undefined): { repeat: RepeatMode; shuffle: boolean } {
  switch (value) {
    case "REPEAT_ALL": return { repeat: "all", shuffle: false };
    case "REPEAT_ONE": return { repeat: "one", shuffle: false };
    case "SHUFFLE_NOREPEAT": return { repeat: "none", shuffle: true };
    case "SHUFFLE": return { repeat: "all", shuffle: true };
    case "SHUFFLE_REPEAT_ONE": return { repeat: "one", shuffle: true };
    default: return { repeat: "none", shuffle: false }; // NORMAL / unknown
  }
}

function toPlayMode(repeat: RepeatMode, shuffle: boolean): string {
  if (shuffle) {
    if (repeat === "all") return "SHUFFLE";
    if (repeat === "one") return "SHUFFLE_REPEAT_ONE";
    return "SHUFFLE_NOREPEAT";
  }
  if (repeat === "all") return "REPEAT_ALL";
  if (repeat === "one") return "REPEAT_ONE";
  return "NORMAL";
}

function numericPosition(value: string | undefined): number | undefined {
  const parsed = Number.parseInt(value ?? "", 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

function clampVolume(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, Math.round(value)));
}

function clampSubGain(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(-15, Math.min(15, Math.round(value)));
}

function clampEq(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(-10, Math.min(10, Math.round(value)));
}

function albumArtFromPosition(position: Record<string, string>, baseUrl: string): string | undefined {
  const uri = position.AlbumArtURI;
  if (!uri) return undefined;
  if (/^https?:\/\//i.test(uri)) return uri;
  return `${baseUrl}${uri.startsWith("/") ? "" : "/"}${uri}`;
}

// Rewrite an absolute art URL (often the Sonos speaker's LAN address) to a
// same-origin bridge path so remote clients that can't reach the speaker IP
// directly can still load it. Relative/already-proxied URLs pass through.
function proxyArtUri(uri: string | undefined): string | undefined {
  if (!uri) return undefined;
  if (!/^https?:\/\//i.test(uri)) return uri;
  return `/api/art?u=${encodeURIComponent(uri)}`;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

const CONNECTION_ERROR_CODES = new Set([
  "ECONNREFUSED",
  "ETIMEDOUT",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "ECONNRESET",
  "EAI_AGAIN",
  "ENOTFOUND"
]);

function looksLikeConnectionFailure(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (error.name === "AbortError" || error.name === "TimeoutError") return true;
  const message = error.message.toLowerCase();
  if (message.includes("aborted") || message.includes("timeout") || message.includes("network")) return true;
  for (const code of CONNECTION_ERROR_CODES) if (message.includes(code.toLowerCase())) return true;
  const cause = (error as { cause?: unknown }).cause;
  if (cause && typeof cause === "object" && cause !== null) {
    const code = (cause as { code?: string }).code;
    if (typeof code === "string" && CONNECTION_ERROR_CODES.has(code)) return true;
    const causeMessage = (cause as { message?: string }).message;
    if (typeof causeMessage === "string") {
      const lower = causeMessage.toLowerCase();
      if (lower.includes("timeout") || lower.includes("aborted")) return true;
    }
  }
  return false;
}

function buildDidl(track: SourceTrackInfo): string {
  const mime = track.mimeType ?? "audio/mpeg";
  // Sonos drops user-supplied metadata (falling back to URL basename) when the
  // protocolInfo doesn't carry DLNA streaming flags for non-MP3 mimes. Force
  // streaming + byte-seek hints regardless of mime so the title we pass sticks.
  const protocolInfo = `http-get:*:${escapeXml(mime)}:DLNA.ORG_OP=01;DLNA.ORG_CI=0;DLNA.ORG_FLAGS=01700000000000000000000000000000`;
  const durationAttr = typeof track.durationSeconds === "number" && track.durationSeconds > 0
    ? ` duration="${formatUpnpDuration(track.durationSeconds)}"`
    : "";
  // Element order matters for some DIDL parsers — keep title/creator first,
  // then res, then upnp:class. albumArtURI goes after class per spec.
  const inner =
    `<item id="${escapeXml(track.id)}" parentID="-1" restricted="true">` +
    `<dc:title>${escapeXml(track.title)}</dc:title>` +
    (track.artist ? `<dc:creator>${escapeXml(track.artist)}</dc:creator>` : "") +
    (track.artist ? `<upnp:artist>${escapeXml(track.artist)}</upnp:artist>` : "") +
    (track.album ? `<upnp:album>${escapeXml(track.album)}</upnp:album>` : "") +
    `<res protocolInfo="${protocolInfo}"${durationAttr}>${escapeXml(track.url)}</res>` +
    `<upnp:class>object.item.audioItem.musicTrack</upnp:class>` +
    (track.albumArtUri ? `<upnp:albumArtURI>${escapeXml(track.albumArtUri)}</upnp:albumArtURI>` : "") +
    `</item>`;
  return `<DIDL-Lite xmlns="urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:upnp="urn:schemas-upnp-org:metadata-1-0/upnp/">${inner}</DIDL-Lite>`;
}

interface SmapiSourceInfo {
  sid: number;
  sn: number;
  // The "cdudn" desc id Sonos uses to map a stream back to its music service.
  serviceTokenMagic: number;
  descMode?: "anonymous" | "token";
}

const SMAPI_SOURCE_INFO: Record<string, SmapiSourceInfo> = {
  // sid 255 is accepted by customsd ("Success!") but silently dropped — it
  // never appears in ListAvailableServices, so Play always fails with 701.
  // sids 240-253 register for real on S1 11.15.1. The desc magic must be
  // sid*256 (low byte 0); the sid*256+7 form is rejected at queue time (800).
  "youtube-music": {
    sid: Number.parseInt(process.env.MISONOS_YTM_SID ?? "240", 10),
    sn: Number.parseInt(process.env.MISONOS_YTM_SN ?? "0", 10),
    serviceTokenMagic: Number.parseInt(process.env.MISONOS_YTM_MAGIC ?? "61440", 10),
    descMode: "anonymous"
  }
};

function isSpotifyAccountChoice(value: unknown): value is { sid: number; sn: number; token?: string } {
  if (!value || typeof value !== "object") return false;
  const choice = value as { sid?: unknown; sn?: unknown; token?: unknown };
  return Number.isInteger(choice.sid) && Number.isInteger(choice.sn) && (choice.token === undefined || typeof choice.token === "string");
}

function parseSmapiUri(uri: string | undefined): { sourceId: string; trackId: string } | undefined {
  if (!uri) return undefined;
  const match = uri.match(/^(?:x-sonos-http|x-sonosapi-stream):([^?]+)\?(?:[^#]*&)?sid=(\d+)/);
  if (!match) return undefined;
  const sid = Number.parseInt(match[2], 10);
  const entry = Object.entries(SMAPI_SOURCE_INFO).find(([, info]) => info.sid === sid);
  if (!entry) return undefined;
  // Path is encodeURIComponent(trackId) plus an optional bare extension; the
  // track id itself never contains an unencoded dot.
  const trackId = decodeURIComponent(match[1].replace(/\.[A-Za-z0-9]{2,5}$/, ""));
  return { sourceId: entry[0], trackId };
}

function usableDuration(duration: string | undefined): string | undefined {
  if (!duration || duration === "0:00:00" || duration === "NOT_IMPLEMENTED") return undefined;
  return duration;
}

function formatDuration(seconds: number | undefined): string | undefined {
  if (!seconds || !Number.isFinite(seconds) || seconds <= 0) return undefined;
  const whole = Math.round(seconds);
  const h = Math.floor(whole / 3600);
  const m = Math.floor((whole % 3600) / 60);
  const s = whole % 60;
  return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function buildSmapiDidl(
  track: SourceTrackInfo & { id: string },
  smapi: SmapiSourceInfo,
  descMode: "anonymous" | "token" = smapi.descMode ?? "anonymous"
): string {
  // Anonymous-auth services usually use just "SA_RINCON{magic}_"; the
  // _X_#Svc...-0-Token suffix is the DeviceLink/AppLink form seen in captures.
  const desc = descMode === "token"
    ? `SA_RINCON${smapi.serviceTokenMagic}_X_#Svc${smapi.serviceTokenMagic}-0-Token`
    : `SA_RINCON${smapi.serviceTokenMagic}_`;
  // 00032020 marks a music-service track item; with it, the firmware resolves
  // display metadata (title/artist/art) via SMAPI getMediaMetadata.
  const itemId = `00032020${encodeURIComponent(track.id)}`;
  const inner =
    `<item id="${escapeXml(itemId)}" parentID="-1" restricted="true">` +
    `<dc:title>${escapeXml(track.title)}</dc:title>` +
    (track.artist ? `<dc:creator>${escapeXml(track.artist)}</dc:creator>` : "") +
    (track.album ? `<upnp:album>${escapeXml(track.album)}</upnp:album>` : "") +
    (track.albumArtUri ? `<upnp:albumArtURI>${escapeXml(track.albumArtUri)}</upnp:albumArtURI>` : "") +
    `<upnp:class>object.item.audioItem.musicTrack</upnp:class>` +
    `<desc id="cdudn" nameSpace="urn:schemas-rinconnetworks-com:metadata-1-0/">${escapeXml(desc)}</desc>` +
    `</item>`;
  return `<DIDL-Lite xmlns="urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:upnp="urn:schemas-upnp-org:metadata-1-0/upnp/" xmlns:r="urn:schemas-rinconnetworks-com:metadata-1-0/">${inner}</DIDL-Lite>`;
}

function buildSmapiUri(
  trackId: string,
  ext: string,
  smapi: SmapiSourceInfo,
  flags: number,
  uriScheme: "x-sonos-http" | "x-sonosapi-stream"
): string {
  const encodedTrackId = encodeURIComponent(trackId);
  if (uriScheme === "x-sonosapi-stream") {
    return `x-sonosapi-stream:${encodedTrackId}?sid=${smapi.sid}&flags=${flags}&sn=${smapi.sn}`;
  }
  return `x-sonos-http:${encodedTrackId}${ext}?sid=${smapi.sid}&flags=${flags}&sn=${smapi.sn}`;
}

function summarizeSmapiScan(results: SmapiAccountScanAttempt[]): Record<string, number> {
  const summary: Record<string, number> = {};
  for (const result of results) {
    const addCode = result.addUriToQueue.ok ? "queue-ok" : `queue-${result.addUriToQueue.faultCode ?? "error"}`;
    summary[addCode] = (summary[addCode] ?? 0) + 1;
    if (result.play) {
      const playCode = result.play.ok ? "play-ok" : `play-${result.play.faultCode ?? "error"}`;
      summary[playCode] = (summary[playCode] ?? 0) + 1;
    }
    summary[result.outcome] = (summary[result.outcome] ?? 0) + 1;
  }
  return summary;
}

function formatUpnpDuration(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const hh = Math.floor(total / 3600);
  const mm = Math.floor((total % 3600) / 60);
  const ss = total % 60;
  return `${hh}:${String(mm).padStart(2, "0")}:${String(ss).padStart(2, "0")}.000`;
}

function urlSafeSlug(value: string): string {
  // Sonos uses the URL basename as a fallback "title" when it can't read
  // embedded file metadata. Make that basename actually look like the song.
  const cleaned = value
    .replace(/[\\/?#]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
  return encodeURIComponent(cleaned || "track");
}

function extensionForMime(mime: string | undefined): string {
  if (!mime) return ".mp3";
  // Mime can include codec specifiers like `audio/mp4; codecs="mp4a.40.2"`.
  const baseMime = mime.split(";")[0].trim().toLowerCase();
  switch (baseMime) {
    case "audio/mp4":
    case "audio/x-m4a":
      return ".m4a";
    case "audio/aac":
      return ".aac";
    case "audio/webm":
    case "audio/opus":
      return ".webm";
    case "audio/ogg":
      return ".ogg";
    case "audio/flac":
    case "audio/x-flac":
      return ".flac";
    case "audio/mpeg":
      return ".mp3";
    default:
      return ".mp3";
  }
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}
