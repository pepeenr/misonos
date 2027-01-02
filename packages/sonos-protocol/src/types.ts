export type TransportAction = "play" | "pause" | "stop" | "next" | "previous";

export type PlaybackState =
  | "PLAYING"
  | "PAUSED_PLAYBACK"
  | "STOPPED"
  | "TRANSITIONING"
  | "NO_MEDIA_PRESENT"
  | "UNKNOWN";

export interface SonosZone {
  id: string;
  uuid: string;
  name: string;
  ipAddress: string;
  location: string;
  coordinatorId?: string;
  groupId?: string;
  visible: boolean;
  // For a hidden member of a bonded room (the second half of a stereo pair, a Sub,
  // home theater surrounds): the uuid of the visible member that stands for the room.
  bondedTo?: string;
  // On the visible member of a room that has a Sub bonded to it (a stereo pair or a
  // home theater with one): the room's Sub level lives on this player.
  hasSub?: boolean;
  // Sonos software generation: 1 = S1, 2 = S2. Parsed from the SWGen attribute
  // in ZoneGroupState (present on real players). Undefined until discovered.
  // Drives playback URI choice for SMAPI sources: S2 honors DIDL on plain-http
  // audio/mp4 and has no customsd page, so it streams via the proxy instead.
  swGen?: number;
}

export interface SonosGroup {
  id: string;
  coordinatorId: string;
  coordinatorName: string;
  zones: SonosZone[];
}

export interface QueueItem {
  id: string;
  parentId?: string;
  title: string;
  artist?: string;
  album?: string;
  albumArtUri?: string;
  uri?: string;
  itemClass?: string;
  // Recovered source reference (when the URI maps back to a known source), so the
  // track can be favorited directly from the queue.
  sourceId?: string;
  trackId?: string;
}

export type RepeatMode = "none" | "all" | "one";

// Sonos alarms (AlarmClock service). Household-wide.
export type AlarmRecurrence =
  | "once"
  | "daily"
  | "weekdays"
  | "weekends"
  | { days: number[] }; // 0=Sun … 6=Sat

export type AlarmProgram = "chime" | "queue" | "other";

export interface Alarm {
  id: string;
  startTime: string; // "HH:MM:SS" (speaker local time)
  durationSeconds: number;
  recurrence: AlarmRecurrence;
  enabled: boolean;
  roomUuid: string;
  roomName?: string;
  program: AlarmProgram; // derived from programUri
  programUri: string; // preserved verbatim for round-trip
  programMetaData: string;
  playMode: string;
  volume: number; // 0..100
  includeLinkedZones: boolean;
}

export interface AlarmInput {
  startTime: string; // "HH:MM" or "HH:MM:SS"
  durationSeconds?: number;
  recurrence: AlarmRecurrence;
  enabled: boolean;
  roomUuid: string;
  program: AlarmProgram; // "other" => keep existing programUri (update only)
  programUri?: string;
  programMetaData?: string;
  playMode?: string;
  volume: number; // 0..100
  includeLinkedZones?: boolean;
}

export interface NowPlaying {
  groupId: string;
  state: PlaybackState;
  title: string;
  artist?: string;
  album?: string;
  albumArtUri?: string;
  duration?: string;
  position?: string;
  playlistPosition?: number;
  uri?: string;
  // The song's own URI from its metadata, when the transport's `uri` isn't it: Spotify
  // Connect plays a session (x-sonos-vli:…,spotify:…) and names the song only here.
  songUri?: string;
  /**
   * Where the music comes from: a MiSonos source's id ("spotify", "navidrome"), also when
   * another app started it, or "airplay", "tv" or "line-in". Unset when it's none of these.
   */
  source?: string;
  repeat?: RepeatMode;
  shuffle?: boolean;
  crossfade?: boolean;
  sleepTimerSeconds?: number; // remaining seconds, 0/undefined when off
  isLive?: boolean; // current track is a live, non-seekable stream (internet radio)
  updatedAt: string;
}

export interface VolumePayload {
  volume?: number;
  delta?: number;
  muted?: boolean;
}

export interface VolumeState {
  id: string;
  volume: number;
  muted: boolean;
}

export interface BridgeSnapshot {
  zones: SonosZone[];
  groups: SonosGroup[];
}

export interface MusicServiceDescriptor {
  id: number;
  name: string;
  version?: string;
  uri?: string;
  secureUri?: string;
  containerType?: string;
  capabilities?: string;
  authType?: string;
  pollInterval?: string;
  manifestUri?: string;
}

export interface MusicServiceDiscovery {
  services: MusicServiceDescriptor[];
  youtubeMusic?: MusicServiceDescriptor;
  session?: {
    serviceId: number;
    sessionId?: string;
    username?: string;
    error?: string;
  };
  fetchedAt: string;
}

export interface SonosAccount {
  type: number;
  serialNum?: string;
  username?: string;
  metadata?: string;
  nickname?: string;
  oaDeviceId?: string;
  key?: string;
}

export interface SonosAccountsResponse {
  accounts: SonosAccount[];
  raw: string;
  fetchedAt: string;
}

export interface BrowseResult {
  raw: string;
  items: QueueItem[];
  numberReturned?: string;
  totalMatches?: string;
}

export interface CustomServicePresetView {
  id: string;
  name: string;
  description: string;
  sid: number;
  // true: MiSonos can only play this source once the service is registered on a
  // speaker (it streams via x-sonos-http:…sid=). false: MiSonos plays it without
  // registering; registering only also exposes it in the official Sonos app.
  registrationRequired: boolean;
  port: number;
  path?: string;
  authType: "Anonymous" | "UserId" | "DeviceLink" | "AppLink";
  pollInterval: number;
  containerType: string;
  capabilities?: string;
  presentationMapUri?: string;
  stringsUri?: string;
  uri: string | null;
  detectedHostIp: string | null;
}

export interface RegisterCustomServiceResult {
  status: number;
  body: string;
  attemptedUri: string;
  speakerIp: string;
  // Set when the target speaker is S2 (no customsd page): registration is neither
  // possible nor needed — the source plays directly via the proxy. status is 0.
  registrationUnavailable?: boolean;
  accountType?: string;
  accountUdn?: string;
  accountError?: string;
  refreshError?: string;
}

export interface SourceDescriptor {
  id: string;
  name: string;
  description?: string;
  rootId: string;
  baseUrl?: string;
  capabilities?: string[];
}

// One row of the Settings source toggles: every source the bridge knows about,
// running or not. A disabled source is left out of /api/sources entirely.
export interface SourceSetting {
  id: string;
  name: string;
  description?: string;
  enabled: boolean;
  // false when the source process didn't answer /info (not running, or not
  // configured yet, e.g. Navidrome without a server).
  available: boolean;
}

// A source's login as Settings shows it (Navidrome): saved from Settings, taken
// from the source's env vars, or none. Never carries the password.
export interface SourceLoginStatus {
  source: "saved" | "env" | "none";
  serverUrl?: string;
  username?: string;
  envConfigured: boolean;
}

export type SourceItemKind = "container" | "album" | "playable" | "section";

export interface SourceBrowseItem {
  id: string;
  title: string;
  kind: SourceItemKind;
  subtitle?: string;
  artist?: string;
  album?: string;
  durationSeconds?: number;
  albumArtUri?: string;
  // Explicit "live, non-seekable stream" marker (internet radio). Set by the
  // source — never inferred from a missing duration, which normal tracks and
  // podcast episodes can also omit.
  isLive?: boolean;
  // A playable id that plays this album/container whole in one queue call (a
  // Spotify album or playlist, which Sonos expands itself). When set, Play on the row
  // sends this id instead of expanding the container's children.
  playId?: string;
}

export type PlaybackMode = "replace" | "next" | "end";

export interface SourceBrowseResponse {
  id: string;
  items: SourceBrowseItem[];
  total: number;
  title?: string;
}

// A Spotify account linked in the Sonos app, as read off Spotify items in Sonos
// Favorites and queues. Spotify source items play through it.
export interface SonosSpotifyAccount {
  sid: number;
  sn: number;
  // The cdudn desc Sonos pairs with the account, e.g. "SA_RINCON2311_X_#Svc2311-…-Token".
  token: string;
  // Titles of items it was found on, to tell several linked accounts apart.
  seenOn: string[];
  uses: number;
  // What the household called it in Settings ("Mia"); Sonos only numbers them.
  name?: string;
}

export type SpotifyAccountOrigin = "env" | "preference" | "auto";

export interface SpotifyAccountsView {
  accounts: SonosSpotifyAccount[];
  selected?: { sid: number; sn: number; token: string; origin: SpotifyAccountOrigin };
  // Logins removed in Settings ("sid:sn"), left out of `accounts`: old ones that only
  // stale Sonos Favorites still name.
  removed?: string[];
}

// The Spotify app's Client ID as Settings shows it: saved from Settings, taken from
// MISONOS_SPOTIFY_CLIENT_ID, or none. Not a secret, so it's shown back.
export interface SpotifyClientStatus {
  source: "saved" | "env" | "none";
  clientId?: string;
  envConfigured: boolean;
}

export interface SpotifyAuthStatus {
  configured: boolean;
  signedIn: boolean;
  user?: { id: string; displayName?: string };
  // Accounts connected for a Sonos Spotify login of their own, by "sid:sn". Music
  // browses a login's library with its account, else with the one above.
  profiles?: Record<string, { id: string; displayName?: string }>;
  // Set when MISONOS_SPOTIFY_REDIRECT_URI pins the redirect URI.
  redirectUri?: string | null;
}

export interface SourceTrackInfo {
  id: string;
  title: string;
  artist?: string;
  album?: string;
  durationSeconds?: number;
  albumArtUri?: string;
  url: string; // empty when the bridge asked for metadata only (/track?stream=0)
  mimeType?: string;
  isLive?: boolean; // live, non-seekable stream (internet radio)
}

// Wire (DTO) shapes for the bridge's writable store. camelCase; distinct from the
// snake_case DB rows, which stay bridge-local. See apps/bridge/src/store.

export interface Preference {
  key: string;
  value: unknown;
  updatedAt: string;
}

export interface RecentlyViewedItem {
  sourceId: string;
  itemId: string;
  kind: SourceItemKind;
  title: string;
  subtitle?: string | null;
  viewedAt: string;
}

// A track or station actually played, for quick replay from the Library. Recorded from
// now-playing transport events; deduped by (sourceId, trackId), newest first.
export interface RecentlyPlayedItem {
  sourceId: string;
  trackId: string;
  kind: "track" | "radio";
  title: string;
  artist?: string | null;
  album?: string | null;
  albumArtUri?: string | null;
  playedAt: string;
}

// One song (or station) as it started playing in a room, for the main screen's History.
// Every play is a row, from any app, not only MiSonos: a song that comes back later is
// listed again. `sourceId` is where it came from (NowPlaying.source); `trackId` is set too
// when that's a MiSonos source, so it can be played again from here.
export interface PlayHistoryEntry {
  id: number;
  playedAt: string; // ISO-8601
  groupId: string;
  /** The rooms that played it, e.g. "Living Room + Office". */
  rooms: string;
  title: string;
  artist?: string | null;
  album?: string | null;
  albumArtUri?: string | null;
  sourceId?: string | null;
  trackId?: string | null;
  /** A live stream (internet radio) rather than a song. */
  isLive?: boolean;
}

/** A song went into the history. `replacedId`: the previous row, dropped because it was skipped within seconds. */
export interface PlayHistoryChange {
  entry: PlayHistoryEntry;
  replacedId?: number;
}

export interface EqPreset {
  id: number;
  name: string;
  bass: number; // -10..10
  treble: number; // -10..10
  loudness: boolean;
  createdAt: string;
}

// "radio" marks a live, non-seekable stream (e.g. TuneIn). Only radio favorites
// are eligible to be promoted to a preset.
export type FavoriteKind = "track" | "album" | "radio";

export interface Favorite {
  id: number;
  kind: FavoriteKind;
  sourceId: string;
  itemId: string;
  title: string;
  subtitle?: string | null;
  artist?: string | null;
  album?: string | null;
  albumArtUri?: string | null;
  // A preset is a favorite pinned for one-tap tuning. preset implies favorited;
  // removing the favorite clears the preset. Only radio-kind favorites set this.
  preset: boolean;
  createdAt: string;
}

export interface Playlist {
  id: number;
  name: string;
  itemCount: number;
  createdAt: string;
  updatedAt: string;
  // 1-based track number "Play all" will resume at, when the playlist was stopped
  // partway through. Absent/null means play from the top (never started, finished,
  // or the saved track was removed). Only populated by getPlaylist (needs the items).
  resumeTrackNumber?: number | null;
}

export interface PlaylistItem {
  id: number;
  playlistId: number;
  position: number;
  sourceId: string;
  trackId: string;
  title: string;
  artist?: string | null;
  album?: string | null;
  durationSeconds?: number | null;
  addedAt: string;
}

// A music queue auto-archived before a destructive event wiped it, restorable from the
// Library. Keyed by the coordinator's stable zone UUID. Summary only — the track refs
// stay on the bridge and are re-enqueued server-side on restore.
export interface RecentQueue {
  id: number;
  coordinatorUuid: string;
  title: string;
  itemCount: number;
  startTrack?: number | null; // 1-based track that was playing when archived
  capturedAt: string;
}

// Live equalizer state for a single speaker (RenderingControl is per-player, Master channel).
export interface EqState {
  id: string; // zone id
  bass: number; // -10..10
  treble: number; // -10..10
  loudness: boolean;
  // The Sub's level, -15..15. Only for a room with a Sub bonded to it.
  subGain?: number;
}

export interface EqPayload {
  bass?: number;
  treble?: number;
  loudness?: boolean;
  subGain?: number;
}

// The tone values a preset applies. Built-in presets carry no DB id/createdAt.
export interface EqPresetValues {
  bass: number;
  treble: number;
  loudness: boolean;
}

export interface BuiltInEqPreset extends EqPresetValues {
  name: string;
}

export const BUILT_IN_EQ_PRESETS: BuiltInEqPreset[] = [
  { name: "Flat", bass: 0, treble: 0, loudness: false },
  { name: "Bass Boost", bass: 6, treble: 0, loudness: false },
  { name: "Treble Boost", bass: 0, treble: 5, loudness: false },
  { name: "Vocal", bass: -2, treble: 3, loudness: false },
  { name: "Late Night", bass: -4, treble: -1, loudness: true },
  { name: "Loudness", bass: 2, treble: 2, loudness: true }
];

export interface SonosDeviceInfo {
  uuid: string;
  zoneName: string;
  roomName: string;
  modelName?: string;
  displayName?: string;
  modelNumber?: string;
  serialNumber?: string;
  softwareVersion?: string;
  softwareDate?: string;
  swGen?: string;
  minCompatibleVersion?: string;
  hardwareVersion?: string;
  dspVersion?: string;
  ipAddress: string;
  macAddress?: string;
  extraInfo?: string;
  householdId?: string;
  fetchedAt: string;
}

/** A group's volumes after a change: the group volume (for grouped rooms) and each room's. */
export interface GroupVolumes {
  groupId: string;
  group?: VolumeState;
  zones: VolumeState[];
}

/** Getting YouTube songs through Downtify, which saves them into Navidrome. */
export interface YouTubeImportStatus {
  /** A Downtify address is configured (MISONOS_DOWNTIFY_URL). */
  available: boolean;
  /** MiSonos holds a Downtify app token. */
  paired: boolean;
  /** The Downtify account the token belongs to. */
  username?: string;
  /** The Navidrome playlist the songs are added to. */
  playlist: string;
  /** How many songs from a YouTube Mix come along with the one linked. */
  mixSongs: number;
}

export interface YouTubeImportTrack {
  title: string;
  artist?: string;
  /** waiting → downloading → finding (in Navidrome) → playing / queued / saved, or failed. */
  status: "waiting" | "downloading" | "finding" | "playing" | "queued" | "saved" | "failed";
  error?: string;
}

export interface YouTubeImportJob {
  id: string;
  url: string;
  /** Unset: the songs are only saved, not played. */
  groupId?: string;
  status: "resolving" | "running" | "done" | "stopped" | "failed";
  /** Every song of the link; for a channel (see `channel`) only the one being got now. */
  tracks: YouTubeImportTrack[];
  /** Set for a channel, once its videos are listed. */
  channel?: YouTubeChannelProgress;
  /** Stop was pressed: it ends after the current song. */
  stopping?: boolean;
  error?: string;
  /** Something worth saying that didn't stop the import, e.g. a Mix that couldn't be read. */
  note?: string;
  startedAt: string;
  finishedAt?: string;
}

/**
 * How a channel's download is going, in counts: a channel can have thousands of videos,
 * too many to send with every step.
 */
export interface YouTubeChannelProgress {
  name?: string;
  /** Videos to get. */
  total: number;
  /** Newly downloaded. */
  saved: number;
  /** In the library already, so not downloaded again. */
  already: number;
  failed: number;
  /** What the last failed one failed with. */
  lastError?: string;
}

/** A channel's videos, as the YouTube Music source lists them. */
export interface YouTubeChannelVideos {
  name?: string;
  videos: Array<{ id: string; title: string; durationSeconds?: number }>;
}

/** A song's own artist and title, given instead of YouTube's. */
export interface YouTubeSongNames {
  artist?: string;
  title?: string;
}

/** What a pasted YouTube link is, for the play-or-download choice under the search box. */
export interface YouTubeLinkPreview {
  kind: "video" | "playlist" | "mix" | "channel";
  /** The video the link points at, which Play plays. Unset for a playlist link with no video in it. */
  videoId?: string;
  /** How many videos a channel link brings, when they could be listed. */
  videoCount?: number;
  /** YouTube's own title and channel, when they could be looked up. A channel link has only the channel. */
  title?: string;
  artist?: string;
  durationSeconds?: number;
  /**
   * Set when YouTube's own names are too long for a file name: what a download is
   * saved as instead, unless an artist and title are given.
   */
  shortenedTo?: YouTubeSongNames;
}

export type BridgeEvent =
  | { type: "snapshot"; payload: BridgeSnapshot; at: string }
  | { type: "now-playing"; payload: NowPlaying; at: string }
  | { type: "volume"; payload: GroupVolumes; at: string }
  | { type: "youtube-import"; payload: YouTubeImportJob; at: string }
  | { type: "history"; payload: PlayHistoryChange; at: string }
  | { type: "error"; message: string; at: string };
