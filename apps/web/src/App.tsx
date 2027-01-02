import { AudioLines, Blend, Check, ChevronDown, ChevronUp, Gauge, GripVertical, Heart, Info, ListEnd, ListPlus, LogIn, Minus, Moon, MoreHorizontal, Pause, Pin, Play, Plus, RadioTower, RefreshCw, Repeat, Repeat1, RotateCcw, Search, Settings, Shuffle, SkipBack, SkipForward, Square, Star, Trash2, Upload, Volume2, VolumeX, X } from "lucide-react";
import { Fragment, lazy, Suspense, type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { BridgeSnapshot, EqPayload, EqPreset, EqPresetValues, EqState, Favorite, NowPlaying, PlaybackState, PlayHistoryChange, QueueItem, RepeatMode, SonosGroup, SonosZone, SourceBrowseItem, SourceDescriptor, TransportAction, VolumeState, YouTubeImportJob, YouTubeImportStatus } from "@misonos/sonos-protocol";
import { BUILT_IN_EQ_PRESETS, parseGroupLayout, separationPlan, type GroupLayout } from "@misonos/sonos-protocol";
import { GROUP_LAYOUT_PREF, separationText } from "./roomGrouping.js";
import { startAccessSignIn, useAccessSignedOut } from "./accessSession.js";
import { artSrc, bridgeApi, subscribeBridgeEvents } from "./api.js";
import { songRadioMessage } from "./songRadio.js";
import { serverNow } from "./serverClock.js";
import { apiUrl } from "./servers.js";
import { AddToPlaylistModal } from "./AddToPlaylistModal.js";
import { Alarms } from "./Alarms.js";
import { Locations } from "./Locations.js";
import { GroupDropdown } from "./GroupDropdown.js";
import { useDialogs } from "./dialogs.js";
import { useFavorites, type FavoriteInput } from "./favorites.js";
import { VuMeter } from "./VuMeter.js";
import { useLocalPlayer, type LocalTrack } from "./localPlayer.js";
import { SourceBadge } from "./SourceBadge.js";
import { ServiceIcon, SourcePicker, SourceTabs, type SourceVariant } from "./SourcePicker.js";
import { useSpotifyProfiles } from "./spotifyProfiles.js";
import { SpotifySettings } from "./SpotifySettings.js";
import { YouTubeSettings } from "./YouTubeSettings.js";
import { disabledSourceIds, sourceSectionShown, useSourceList, useSourceSettings, type SourceSettings } from "./sourceSettings.js";
import { describeImport, isYouTubeLink } from "./youtube.js";
import { useYouTubeLink } from "./useYouTubeLink.js";
import { useSearchHistory } from "./searchHistory.js";
import { SearchHistoryBox } from "./SearchHistoryBox.js";
import { useAppUpdate } from "./appUpdate.js";
import { AppVersion } from "./AppVersion.js";
import { YouTubeLinkPanel } from "./YouTubeLinkPanel.js";
import { buildGroupOptions, type GroupOption } from "./groupPalette.js";
import { useGroupColors } from "./groupColors.js";
import { FULLSCREEN_NO_CHROME_PREF, HISTORY_COLLAPSED_PREF, LAST_GROUP_PREF, LAST_SOURCE_PREF, MAX_VOLUME_PREF, MEDIA_KEYS_DEVICE_PREF, MEDIA_KEYS_GROUP_PREF, PLAYLISTS_COLLAPSED_PREF, PLAYLISTS_SOURCE_PREF, QUEUE_COLLAPSED_PREF, QUEUE_DRAG_REORDER_PREF, FOLDER_ORDER_PREF, SEARCH_SECTION_ORDER_PREF, SHOW_DEV_PANELS_PREF, loadPref, readLocalPref, setLocalPref, setPref } from "./prefs.js";
import { orderFolders, orderSearchSections, savedOrder, sectionKeyOf, splitSections } from "./musicOrder.js";
import { shownSourceId, speakerOnlySources } from "./deviceSources.js";
import { MusicOrderSettings } from "./MusicOrderSettings.js";
import { forgetPlaylists, pickPlaylistSource, usePlaylistSources, type PlaylistSource } from "./playlists.js";
import { CollapsibleCard, CollapsibleHeading } from "./CollapsibleHeading.js";
import { SettingsSection } from "./SettingsSection.js";
import { PlaylistsPanel } from "./PlaylistsPanel.js";
import { BrowseFolder } from "./BrowseFolder.js";
import { readFoldedSections, readOpenFolders, saveFoldedSections, saveOpenFolders, toggleEntry } from "./musicFolders.js";
import { HistoryPanel } from "./HistoryPanel.js";
import { NowPlayingActions } from "./NowPlayingActions.js";
import { useKeyboardShortcuts } from "./shortcuts.js";
import { ShortcutHelp } from "./ShortcutHelp.js";
import { MiniPlayer, ViewTabs } from "./Navigation.js";
import { useViewHistory } from "./viewHistory.js";
import { sameQueue } from "./queueRows.js";
import { actionError } from "./actionError.js";

const GroupEditor = lazy(() => import("./GroupEditor.js").then((module) => ({ default: module.GroupEditor })));
const LibraryView = lazy(() => import("./LibraryView.js").then((module) => ({ default: module.LibraryView })));

type LoadState = "idle" | "loading" | "ready" | "error";
type QueueState = "idle" | "loading" | "ready" | "error";
type PendingGroupEdit =
  | { id: string; type: "join"; zoneId: string; groupId: string }
  | { id: string; type: "standalone"; zoneId: string };

const LOCAL_DEVICE_ID = "local-device";
// How long after a single song ends the restore offer waits for the bridge to bring
// the previous queue back by itself (3 s, plus the time to queue it again).
const QUEUE_RETURN_GRACE_MS = 12_000;
const DEVICE_OPTION: GroupOption = { id: LOCAL_DEVICE_ID, key: LOCAL_DEVICE_ID, name: "This device", color: "", zoneList: "Plays in this browser", device: true };
const TRANSPORT_FAILED: Record<TransportAction, string> = {
  play: "Couldn't start playing",
  pause: "Couldn't pause",
  stop: "Couldn't stop",
  next: "Couldn't skip to the next song",
  previous: "Couldn't go back a song"
};
const VOLUME_FAILED = "Couldn't change the volume";

// Progress shape (matching playbackProgressFromNowPlaying) for the local player.
function localPlaybackProgress(position: number, duration: number) {
  const percent = duration > 0 ? Math.max(0, Math.min(100, (position / duration) * 100)) : 0;
  return {
    percent,
    positionLabel: formatDuration(position),
    durationLabel: duration > 0 ? formatDuration(duration) : "0:00",
    durationSeconds: duration
  };
}

export function App() {
  const [groups, setGroups] = useState<SonosGroup[]>([]);
  const [selectedGroupId, setSelectedGroupId] = useState<string>("");
  const [nowPlaying, setNowPlaying] = useState<NowPlaying | null>(null);
  const [queue, setQueue] = useState<QueueItem[]>([]);
  const [queueState, setQueueState] = useState<QueueState>("idle");
  const [queueError, setQueueError] = useState<string>("");
  const [zoneVolumes, setZoneVolumes] = useState<Record<string, VolumeState>>({});
  // The last group volume read; `groupVolume` below is it while it's the shown group's.
  const [groupVolumeState, setGroupVolume] = useState<VolumeState | null>(null);
  const [volumePopoverOpen, setVolumePopoverOpen] = useState(false);
  const [playbackTick, setPlaybackTick] = useState(0);
  const [groupEditBusy, setGroupEditBusy] = useState(false);
  const [pendingGroupEdits, setPendingGroupEdits] = useState<PendingGroupEdit[]>([]);
  const [state, setState] = useState<LoadState>("idle");
  const { view, navigate, goBack } = useViewHistory();
  const [artworkFullscreen, setArtworkFullscreen] = useState(false);
  const [artworkMetaOpen, setArtworkMetaOpen] = useState(true);
  const [vuOpen, setVuOpen] = useState(false);
  const [noChrome, setNoChrome] = useState<boolean>(() => readLocalPref(FULLSCREEN_NO_CHROME_PREF) ?? false);
  const [queueDragReorder, setQueueDragReorder] = useState<boolean>(() => readLocalPref(QUEUE_DRAG_REORDER_PREF) ?? false);
  // Per device: the keyboard's media keys follow the room picked here.
  const [mediaKeysHere, setMediaKeysHere] = useState<boolean>(() => readLocalPref(MEDIA_KEYS_DEVICE_PREF) ?? false);
  // The connection's state, on the Settings page.
  const [message, setMessage] = useState("Ready");
  // What an action did, or why it failed, shown for a moment over the bottom of the screen.
  const [notice, setNotice] = useState<{ ok: boolean; text: string; at: number } | null>(null);
  const notify = useCallback((text: string, ok = true) => setNotice({ ok, text, at: Date.now() }), []);
  const notifyError = useCallback((error: unknown, fallback: string) => notify(actionError(error, fallback), false), [notify]);
  useEffect(() => {
    if (!notice) return undefined;
    const timer = window.setTimeout(() => setNotice(null), notice.ok ? 3500 : 6000);
    return () => window.clearTimeout(timer);
  }, [notice]);
  const accessSignedOut = useAccessSignedOut();
  const [searchSlot, setSearchSlot] = useState<HTMLDivElement | null>(null);
  const [searchFocusRequest, setSearchFocusRequest] = useState(0);
  // The latest YouTube import, from this device or another, shown under the search box.
  const [youtubeJob, setYoutubeJob] = useState<YouTubeImportJob | null>(null);
  // Each song an import adds lands in the YouTube playlist: the playlists card reloads.
  const [playlistsReload, setPlaylistsReload] = useState(0);
  const youtubeAdded = youtubeJob?.channel ? youtubeJob.channel.saved + youtubeJob.channel.already : youtubeJob?.tracks.filter((track) => track.status === "playing" || track.status === "queued" || track.status === "saved").length ?? 0;
  useEffect(() => {
    if (youtubeAdded === 0) return;
    forgetPlaylists();
    setPlaylistsReload((count) => count + 1);
  }, [youtubeAdded, youtubeJob?.id]);
  const appUpdate = useAppUpdate();
  const [recentNudge, setRecentNudge] = useState<{ id: number; title: string; itemCount: number } | null>(null);
  const processedNudgeTokenRef = useRef<string | null>(null);
  const pendingNudgeRef = useRef<{ token: string; timer: number } | null>(null);
  const lastPlayingUriRef = useRef<string | null>(null);
  const [groupPlayback, setGroupPlayback] = useState<Record<string, PlaybackState>>({});
  // How the rooms were grouped before "Unite all rooms": what "Separate rooms" goes back to.
  const [groupLayout, setGroupLayout] = useState<GroupLayout | undefined>();
  const [showDevPanels, setShowDevPanels] = useState<boolean>(() => readLocalPref(SHOW_DEV_PANELS_PREF) ?? false);
  // Volume ceiling (0–100): the sliders span 0..maxVolume, so the controller can't go louder.
  const [maxVolume, setMaxVolume] = useState<number>(() => readLocalPref(MAX_VOLUME_PREF) ?? 100);
  const [queueCollapsed, setQueueCollapsed] = useState<boolean>(() => readLocalPref(QUEUE_COLLAPSED_PREF) ?? false);
  const [playlistsCollapsed, setPlaylistsCollapsed] = useState<boolean>(() => readLocalPref(PLAYLISTS_COLLAPSED_PREF) ?? false);
  const [historyCollapsed, setHistoryCollapsed] = useState<boolean>(() => readLocalPref(HISTORY_COLLAPSED_PREF) ?? false);
  const [historyChange, setHistoryChange] = useState<PlayHistoryChange | null>(null);
  const [playlistsSourcePref, setPlaylistsSourcePref] = useState<string | null>(() => readLocalPref(PLAYLISTS_SOURCE_PREF));
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const dialogs = useDialogs();
  const favorites = useFavorites();
  const localPlayer = useLocalPlayer();
  const groupColors = useGroupColors();
  // "This device" is a synthetic Play-to target: when selected, playback/now-playing/
  // queue/volume route to the in-browser player instead of a Sonos group.
  const localMode = selectedGroupId === LOCAL_DEVICE_ID;
  // Confirm a large (>30) volume jump — e.g. an accidental tap on the slider track.
  const confirmVolumeJump = useCallback(async (previous: number | undefined, next: number) => {
    if (typeof previous !== "number" || Math.abs(next - previous) <= 30) return true;
    return dialogs.confirm({ message: `Change volume from ${previous}% to ${next}%?`, confirmLabel: "Change volume" });
  }, [dialogs]);
  // sourceId → version token for user-uploaded service logos (shared by the source
  // dropdown and the Settings upload widget); the token busts the browser cache.
  const [customIcons, setCustomIcons] = useState<Record<string, string>>({});
  // Bumped when a source is switched on/off, or its login changes, so the source
  // lists below are read again.
  const [sourcesVersion, setSourcesVersion] = useState(0);
  const sourcesChanged = useCallback(() => setSourcesVersion((version) => version + 1), []);
  // The running, switched-on sources, shared by Music, the playlists grid and Settings.
  const sourceList = useSourceList(sourcesVersion);
  // Every source with its switch: Settings → Music sources, and Library's source names.
  const sources = useSourceSettings(view === "settings" || view === "library", sourcesVersion, sourcesChanged);
  const groupEditQueueRef = useRef<PendingGroupEdit[]>([]);
  const groupEditProcessingRef = useRef(false);
  // Best-known "last selected group" membership key — seeded synchronously from the
  // local cache, then refreshed from the shared bridge store on mount.
  const storedGroupKeyRef = useRef<string>(readStoredGroupKey());

  const refreshCustomIcons = useCallback(async () => {
    try {
      const metas = await bridgeApi.sourceIcons();
      setCustomIcons(Object.fromEntries(metas.map((meta) => [meta.sourceId, meta.updatedAt])));
    } catch {
      /* custom logos are optional — ignore load failures */
    }
  }, []);

  useEffect(() => { void refreshCustomIcons(); }, [refreshCustomIcons]);

  const playlistSources = usePlaylistSources(sourceList.list);
  const playlistSource = pickPlaylistSource(playlistSources, playlistsSourcePref);

  const displayGroups = useMemo(() => {
    const next = applyPendingGroupEdits(groups, pendingGroupEdits);
    return [...next].sort((a, b) => membershipKey(a).localeCompare(membershipKey(b)));
  }, [groups, pendingGroupEdits]);
  // Every room shown, for Settings (Equalizer, Alarms, Custom Music Services).
  const householdZones = useMemo(() => displayGroups.flatMap((group) => group.zones).filter((zone) => zone.visible), [displayGroups]);
  // A Sonos household is all S1 or all S2. On S2 there's nothing to register on a
  // speaker, so Custom Music Services is only of interest with the developer panels.
  const allZonesS2 = householdZones.length > 0 && householdZones.every((zone) => zone.swGen === 2);

  const selectedGroup = useMemo(
    () => (localMode ? undefined : groups.find((group) => group.id === selectedGroupId) ?? groups[0]),
    [groups, selectedGroupId, localMode]
  );

  const groupVolume = groupVolumeState && groupVolumeState.id === selectedGroup?.id ? groupVolumeState : null;

  const selectedVisibleZones = useMemo(
    () => selectedGroup?.zones.filter((zone) => zone.visible) ?? [],
    [selectedGroup]
  );

  const selectedPrimaryZone = useMemo(
    () => selectedVisibleZones.find((zone) => zone.uuid === selectedGroup?.coordinatorId) ?? selectedVisibleZones[0],
    [selectedGroup, selectedVisibleZones]
  );

  // The room the answers of async loads must still be for when they land: one asked
  // just before a switch to another room would otherwise show that room's song.
  const shownGroupIdRef = useRef<string | undefined>(undefined);
  shownGroupIdRef.current = selectedGroup?.id;
  const showNowPlaying = useCallback((next: NowPlaying) => {
    if (next.groupId === shownGroupIdRef.current) setNowPlaying(next);
  }, []);

  const primaryVolume = useMemo(() => {
    if (!selectedGroup) return null;
    if (selectedVisibleZones.length > 1 && groupVolume) return groupVolume;
    return selectedPrimaryZone ? zoneVolumes[selectedPrimaryZone.id] ?? null : null;
  }, [groupVolume, selectedGroup, selectedPrimaryZone, selectedVisibleZones, zoneVolumes]);


  const playbackProgress = useMemo(
    () => playbackProgressFromNowPlaying(nowPlaying, playbackTick),
    [nowPlaying, playbackTick]
  );

  const activeQueueIndex = useMemo(() => {
    if (!nowPlaying) return -1;
    const playlistPosition = nowPlaying.playlistPosition;
    if (typeof playlistPosition === "number" && playlistPosition >= 1 && playlistPosition <= queue.length) {
      return playlistPosition - 1;
    }
    if (nowPlaying.uri) {
      const byUri = queue.findIndex((item) => item.uri === nowPlaying.uri);
      if (byUri !== -1) return byUri;
    }
    return queue.findIndex(
      (item) =>
        item.title === nowPlaying.title &&
        (item.artist ?? "") === (nowPlaying.artist ?? "") &&
        (item.album ?? "") === (nowPlaying.album ?? "")
    );
  }, [nowPlaying, queue]);

  // In device mode the now-playing/queue/transport/volume bind to the local player;
  // otherwise to the selected Sonos group. `transportEnabled` gates the controls.
  const transportEnabled = localMode ? localPlayer.active : !!selectedGroup;
  const effectiveNowPlaying = localMode ? localPlayer.nowPlaying : nowPlaying;
  const effectivePlaying = localMode ? localPlayer.playing : nowPlaying?.state === "PLAYING";
  const effectiveProgress = localMode ? localPlaybackProgress(localPlayer.position, localPlayer.duration) : playbackProgress;
  const effectiveQueue = localMode ? localPlayer.queue : queue;
  const effectiveActiveIndex = localMode ? localPlayer.activeIndex : activeQueueIndex;
  const effectiveVolumeValue = localMode ? localPlayer.volume : (primaryVolume?.volume ?? 0);
  const effectiveMuted = localMode ? localPlayer.muted : (primaryVolume?.muted ?? false);
  // A live stream (e.g. TuneIn radio) reports no duration and is a single endless
  // "track": there's nothing to seek, skip, repeat, shuffle, crossfade, or queue.
  // Collapse the now-playing UI to just play/pause, volume, sleep, and favorite.
  // Live radio is flagged explicitly by the source (NowPlaying.isLive) — never
  // inferred from a missing duration, which normal tracks/podcasts can omit too.
  // Live streams only play on Sonos, so local-device playback is never "live".
  const isLiveStream = !localMode && !!nowPlaying?.isLive;
  // Presets are a radio thing — show the strip when on a station or idle, but not
  // while a regular track/album (Grateful Dead, YouTube, a podcast) is playing.
  const showPresets = favorites.presets.length > 0 && (!effectiveNowPlaying || isLiveStream);
  const activeQueueItem = effectiveActiveIndex >= 0 ? effectiveQueue[effectiveActiveIndex] : undefined;
  // VU metering needs a real, finite source: locally we tap the device audio; on Sonos
  // we meter a decoded track by (source, track). A live stream (radio) has neither, so
  // don't offer the meter for it.
  const vuSupported = localMode
    ? localPlayer.active
    : !isLiveStream && !!activeQueueItem?.sourceId && !!activeQueueItem?.trackId;
  const activeItemFavorited = !!(activeQueueItem?.sourceId && activeQueueItem?.trackId && favorites.isFavorited(activeQueueItem.sourceId, activeQueueItem.trackId));
  const activeItemPreset = !!(activeQueueItem?.sourceId && activeQueueItem?.trackId && favorites.isPreset(activeQueueItem.sourceId, activeQueueItem.trackId));
  const activeItemPinnable = !!(selectedGroup && activeQueueItem?.sourceId && activeQueueItem?.trackId);
  const onPlayPause = () => { if (localMode) localPlayer.toggle(); else void runTransport(effectivePlaying ? "pause" : "play"); };
  const onPrevTrack = () => { if (localMode) localPlayer.prev(); else void runTransport("previous"); };
  const onNextTrack = () => { if (localMode) localPlayer.next(); else void runTransport("next"); };
  const onSeekTo = (seconds: number) => { if (localMode) localPlayer.seek(seconds); else void runSeek(seconds); };
  const onPrimaryVolume = (volume: number) => { if (localMode) localPlayer.setVolume(volume); else void setPrimaryVolume(volume); };
  const onPrimaryMute = () => { if (localMode) localPlayer.toggleMute(); else void togglePrimaryMute(); };
  const onQueuePlay = (index: number) => { if (localMode) localPlayer.playIndex(index); else void playQueueItem(index + 1); };
  const onQueueRemove = (index: number) => { if (localMode) localPlayer.removeIndex(index); else void removeQueueItem(index); };
  const onQueueReorder = (from: number, to: number) => { if (localMode) localPlayer.reorderIndex(from, to); else void reorderQueueItem(from, to); };

  const applySnapshot = useCallback((snapshot: BridgeSnapshot) => {
    setGroups((current) => (groupsTopologyKey(current) === groupsTopologyKey(snapshot.groups) ? current : snapshot.groups));
    setSelectedGroupId((current) => {
      if (current === LOCAL_DEVICE_ID) return current; // synthetic device target — not a Sonos group
      if (current && snapshot.groups.some((group) => group.id === current)) return current;
      const stored = storedGroupKeyRef.current;
      if (stored) {
        const match = snapshot.groups.find((group) => membershipKey(group) === stored);
        if (match) return match.id;
      }
      return snapshot.groups[0]?.id || "";
    });
  }, []);

  useEffect(() => {
    if (!selectedGroupId) return;
    const group = groups.find((entry) => entry.id === selectedGroupId);
    if (!group) return;
    const key = membershipKey(group);
    storedGroupKeyRef.current = key;
    setPref(LAST_GROUP_PREF, key);
    if (mediaKeysHere) setPref(MEDIA_KEYS_GROUP_PREF, key);
  }, [selectedGroupId, groups, mediaKeysHere]);

  // Hydrate cross-device preferences from the shared bridge store once on mount.
  useEffect(() => {
    let cancelled = false;
    void loadPref(LAST_GROUP_PREF).then((value) => {
      if (!cancelled && value) storedGroupKeyRef.current = value;
    });
    void loadPref(SHOW_DEV_PANELS_PREF).then((value) => {
      if (!cancelled && value !== null) setShowDevPanels(value);
    });
    void loadPref(MAX_VOLUME_PREF).then((value) => {
      if (!cancelled && value !== null) setMaxVolume(Math.min(100, Math.max(0, value)));
    });
    void loadPref(FULLSCREEN_NO_CHROME_PREF).then((value) => {
      if (!cancelled && value !== null) setNoChrome(value);
    });
    void loadPref(QUEUE_DRAG_REORDER_PREF).then((value) => {
      if (!cancelled && value !== null) setQueueDragReorder(value);
    });
    void loadPref(PLAYLISTS_SOURCE_PREF).then((value) => {
      if (!cancelled && value !== null) setPlaylistsSourcePref(value);
    });
    return () => { cancelled = true; };
  }, []);

  // Polled: a bridge that's away for a moment (a deploy) shows on the next answer.
  const loadNowPlaying = useCallback(async (groupId: string) => {
    try {
      showNowPlaying(await bridgeApi.nowPlaying(groupId));
    } catch {
      /* the next poll tries again */
    }
  }, [showNowPlaying]);

  const loadQueue = useCallback(async (groupId: string, background = false) => {
    if (!background) {
      setQueueState("loading");
      setQueueError("");
    }
    try {
      const next = await bridgeApi.queue(groupId);
      if (shownGroupIdRef.current !== groupId) return;
      // A queue that hasn't changed keeps its rows: a long one re-renders on every poll otherwise.
      setQueue((current) => (sameQueue(current, next) ? current : next));
      setQueueState("ready");
    } catch (error) {
      if (background || shownGroupIdRef.current !== groupId) return;
      setQueueState("error");
      setQueueError(error instanceof Error ? error.message : "Could not load queue");
    }
  }, []);

  // `undefined` leaves the group volume as it is.
  const applyVolumes = useCallback((nextGroupVolume: VolumeState | null | undefined, nextZoneVolumes: Array<VolumeState | null>) => {
    if (nextGroupVolume !== undefined) setGroupVolume(nextGroupVolume);
    setZoneVolumes((current) => {
      const next = { ...current };
      for (const volume of nextZoneVolumes) {
        if (volume) next[volume.id] = volume;
      }
      return next;
    });
  }, []);

  const loadVolumes = useCallback(async (group: SonosGroup) => {
    const visibleZones = group.zones.filter((zone) => zone.visible);
    const [nextGroupVolume, nextZoneVolumes] = await Promise.all([
      visibleZones.length > 1 ? bridgeApi.groupVolume(group.id).catch(() => null) : Promise.resolve(null),
      Promise.all(visibleZones.map((zone) => bridgeApi.zoneVolume(zone.id).catch(() => null)))
    ]);
    // Rooms' own volumes are kept by room; the group volume only for the room shown.
    applyVolumes(shownGroupIdRef.current === group.id ? nextGroupVolume : undefined, nextZoneVolumes);
  }, [applyVolumes]);

  const loadSnapshot = useCallback(async (force = false) => {
    setState("loading");
    try {
      const snapshot = force ? await bridgeApi.discover() : { groups: await bridgeApi.groups(), zones: await bridgeApi.zones() };
      applySnapshot(snapshot);
      setState("ready");
      setMessage(snapshot.groups.length ? "Connected over LAN" : "No Sonos groups found");
    } catch (error) {
      setState("error");
      setMessage(error instanceof Error ? error.message : "Bridge unavailable");
    }
  }, [applySnapshot]);

  useEffect(() => {
    void loadSnapshot(true);
  }, [loadSnapshot]);

  useEffect(() => {
    if (!selectedGroupId) return;
    setVolumePopoverOpen(false);
    if (localMode) return; // device target loads no Sonos now-playing/queue
    void loadNowPlaying(selectedGroupId);
    void loadQueue(selectedGroupId);
  }, [loadNowPlaying, loadQueue, selectedGroupId, localMode]);

  useEffect(() => {
    if (!selectedGroup) return;
    void loadVolumes(selectedGroup);
  }, [loadVolumes, selectedGroup]);

  useEffect(() => {
    if (!selectedGroup?.id) return undefined;
    const groupId = selectedGroup.id;
    const timer = window.setInterval(() => {
      void loadNowPlaying(groupId);
      void loadVolumes(selectedGroup);
      void loadQueue(groupId, true);
    }, 2500);
    return () => window.clearInterval(timer);
  }, [loadNowPlaying, loadQueue, loadVolumes, selectedGroup]);

  useEffect(() => subscribeBridgeEvents((event) => {
    if (event.type === "snapshot") applySnapshot(event.payload);
    if (event.type === "now-playing" && event.payload.groupId === selectedGroup?.id) setNowPlaying(event.payload);
    // A change from elsewhere (the keyboard's volume knob), shown before the next poll.
    if (event.type === "volume" && event.payload.groupId === selectedGroup?.id) applyVolumes(event.payload.group ?? null, event.payload.zones);
    if (event.type === "youtube-import") {
      const job = event.payload;
      setYoutubeJob((current) => (!current || current.id === job.id || job.startedAt >= current.startedAt ? job : current));
    }
    if (event.type === "history") setHistoryChange(event.payload);
    if (event.type === "error") setMessage(event.message);
  }, () => setMessage("Bridge event stream disconnected")), [applySnapshot, applyVolumes, selectedGroup?.id]);

  // One already going when the app opens (a channel takes hours): show it, so it can be stopped.
  useEffect(() => {
    void bridgeApi.youtubeImports()
      .then((jobs) => {
        const running = Array.isArray(jobs) ? jobs.find((job) => !job.finishedAt) : undefined;
        if (running) setYoutubeJob((current) => current ?? running);
      })
      .catch(() => undefined);
  }, []);

  // A finished import's line goes after a while; a failed one stays until dismissed.
  useEffect(() => {
    if (youtubeJob?.status !== "done") return undefined;
    const id = youtubeJob.id;
    const timer = window.setTimeout(() => setYoutubeJob((current) => (current?.id === id ? null : current)), 20_000);
    return () => window.clearTimeout(timer);
  }, [youtubeJob]);

  useEffect(() => {
    setPlaybackTick(Date.now());
    if (nowPlaying?.state !== "PLAYING") return undefined;
    const timer = window.setInterval(() => setPlaybackTick(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [nowPlaying]);

  // In-the-moment restore nudge: when a detour (radio / single stream that replaced a
  // real music queue) goes idle, offer to bring back the most recently archived queue.
  // It only fires for a stream we've actually heard PLAYING, so a fresh station's brief
  // startup STOPPED doesn't flash — only a stop AFTER it played does. Re-arms once
  // playback resumes; processed once per stopped URI so it neither re-polls nor reappears.
  //
  // A single song that played to its end is different: the bridge puts the queue it
  // replaced back by itself a few seconds later (queueReturn.ts). So that case waits
  // before offering, and only offers if the music didn't come back.
  useEffect(() => {
    const cancelPendingNudge = () => {
      if (pendingNudgeRef.current) window.clearTimeout(pendingNudgeRef.current.timer);
      pendingNudgeRef.current = null;
    };
    if (localMode) { cancelPendingNudge(); setRecentNudge(null); return; }
    const coordinatorUuid = selectedGroup?.coordinatorId;
    if (!nowPlaying || !coordinatorUuid) { cancelPendingNudge(); setRecentNudge(null); return; }
    const uri = nowPlaying.uri ?? null;
    if (nowPlaying.state === "PLAYING") lastPlayingUriRef.current = uri;
    // A live stream has no real "stop" — its pause IS the stop — so treat both as idle.
    const idle = nowPlaying.state === "STOPPED" || nowPlaying.state === "PAUSED_PLAYBACK";
    if (!idle) {
      cancelPendingNudge();
      setRecentNudge(null);
      processedNudgeTokenRef.current = null; // re-arm for the next stop
      return;
    }
    const isDetour = !!nowPlaying.isLive || (!!uri && queue.length <= 1);
    // Require having heard THIS stream play, so switching stations (startup STOPPED on
    // the new URI) doesn't flash the nudge before it has begun.
    if (!isDetour || lastPlayingUriRef.current !== uri) { cancelPendingNudge(); setRecentNudge(null); return; }
    const token = `${coordinatorUuid}:${uri ?? "idle"}`;
    if (processedNudgeTokenRef.current === token || pendingNudgeRef.current?.token === token) return;
    cancelPendingNudge();
    const offer = () => {
      pendingNudgeRef.current = null;
      processedNudgeTokenRef.current = token;
      void bridgeApi.recentQueues(coordinatorUuid)
        .then((list) => setRecentNudge(list.length ? { id: list[0].id, title: list[0].title, itemCount: list[0].itemCount } : null))
        .catch(() => { /* non-fatal */ });
    };
    const songEnded = !nowPlaying.isLive && nowPlaying.state === "STOPPED";
    if (!songEnded) { offer(); return; }
    pendingNudgeRef.current = { token, timer: window.setTimeout(offer, QUEUE_RETURN_GRACE_MS) };
  }, [nowPlaying, selectedGroup?.coordinatorId, queue.length, localMode]);
  useEffect(() => () => { if (pendingNudgeRef.current) window.clearTimeout(pendingNudgeRef.current.timer); }, []);

  useEffect(() => { if (vuOpen && !vuSupported) setVuOpen(false); }, [vuOpen, vuSupported]);

  const restoreRecentQueue = async () => {
    if (!recentNudge || !selectedGroup) return;
    const nudge = recentNudge;
    setRecentNudge(null);
    try {
      showNowPlaying(await bridgeApi.restoreRecentQueue(nudge.id, selectedGroup.id));
      notify(`Restored “${nudge.title}”.`);
      void loadQueue(selectedGroup.id);
    } catch (error) {
      notifyError(error, "Couldn't restore the queue");
    }
  };

  const runTransport = async (action: TransportAction) => {
    if (!selectedGroup) return;
    try {
      showNowPlaying(await bridgeApi.transport(selectedGroup.id, action));
    } catch (error) {
      notifyError(error, TRANSPORT_FAILED[action]);
    }
    void loadNowPlaying(selectedGroup.id);
  };

  // Per-group playback state, so the group dropdown can show which rooms are playing
  // and offer a quick play/pause for each. Refreshed on topology change and on open.
  const loadGroupPlayback = useCallback(async (groupList: SonosGroup[]) => {
    const entries = await Promise.all(groupList.map(async (group): Promise<readonly [string, PlaybackState]> => {
      try {
        return [group.id, (await bridgeApi.nowPlaying(group.id)).state];
      } catch {
        return [group.id, "UNKNOWN"];
      }
    }));
    setGroupPlayback(Object.fromEntries(entries));
  }, []);

  useEffect(() => {
    if (groups.length > 0) void loadGroupPlayback(groups);
  }, [groups, loadGroupPlayback]);

  // Keep the selected group's entry live from its (SSE/poll-driven) now-playing updates.
  useEffect(() => {
    if (nowPlaying) setGroupPlayback((current) => ({ ...current, [nowPlaying.groupId]: nowPlaying.state }));
  }, [nowPlaying]);

  const toggleGroupPlayback = useCallback(async (groupId: string, action: TransportAction) => {
    try {
      const next = await bridgeApi.transport(groupId, action);
      setGroupPlayback((current) => ({ ...current, [groupId]: next.state }));
      setNowPlaying((current) => (current && current.groupId === groupId ? next : current));
    } catch (error) {
      notifyError(error, TRANSPORT_FAILED[action]);
    }
  }, [notifyError]);

  const pauseAllGroups = useCallback(async () => {
    localPlayer.pause(); // "all zones" includes the in-browser device
    const targets = groups.filter((group) => groupPlayback[group.id] === "PLAYING");
    await Promise.all(targets.map((group) =>
      bridgeApi.transport(group.id, "pause")
        .then((next) => setGroupPlayback((current) => ({ ...current, [group.id]: next.state })))
        .catch(() => null)
    ));
    setNowPlaying((current) => (current && current.state === "PLAYING" ? { ...current, state: "PAUSED_PLAYBACK" } : current));
  }, [groups, groupPlayback, localPlayer]);

  const runSeek = async (positionSeconds: number) => {
    if (!selectedGroup) return;
    try {
      showNowPlaying(await bridgeApi.seek(selectedGroup.id, positionSeconds));
    } catch (error) {
      notifyError(error, "Couldn't jump to that point in the song");
    }
    void loadNowPlaying(selectedGroup.id);
  };

  // A change to how the room plays (repeat, shuffle, crossfade, sleep timer).
  const changePlayback = async (request: (groupId: string) => Promise<NowPlaying>, failed: string) => {
    if (!selectedGroup) return;
    try {
      showNowPlaying(await request(selectedGroup.id));
    } catch (error) {
      notifyError(error, failed);
    }
  };

  const cycleRepeat = () => {
    const order: RepeatMode[] = ["none", "all", "one"];
    const next = order[(order.indexOf(nowPlaying?.repeat ?? "none") + 1) % order.length];
    return changePlayback((groupId) => bridgeApi.setPlayMode(groupId, next, nowPlaying?.shuffle ?? false), "Couldn't change repeat");
  };

  const toggleShuffle = () =>
    changePlayback((groupId) => bridgeApi.setPlayMode(groupId, nowPlaying?.repeat ?? "none", !(nowPlaying?.shuffle ?? false)), "Couldn't change shuffle");

  const toggleCrossfade = () =>
    changePlayback((groupId) => bridgeApi.setCrossfade(groupId, !(nowPlaying?.crossfade ?? false)), "Couldn't change crossfade");

  const setSleep = (seconds: number) =>
    changePlayback((groupId) => bridgeApi.setSleepTimer(groupId, seconds), "Couldn't set the sleep timer");

  const saveQueueAsPlaylist = async () => {
    if (!selectedGroup) return;
    const name = (await dialogs.prompt({ message: "Save the queue as a playlist", placeholder: "Playlist name", confirmLabel: "Save" }))?.trim();
    if (!name) return;
    try {
      const result = await bridgeApi.savePlaylistFromQueue(name, selectedGroup.id);
      const skip = result.skipped > 0 ? ` (${result.skipped} not from a known source, skipped)` : "";
      notify(`Saved ${result.saved} ${result.saved === 1 ? "track" : "tracks"} to “${result.playlist.name}”${skip}.`);
    } catch (error) {
      notifyError(error, "Couldn't save the queue");
    }
  };

  const clearQueueItems = async () => {
    const count = effectiveQueue.length;
    const place = localMode ? "this device" : selectedGroupOption?.name ?? "this room";
    const confirmed = await dialogs.confirm({
      title: "Clear the queue?",
      message: `${count === 1 ? "The song" : `All ${count} songs`} will be removed from ${place}.`,
      confirmLabel: "Clear",
      tone: "danger"
    });
    if (!confirmed) return;
    if (localMode) { localPlayer.stop(); return; }
    if (!selectedGroup) return;
    try {
      setQueue(await bridgeApi.clearQueue(selectedGroup.id));
    } catch (error) {
      notifyError(error, "Couldn't clear the queue");
    }
  };

  const setZoneVolume = async (zoneId: string, volume: number) => {
    const previous = zoneVolumes[zoneId]?.volume;
    if (!(await confirmVolumeJump(previous, volume))) return;
    try {
      const next = await bridgeApi.volume(zoneId, { volume });
      setZoneVolumes((current) => ({ ...current, [next.id]: next }));
    } catch (error) {
      notifyError(error, VOLUME_FAILED);
    }
  };

  const toggleZoneMute = async (zoneId: string) => {
    const current = zoneVolumes[zoneId];
    try {
      const next = await bridgeApi.volume(zoneId, { muted: !current?.muted });
      setZoneVolumes((existing) => ({ ...existing, [next.id]: next }));
    } catch (error) {
      notifyError(error, current?.muted ? "Couldn't unmute" : "Couldn't mute");
    }
  };

  const setSelectedGroupVolume = async (volume: number) => {
    if (!selectedGroup) return;
    if (!(await confirmVolumeJump(groupVolume?.volume, volume))) return;
    try {
      setGroupVolume(await bridgeApi.setGroupVolume(selectedGroup.id, { volume }));
    } catch (error) {
      notifyError(error, VOLUME_FAILED);
    }
    void loadVolumes(selectedGroup);
  };

  // When the user lowers the volume cap, pull any currently-louder rooms down to it so
  // the ceiling takes effect immediately (and the sliders aren't stuck above their max).
  const enforceVolumeCap = useCallback(async (cap: number) => {
    const overZones = Object.values(zoneVolumes).filter((entry) => entry.volume > cap);
    const lowered = await Promise.all(overZones.map((entry) => bridgeApi.volume(entry.id, { volume: cap }).catch(() => null)));
    setZoneVolumes((current) => {
      const next = { ...current };
      for (const volume of lowered) if (volume) next[volume.id] = volume;
      return next;
    });
    let failed = lowered.includes(null);
    if (selectedGroup && groupVolume && groupVolume.volume > cap) {
      try {
        setGroupVolume(await bridgeApi.setGroupVolume(selectedGroup.id, { volume: cap }));
      } catch {
        failed = true;
      }
      void loadVolumes(selectedGroup);
    }
    if (failed) notify("Couldn't turn every room down to the new limit", false);
  }, [zoneVolumes, selectedGroup, groupVolume, loadVolumes, notify]);

  // The group volume is the rooms' average, and moving it scales each room, so rooms
  // set to different levels stay apart. This sets every room to the group volume.
  const evenOutRoomVolumes = async () => {
    if (!selectedGroup || !groupVolume) return;
    const level = Math.min(groupVolume.volume, maxVolume);
    const furthest = selectedVisibleZones
      .map((zone) => zoneVolumes[zone.id]?.volume)
      .reduce<number | undefined>((far, volume) => volume !== undefined && (far === undefined || Math.abs(volume - level) > Math.abs(far - level)) ? volume : far, undefined);
    if (!(await confirmVolumeJump(furthest, level))) return;
    const results = await Promise.all(selectedVisibleZones.map((zone) => bridgeApi.volume(zone.id, { volume: level }).catch(() => null)));
    setZoneVolumes((current) => {
      const next = { ...current };
      for (const volume of results) {
        if (volume) next[volume.id] = volume;
      }
      return next;
    });
    void loadVolumes(selectedGroup);
  };
  const roomVolumesEven = !!groupVolume && selectedVisibleZones.every((zone) => zoneVolumes[zone.id]?.volume === groupVolume.volume);

  const toggleGroupMute = async () => {
    if (!selectedGroup || !groupVolume) return;
    try {
      setGroupVolume(await bridgeApi.setGroupVolume(selectedGroup.id, { muted: !groupVolume.muted }));
    } catch (error) {
      notifyError(error, groupVolume.muted ? "Couldn't unmute" : "Couldn't mute");
    }
    void loadVolumes(selectedGroup);
  };

  const setPrimaryVolume = async (volume: number) => {
    if (!selectedGroup) return;
    if (selectedVisibleZones.length > 1) {
      await setSelectedGroupVolume(volume);
    } else if (selectedPrimaryZone) {
      await setZoneVolume(selectedPrimaryZone.id, volume);
    }
  };

  const togglePrimaryMute = async () => {
    if (!selectedGroup) return;
    if (selectedVisibleZones.length > 1) {
      await toggleGroupMute();
    } else if (selectedPrimaryZone) {
      await toggleZoneMute(selectedPrimaryZone.id);
    }
  };

  const playQueueItem = async (index: number) => {
    if (!selectedGroup) return;
    try {
      showNowPlaying(await bridgeApi.playQueueIndex(selectedGroup.id, index));
    } catch (error) {
      notifyError(error, "Couldn't play from that song");
    }
    void loadNowPlaying(selectedGroup.id);
  };

  // A queue an edit answered with, while it's still the shown room's.
  const showQueue = (groupId: string, next: QueueItem[]) => {
    if (shownGroupIdRef.current === groupId) setQueue(next);
  };

  const removeQueueItem = async (index: number) => {
    if (!selectedGroup) return;
    const groupId = selectedGroup.id;
    try {
      showQueue(groupId, await bridgeApi.removeQueueTrack(groupId, index));
    } catch (error) {
      notifyError(error, "Couldn't remove the song from the queue");
      void loadQueue(groupId, true);
    }
  };

  const reorderQueueItem = async (from: number, to: number) => {
    if (!selectedGroup || from === to) return;
    // Optimistic: reflect the move immediately, then reconcile with the speaker.
    setQueue((current) => {
      if (from < 0 || to < 0 || from >= current.length || to >= current.length) return current;
      const next = [...current];
      const [moved] = next.splice(from, 1);
      next.splice(to, 0, moved);
      return next;
    });
    const groupId = selectedGroup.id;
    try {
      showQueue(groupId, await bridgeApi.reorderQueueTrack(groupId, from, to));
    } catch (err) {
      notifyError(err, "Couldn't move the song");
      void loadQueue(groupId);
    }
  };

  const queueItemFavorited = (item: QueueItem): boolean =>
    !!(item.sourceId && item.trackId) && favorites.isFavorited(item.sourceId, item.trackId);

  // A live stream is favorited as "radio" (the only kind eligible for presets).
  const queueItemInput = (item: QueueItem, live = false): FavoriteInput | null =>
    item.sourceId && item.trackId
      ? {
          sourceId: item.sourceId, itemId: item.trackId, kind: live ? "radio" : "track",
          title: item.title, artist: item.artist ?? null, album: item.album ?? null, albumArtUri: item.albumArtUri ?? null
        }
      : null;

  const toggleQueueFavorite = async (item: QueueItem, live = false) => {
    const input = queueItemInput(item, live);
    if (!input) return;
    try {
      const nowFavorited = await favorites.toggle(input);
      notify(nowFavorited ? `Favorited “${item.title}”.` : `Removed “${item.title}” from favorites.`);
    } catch (err) {
      notifyError(err, "Couldn't change the favorite");
    }
  };

  const toggleQueuePreset = async (item: QueueItem) => {
    const input = queueItemInput(item, true);
    if (!input) return;
    try {
      const nowPreset = await favorites.togglePreset(input);
      notify(nowPreset ? `Added “${item.title}” to presets.` : `Removed “${item.title}” from presets.`);
    } catch (err) {
      notifyError(err, "Couldn't change the preset");
    }
  };

  // One-tap "tune in": a preset is a single radio track, so play it directly.
  // Inherit the prior transport state — switching from a playing station keeps
  // playing; from a paused/stopped one it loads without auto-starting.
  const playPreset = async (preset: Favorite) => {
    if (!selectedGroup) { notify("Pick a room first.", false); return; }
    try {
      const next = await bridgeApi.playSourceItems(preset.sourceId, { trackIds: [preset.itemId], groupId: selectedGroup.id, mode: "replace", autoplay: effectivePlaying });
      showNowPlaying(next);
      notify(effectivePlaying ? `Tuned in “${preset.title}”.` : `Loaded “${preset.title}”.`);
    } catch (err) {
      notifyError(err, `Couldn't tune in “${preset.title}”`);
    }
  };

  const makeZoneStandalone = async (zoneId: string) => {
    enqueueGroupEdit({ id: randomEditId(), type: "standalone", zoneId });
  };

  const promoteZone = async (zoneId: string) => {
    try {
      setGroupEditBusy(true);
      const snapshot = await bridgeApi.promoteZoneToCoordinator(zoneId);
      applySnapshot(snapshot);
    } catch {
      // swallow; next snapshot event will reconcile state
    } finally {
      setGroupEditBusy(false);
    }
  };

  const processGroupEditQueue = useCallback(async () => {
    if (groupEditProcessingRef.current) return;
    const next = groupEditQueueRef.current.shift();
    if (!next) {
      setGroupEditBusy(false);
      return;
    }
    groupEditProcessingRef.current = true;
    setGroupEditBusy(true);
    try {
      const snapshot = next.type === "join"
        ? await bridgeApi.joinZoneToGroup(next.zoneId, next.groupId)
        : await bridgeApi.makeZoneStandalone(next.zoneId);
      applySnapshot(snapshot);
      if (next.type === "join") setSelectedGroupId(next.groupId);
    } catch (error) {
      notifyError(error, next.type === "join" ? "Couldn't add the room to the group" : "Couldn't take the room out of its group");
    } finally {
      setPendingGroupEdits((current) => current.filter((edit) => edit.id !== next.id));
      groupEditProcessingRef.current = false;
      void processGroupEditQueue();
    }
  }, [applySnapshot, notifyError]);

  const enqueueGroupEdit = useCallback((edit: PendingGroupEdit) => {
    groupEditQueueRef.current.push(edit);
    setPendingGroupEdits((current) => [...current, edit]);
    void processGroupEditQueue();
  }, [processGroupEditQueue]);

  const joinZoneToGroup = async (zoneId: string, groupId: string) => {
    if (isOptimisticGroupId(groupId)) return;
    enqueueGroupEdit({ id: randomEditId(), type: "join", zoneId, groupId });
  };

  const groupOptions = [...buildGroupOptions(displayGroups, groupColors), DEVICE_OPTION];
  const selectedGroupOption = groupOptions.find((option) => option.id === (selectedGroupId || selectedGroup?.id)) ?? groupOptions[0];
  const targetPlayback = { ...groupPlayback, [LOCAL_DEVICE_ID]: (localPlayer.playing ? "PLAYING" : "PAUSED_PLAYBACK") as PlaybackState };

  // "Unite all rooms" in the room menu: every other room joins the selected group, so the
  // house plays one stream in sync (one Spotify account). "Separate rooms" splits the group
  // back into the groups from before (every room alone when there's no "before"); the rooms
  // that split off are quiet. "This device" isn't a room: neither is offered on it.
  const loadGroupLayout = useCallback(async () => {
    try {
      setGroupLayout(parseGroupLayout((await bridgeApi.getPreference(GROUP_LAYOUT_PREF)).value));
    } catch {
      // The menu then offers to split every room off alone.
    }
  }, []);
  useEffect(() => { void loadGroupLayout(); }, [loadGroupLayout]);
  const selectedDisplayGroup = selectedGroup ? displayGroups.find((group) => group.id === selectedGroup.id) : undefined;
  const uniteTargets = selectedDisplayGroup && !isOptimisticGroupId(selectedDisplayGroup.id)
    ? householdZones.filter((zone) => !selectedDisplayGroup.zones.some((member) => member.uuid === zone.uuid))
    : [];
  const roomName = (uuid: string) => householdZones.find((zone) => zone.uuid === uuid)?.name ?? uuid;
  const separation = selectedDisplayGroup && !isOptimisticGroupId(selectedDisplayGroup.id)
    ? separationPlan(selectedDisplayGroup, groupLayout)
    : undefined;
  const separateHint = separation && separation.splits.length > 0 ? separationText(separation, roomName) : undefined;

  const uniteAllRooms = async () => {
    if (!selectedGroup || isOptimisticGroupId(selectedGroup.id) || uniteTargets.length === 0) return;
    const source = selectedGroupOption?.zoneList || selectedGroup.coordinatorName;
    // Show the rooms joined at once; the bridge's answer (a few seconds) replaces this.
    const edits: PendingGroupEdit[] = uniteTargets.map((zone) => ({ id: randomEditId(), type: "join", zoneId: zone.id, groupId: selectedGroup.id }));
    setPendingGroupEdits((current) => [...current, ...edits]);
    try {
      const result = await bridgeApi.uniteAllRooms(selectedGroup.id);
      applySnapshot(result.snapshot);
      setGroupLayout(result.layout);
      // Joining can give the group a new id; stay on it.
      const united = result.snapshot.groups.find((group) => group.coordinatorId === selectedGroup.coordinatorId);
      if (united) setSelectedGroupId(united.id);
      if (result.failed.length > 0) notify(`Couldn't add ${result.failed.join(", ")} to ${source}.`, false);
      else notify(`Every room now plays what ${source} plays.`);
    } catch (error) {
      notifyError(error, "Couldn't unite the rooms");
    } finally {
      setPendingGroupEdits((current) => current.filter((edit) => !edits.includes(edit)));
    }
  };

  const separateRooms = async () => {
    if (!selectedGroup || !separation || separation.splits.length === 0) return;
    // Show the rooms split off at once; the bridge's answer replaces this.
    const edits: PendingGroupEdit[] = separation.splits.flat().map((uuid) => ({ id: randomEditId(), type: "standalone", zoneId: householdZones.find((zone) => zone.uuid === uuid)?.id ?? uuid }));
    const hint = separateHint;
    setPendingGroupEdits((current) => [...current, ...edits]);
    try {
      const result = await bridgeApi.separateRooms(selectedGroup.id);
      applySnapshot(result.snapshot);
      setGroupLayout(result.layout);
      const staying = result.snapshot.groups.find((group) => group.coordinatorId === selectedGroup.coordinatorId);
      if (staying) setSelectedGroupId(staying.id);
      if (result.failed.length > 0) notify(`Couldn't split off ${result.failed.join(", ")}.`, false);
      else if (hint) notify(hint);
    } catch (error) {
      notifyError(error, "Couldn't separate the rooms");
    } finally {
      setPendingGroupEdits((current) => current.filter((edit) => !edits.includes(edit)));
    }
  };
  const primaryVolumeLabel = selectedGroup && selectedVisibleZones.length > 1
    ? `${selectedGroupOption?.name ?? "Group"} group`
    : selectedPrimaryZone?.name ?? "Selected room";

  const toggleQueueCollapsed = () => {
    setQueueCollapsed(!queueCollapsed);
    setLocalPref(QUEUE_COLLAPSED_PREF, !queueCollapsed);
  };
  const togglePlaylistsCollapsed = () => {
    setPlaylistsCollapsed(!playlistsCollapsed);
    setLocalPref(PLAYLISTS_COLLAPSED_PREF, !playlistsCollapsed);
  };
  const toggleHistoryCollapsed = () => {
    setHistoryCollapsed(!historyCollapsed);
    setLocalPref(HISTORY_COLLAPSED_PREF, !historyCollapsed);
  };
  const onPlaylistPlayed = useCallback((next: NowPlaying) => {
    showNowPlaying(next);
    void loadQueue(next.groupId, true);
  }, [loadQueue, showNowPlaying]);

  // ←/→ seek from where the last press aimed while Sonos catches up, so quick presses add up.
  const lastSeekRef = useRef<{ target: number; at: number } | null>(null);
  const seekBy = (seconds: number) => {
    const duration = effectiveProgress.durationSeconds;
    if (view !== "main" || !transportEnabled || duration <= 0) return false;
    const now = Date.now();
    const recent = lastSeekRef.current && now - lastSeekRef.current.at < 1500 ? lastSeekRef.current.target : null;
    const from = recent ?? (effectiveProgress.percent / 100) * duration;
    const target = Math.max(0, Math.min(duration, Math.round(from + seconds)));
    lastSeekRef.current = { target, at: now };
    onSeekTo(target);
  };
  // G and Shift+G step through the rooms in the order the room menu lists them.
  const cycleRoom = (step: number) => {
    if (groupOptions.length < 2) return;
    const index = groupOptions.findIndex((option) => option.id === selectedGroupOption?.id);
    setSelectedGroupId(groupOptions[(index + step + groupOptions.length) % groupOptions.length].id);
  };
  // Keys for the on-screen controls live on the controls (aria-keyshortcuts); these
  // are the ones with no single button. See SHORTCUT_GROUPS for the full list.
  useKeyboardShortcuts({
    ArrowLeft: () => seekBy(-10),
    ArrowRight: () => seekBy(10),
    "Shift+ArrowLeft": () => seekBy(-30),
    "Shift+ArrowRight": () => seekBy(30),
    G: () => cycleRoom(1),
    "Shift+G": () => cycleRoom(-1),
    "Shift+K": () => { void pauseAllGroups(); },
    E: () => { if (view === "editor") return false; navigate("editor"); },
    A: () => { if (!artworkFullscreen) return false; setArtworkFullscreen(false); },
    V: () => { if (!vuOpen) return false; setVuOpen(false); },
    Escape: () => {
      if (vuOpen) setVuOpen(false);
      else if (artworkFullscreen) setArtworkFullscreen(false);
      else if (volumePopoverOpen) setVolumePopoverOpen(false);
      // No screen has a Back button: Esc goes back to Playing from any of them.
      else if (view !== "main") goBack();
      else return false;
    },
    "?": () => setShortcutsOpen(true),
    // The main screen and Music each have a search box that takes "/"; elsewhere, go to the main screen's.
    "/": () => {
      if (view === "main" || view === "browse") return false;
      navigate("main");
      setSearchFocusRequest((count) => count + 1);
    }
  });

  // Off Playing, what the room is playing stays in reach (on Playing it's the whole screen).
  const miniPlayerShown = view !== "main" && !!effectiveNowPlaying?.title;

  return (
    <main className={`app-shell with-tabs${miniPlayerShown ? " with-mini-player" : ""}`}>
      {/* The same header on every screen, so nothing shifts when Settings or the group editor opens. */}
      <header className="topbar compact main">
        <GroupDropdown
          options={groupOptions}
          selectedId={selectedGroupId || selectedGroup?.id}
          selectedOption={selectedGroupOption}
          onSelect={setSelectedGroupId}
          onEditGroups={() => navigate("editor")}
          playback={targetPlayback}
          onTogglePlay={(groupId, playing) => { if (groupId === LOCAL_DEVICE_ID) localPlayer.toggle(); else void toggleGroupPlayback(groupId, playing ? "pause" : "play"); }}
          onPauseAll={() => void pauseAllGroups()}
          onUniteAll={selectedGroup ? () => void uniteAllRooms() : undefined}
          uniteTargets={uniteTargets.map((zone) => zone.name)}
          onSeparate={separateHint ? () => void separateRooms() : undefined}
          separateHint={separateHint}
          onOpen={() => { if (groups.length > 0) void loadGroupPlayback(groups); void loadGroupLayout(); }}
        />
        <div className="topbar-actions">
          <ViewTabs view={view} onSelect={navigate} />
          <button
            className="icon-button topbar-settings"
            type="button"
            title={view === "settings" ? "Close settings (,)" : "Settings (,)"}
            aria-label="Settings"
            aria-keyshortcuts=","
            aria-current={view === "settings" ? "page" : undefined}
            onClick={() => { if (view === "settings") goBack(); else navigate("settings"); }}
          >
            <Settings size={18} />
          </button>
        </div>
      </header>

      {appUpdate.ready ? (
        <div className="restore-nudge" role="status">
          <span className="restore-nudge-text">A new version of MiSonos is ready.</span>
          <div className="restore-nudge-actions">
            <button type="button" className="restore-nudge-restore" onClick={appUpdate.reload}>
              <RefreshCw size={14} /> Reload
            </button>
            <button type="button" className="restore-nudge-dismiss" aria-label="Not now" title="Not now: it loads next time MiSonos opens" onClick={appUpdate.dismiss}>
              <X size={14} />
            </button>
          </div>
        </div>
      ) : null}

      {accessSignedOut ? (
        <div className="restore-nudge" role="alert">
          <span className="restore-nudge-text">Your sign-in has expired, so MiSonos can't reach the speakers.</span>
          <div className="restore-nudge-actions">
            <button type="button" className="restore-nudge-restore" onClick={startAccessSignIn}>
              <LogIn size={14} /> Sign in
            </button>
          </div>
        </div>
      ) : null}

      {recentNudge ? (
        <div className="restore-nudge" role="status">
          <span className="restore-nudge-text">
            Restore your previous queue? <strong>{recentNudge.title}</strong>
            {recentNudge.itemCount ? ` · ${recentNudge.itemCount} ${recentNudge.itemCount === 1 ? "track" : "tracks"}` : ""}
          </span>
          <div className="restore-nudge-actions">
            <button type="button" className="restore-nudge-restore" onClick={() => void restoreRecentQueue()}>
              <RotateCcw size={14} /> Restore
            </button>
            <button type="button" className="restore-nudge-dismiss" aria-label="Dismiss" onClick={() => setRecentNudge(null)}>
              <X size={14} />
            </button>
          </div>
        </div>
      ) : null}

      <section
        className="settings-page browse-page"
        aria-label="Browse"
        hidden={view !== "browse"}
        style={view === "browse" ? undefined : { display: "none" }}
      >
        <SourceBrowser
          active={view === "browse"}
          selectedGroupId={selectedGroupId || selectedGroup?.id}
          selectedGroupName={selectedGroupOption?.name}
          customIcons={customIcons}
          sources={sourceList.list}
          sourcesError={sourceList.error}
          sourcesVersion={sourcesVersion}
          searchSlot={searchSlot}
          onSearch={() => navigate("browse")}
          searchFocusRequest={searchFocusRequest}
          youtubeJob={youtubeJob}
          onYouTubeJob={setYoutubeJob}
        />
      </section>

      {view === "settings" ? (
        <section className="settings-page" aria-label="Settings">
          <section className="queue-panel settings-connection" aria-label="Connection">
            <span className={`status-dot ${state}`} aria-hidden="true" />
            <span className="settings-connection-text" role="status">{message}</span>
            <button type="button" className="settings-connection-action" disabled={state === "loading"} onClick={() => void loadSnapshot(true)}>
              <RefreshCw size={14} aria-hidden="true" /> Rediscover speakers
            </button>
          </section>
          <Locations />
          <Preferences
            showDevPanels={showDevPanels}
            onShowDevPanelsChange={(value) => {
              setShowDevPanels(value);
              setPref(SHOW_DEV_PANELS_PREF, value);
            }}
            noChrome={noChrome}
            onNoChromeChange={(value) => {
              setNoChrome(value);
              setPref(FULLSCREEN_NO_CHROME_PREF, value);
            }}
            queueDragReorder={queueDragReorder}
            onQueueDragReorderChange={(value) => {
              setQueueDragReorder(value);
              setPref(QUEUE_DRAG_REORDER_PREF, value);
            }}
            mediaKeysHere={mediaKeysHere}
            onMediaKeysHereChange={(value) => {
              setMediaKeysHere(value);
              setLocalPref(MEDIA_KEYS_DEVICE_PREF, value);
              // On, the room effect writes this device's room; off, the keys go back to
              // following the last room picked on any device.
              if (!value) setPref(MEDIA_KEYS_GROUP_PREF, "");
            }}
            maxVolume={maxVolume}
            onMaxVolumeChange={(value) => {
              setMaxVolume(value);
              setPref(MAX_VOLUME_PREF, value);
            }}
            onMaxVolumeCommit={(value) => void enforceVolumeCap(value)}
            playlistSources={playlistSources}
            playlistsSource={playlistsSourcePref ?? playlistSource?.source.id ?? "off"}
            onPlaylistsSourceChange={(value) => {
              setPlaylistsSourcePref(value);
              setPref(PLAYLISTS_SOURCE_PREF, value);
            }}
            onShowShortcuts={() => setShortcutsOpen(true)}
          />
          {/* The speakers */}
          <Equalizer zones={householdZones} />
          <Alarms zones={householdZones} />
          <AboutSystem />
          {/* The music sources. The switches come first, so a section they hide never moves the switch. */}
          <MusicSources
            settings={sources.settings}
            toggleError={sources.toggleError}
            customIcons={customIcons}
            onToggle={(sourceId, enabled) => void sources.toggle(sourceId, enabled)}
            onLoginChanged={sourcesChanged}
            onLogoChanged={() => void refreshCustomIcons()}
          />
          {sourceSectionShown(sources.settings, "spotify") ? <SpotifySettings onSourcesChanged={sourcesChanged} /> : null}
          {sourceSectionShown(sources.settings, "youtube-music") ? (
            <YouTubeSettings
              youtubeMusic={sources.settings?.find((source) => source.id === "youtube-music") ?? null}
              sourcesVersion={sourcesVersion}
              onChanged={sourcesChanged}
            />
          ) : null}
          <MusicOrderSettings customIcons={customIcons} sources={sourceList.list ?? []} />
          {sources.settings !== undefined && (!allZonesS2 || showDevPanels) ? (
            <CustomMusicServices zones={householdZones} disabledSourceIds={disabledSourceIds(sources.settings)} />
          ) : null}
          {showDevPanels ? (
            <>
              <MusicServicesDebug />
              <BrowseDebug />
            </>
          ) : null}
          <AppVersion />
        </section>
      ) : view === "editor" ? (
        <section className="editor-page" aria-label="Group editor">
          <Suspense fallback={<div className="empty-panel">Loading group editor...</div>}>
            <GroupEditor
              groups={displayGroups}
              selectedGroupId={selectedGroup?.id}
              busy={groupEditBusy}
              onSelectGroup={setSelectedGroupId}
              onJoinZoneGroup={(zoneId, groupId) => void joinZoneToGroup(zoneId, groupId)}
              onUngroupZone={(zoneId) => void makeZoneStandalone(zoneId)}
              onPromoteZone={(zoneId) => void promoteZone(zoneId)}
              onClose={goBack}
            />
          </Suspense>
        </section>
      ) : view === "library" ? (
        <section className="settings-page" aria-label="Library">
          <Suspense fallback={<div className="empty-panel">Loading library...</div>}>
            <LibraryView
              groups={displayGroups}
              selectedGroupId={selectedGroup?.id}
              onSelectGroup={setSelectedGroupId}
              // The room menu up top picks the room, unless it's on "This device",
              // which the library can't play to: then it needs its own picker.
              showGroupPicker={localMode}
              sources={sources.settings ?? undefined}
              renderSourcePlaylists={(query) => playlistSource ? (
                <PlaylistsPanel
                  key={`${playlistSource.source.id}:${playlistSource.folderId}`}
                  entry={playlistSource}
                  groupId={selectedGroup?.id}
                  localMode={localMode}
                  collapsed={playlistsCollapsed}
                  onToggleCollapsed={togglePlaylistsCollapsed}
                  onPlayed={onPlaylistPlayed}
                  customIcons={customIcons}
                  reloadKey={playlistsReload}
                  filter={query}
                />
              ) : null}
            />
          </Suspense>
        </section>
      ) : view === "main" ? (
      <section className="controller-grid main-view">
        <section className={`now-playing${isLiveStream ? " compact" : ""}`} aria-label="Now playing">
          <div className="artwork-wrap">
            <button
              type="button"
              className="artwork-frame"
              aria-label="Expand album art"
              aria-keyshortcuts="A"
              title="Full-screen album art (A)"
              onClick={() => { setArtworkMetaOpen(true); setArtworkFullscreen(true); }}
            >
              {effectiveNowPlaying?.albumArtUri ? <img src={artSrc(effectiveNowPlaying.albumArtUri)} alt="" /> : (
                <div className="artwork-fallback">
                  <img src="/pwa-512x512.png" alt="MiSonos" draggable={false} />
                </div>
              )}
            </button>
            {vuSupported ? (
              <button type="button" className="artwork-vu" title="VU meter (V)" aria-label="Open VU meter" aria-keyshortcuts="V" onClick={() => setVuOpen(true)}>
                <Gauge size={18} />
              </button>
            ) : null}
          </div>
          <div className="track-copy">
            <p className="eyebrow">{localMode ? "ON THIS DEVICE" : effectiveNowPlaying?.state ?? "UNKNOWN"}</p>
            <h2>{effectiveNowPlaying?.title ?? "Nothing selected"}</h2>
            <p>{[effectiveNowPlaying?.artist, effectiveNowPlaying?.album].filter(Boolean).join(" - ")}</p>
            {!localMode && selectedGroup && nowPlaying ? (
              <NowPlayingActions groupId={selectedGroup.id} nowPlaying={nowPlaying} customIcons={customIcons} onPlayed={onPlaylistPlayed} />
            ) : localMode && activeQueueItem?.sourceId ? (
              <div className="now-playing-actions"><SourceBadge source={activeQueueItem.sourceId} customIcons={customIcons} /></div>
            ) : null}
            {/* Live streams (e.g. TuneIn radio) report no duration and can't be
                seeked, so the scrub bar would be meaningless — hide it entirely. */}
            {effectiveProgress.durationSeconds > 0 && (
              <PlaybackScrubber
                percent={effectiveProgress.percent}
                durationSeconds={effectiveProgress.durationSeconds}
                positionLabel={effectiveProgress.positionLabel}
                durationLabel={effectiveProgress.durationLabel}
                disabled={!transportEnabled}
                onSeek={onSeekTo}
              />
            )}
          </div>
          <div className="transport-row">
            <div className="transport-bar">
              {!isLiveStream && (
                <button className="icon-button large" type="button" title="Previous (P)" aria-label="Previous" aria-keyshortcuts="P" disabled={!transportEnabled} onClick={onPrevTrack}>
                  <SkipBack size={22} />
                </button>
              )}
              <button
                className="icon-button large primary"
                type="button"
                title={effectivePlaying ? "Pause (K)" : "Play (K)"}
                aria-label={effectivePlaying ? "Pause" : "Play"}
                aria-keyshortcuts="K Space"
                disabled={!transportEnabled}
                onClick={onPlayPause}
              >
                {effectivePlaying ? <Pause size={22} /> : <Play size={24} />}
              </button>
              {!isLiveStream && (
                <button className="icon-button large" type="button" title="Next (N)" aria-label="Next" aria-keyshortcuts="N" disabled={!transportEnabled} onClick={onNextTrack}>
                  <SkipForward size={22} />
                </button>
              )}
            </div>
            {!localMode ? (
            <div className="transport-modes">
              {isLiveStream ? (
                <>
                  <button
                    className={`icon-button mode${activeItemFavorited ? " active" : ""}`}
                    type="button"
                    title={activeItemFavorited ? "Remove favorite (F)" : "Add favorite (F)"}
                    aria-label="Toggle favorite"
                    aria-keyshortcuts="F"
                    disabled={!activeItemPinnable}
                    onClick={() => activeQueueItem && void toggleQueueFavorite(activeQueueItem, true)}
                  >
                    <Heart size={16} fill={activeItemFavorited ? "currentColor" : "none"} />
                  </button>
                  <button
                    className={`icon-button mode${activeItemPreset ? " active" : ""}`}
                    type="button"
                    title={activeItemPreset ? "Remove preset (Shift+F)" : "Save as preset (Shift+F)"}
                    aria-label="Toggle preset"
                    aria-keyshortcuts="Shift+F"
                    disabled={!activeItemPinnable}
                    onClick={() => activeQueueItem && void toggleQueuePreset(activeQueueItem)}
                  >
                    <Star size={16} fill={activeItemPreset ? "currentColor" : "none"} />
                  </button>
                </>
              ) : (
                <>
                  <button
                    className={`icon-button mode${nowPlaying?.repeat && nowPlaying.repeat !== "none" ? " active" : ""}`}
                    type="button"
                    title={`${nowPlaying?.repeat === "one" ? "Repeat one" : nowPlaying?.repeat === "all" ? "Repeat all" : "Repeat off"} (R)`}
                    aria-label="Cycle repeat mode"
                    aria-keyshortcuts="R"
                    disabled={!selectedGroup}
                    onClick={() => void cycleRepeat()}
                  >
                    {nowPlaying?.repeat === "one" ? <Repeat1 size={16} /> : <Repeat size={16} />}
                  </button>
                  <button
                    className={`icon-button mode${nowPlaying?.shuffle ? " active" : ""}`}
                    type="button"
                    title={nowPlaying?.shuffle ? "Shuffle on (S)" : "Shuffle off (S)"}
                    aria-label="Toggle shuffle"
                    aria-keyshortcuts="S"
                    disabled={!selectedGroup}
                    onClick={() => void toggleShuffle()}
                  >
                    <Shuffle size={16} />
                  </button>
                  <button
                    className={`icon-button mode${nowPlaying?.crossfade ? " active" : ""}`}
                    type="button"
                    title={nowPlaying?.crossfade ? "Crossfade on (C)" : "Crossfade off (C)"}
                    aria-label="Toggle crossfade"
                    aria-keyshortcuts="C"
                    disabled={!selectedGroup}
                    onClick={() => void toggleCrossfade()}
                  >
                    <Blend size={16} />
                  </button>
                </>
              )}
              <SleepTimer
                remainingSeconds={nowPlaying?.sleepTimerSeconds}
                disabled={!selectedGroup}
                onSet={(seconds) => void setSleep(seconds)}
              />
            </div>
            ) : null}
          </div>
          <div className="playback-volume">
            <VolumeControl
              label={localMode ? "This device" : primaryVolumeLabel}
              value={effectiveVolumeValue}
              muted={effectiveMuted}
              maxVolume={maxVolume}
              disabled={localMode ? !localPlayer.active : !primaryVolume}
              onChange={onPrimaryVolume}
              onMute={onPrimaryMute}
              shortcuts
              swallowFirstAdjustment={!localMode && selectedVisibleZones.length > 1 && !volumePopoverOpen}
              onSliderPointerDown={() => {
                if (!localMode && selectedVisibleZones.length > 1) setVolumePopoverOpen(true);
              }}
            />
            {!localMode && selectedGroup && selectedVisibleZones.length > 1 && volumePopoverOpen ? (
              <div className="volume-popover" role="dialog" aria-label="Room volumes">
                <div className="volume-popover-heading">
                  <strong>Room Volume</strong>
                  <div className="volume-popover-actions">
                    <button
                      type="button"
                      title="Set every room to the group volume"
                      disabled={!groupVolume || roomVolumesEven}
                      onClick={() => void evenOutRoomVolumes()}
                    >
                      Even out
                    </button>
                    <button type="button" aria-label="Close room volumes" onClick={() => setVolumePopoverOpen(false)}>Close</button>
                  </div>
                </div>
                {/* On a phone this screen covers the main slider, so the whole group's volume is here too. */}
                <div className="volume-popover-row volume-popover-group">
                  <div>
                    <strong>Whole group</strong>
                    <small>Moves every room, keeping their balance</small>
                  </div>
                  <VolumeControl
                    label="Whole group"
                    value={groupVolume?.volume ?? 0}
                    muted={groupVolume?.muted ?? false}
                    maxVolume={maxVolume}
                    disabled={!groupVolume}
                    onChange={(volume) => void setSelectedGroupVolume(volume)}
                    onMute={() => void toggleGroupMute()}
                  />
                </div>
                {selectedVisibleZones.map((zone) => (
                  <div className="volume-popover-row" key={zone.id}>
                    <div>
                      <strong>{zone.name}</strong>
                    </div>
                    <VolumeControl
                      label={zone.name}
                      value={zoneVolumes[zone.id]?.volume ?? 0}
                      muted={zoneVolumes[zone.id]?.muted ?? false}
                      maxVolume={maxVolume}
                      disabled={!zoneVolumes[zone.id]}
                      onChange={(volume) => setZoneVolume(zone.id, volume)}
                      onMute={() => toggleZoneMute(zone.id)}
                    />
                  </div>
                ))}
              </div>
            ) : null}
          </div>
        </section>

        {/* Music's search box, rendered here by SourceBrowser; Enter shows the results in Music. */}
        <div className="main-search" ref={setSearchSlot} />

        {showPresets && (
          <section className="presets-panel" aria-label="Radio presets">
            <div className="section-heading"><h2>Presets</h2></div>
            <div className="presets-grid">
              {favorites.presets.map((preset, index) => {
                const playing = !!activeQueueItem?.sourceId && activeQueueItem.sourceId === preset.sourceId && activeQueueItem.trackId === preset.itemId;
                const shortcut = index < 9 ? `Shift+${index + 1}` : undefined;
                return (
                  <button
                    key={`${preset.sourceId}:${preset.itemId}`}
                    type="button"
                    className={`preset-tile${playing ? " active" : ""}`}
                    title={`Tune in ${preset.title}${shortcut ? ` (${shortcut})` : ""}`}
                    aria-label={`Tune in ${preset.title}`}
                    aria-keyshortcuts={shortcut}
                    disabled={!selectedGroup}
                    onClick={() => void playPreset(preset)}
                  >
                    {preset.albumArtUri
                      ? <img src={artSrc(preset.albumArtUri)} alt="" loading="lazy" />
                      : <span className="preset-tile-fallback" aria-hidden="true">{preset.title.slice(0, 2)}</span>}
                    <span className="preset-tile-label">{preset.title}</span>
                  </button>
                );
              })}
            </div>
          </section>
        )}

        {!isLiveStream && (
        <section className="queue-panel" aria-label="Queue">
          <CollapsibleHeading title="Queue" collapsed={queueCollapsed} onToggle={toggleQueueCollapsed} shortcut="Q" what="the queue">
            <button
              className="icon-button compact"
              type="button"
              title="Save queue as playlist (Shift+Q)"
              aria-label="Save queue as playlist"
              aria-keyshortcuts="Shift+Q"
              disabled={effectiveQueue.length === 0 || localMode || !selectedGroup}
              onClick={() => void saveQueueAsPlaylist()}
            >
              <Plus size={16} />
            </button>
            <button
              className="icon-button compact"
              type="button"
              title="Clear queue (Shift+Delete)"
              aria-label="Clear queue"
              aria-keyshortcuts="Shift+Delete Shift+Backspace"
              disabled={effectiveQueue.length === 0 || (!localMode && !selectedGroup)}
              onClick={() => void clearQueueItems()}
            >
              <Trash2 size={16} />
            </button>
            <span>{effectiveQueue.length}</span>
          </CollapsibleHeading>
          {queueCollapsed ? null : !localMode && queueState === "loading" ? (
            <div className="empty-panel">Loading queue...</div>
          ) : !localMode && queueState === "error" ? (
            <div className="empty-panel error-panel">
              <span>{queueError}</span>
              <button type="button" onClick={() => selectedGroup && void loadQueue(selectedGroup.id)}>Retry</button>
            </div>
          ) : effectiveQueue.length === 0 ? (
            <div className="empty-panel">{localMode ? "Nothing playing on this device yet." : "No queue items for this group."}</div>
          ) : (
            <QueueList
              queue={effectiveQueue}
              activeIndex={effectiveActiveIndex}
              isPlaying={effectivePlaying}
              onPlay={(index) => onQueuePlay(index)}
              onTogglePlay={onPlayPause}
              onRemove={(index) => onQueueRemove(index)}
              onReorder={onQueueReorder}
              dragReorder={queueDragReorder}
              isFavorite={queueItemFavorited}
              onFavorite={(item) => void toggleQueueFavorite(item)}
            />
          )}
        </section>
        )}

        <HistoryPanel
          groupId={selectedGroup?.id}
          localMode={localMode}
          collapsed={historyCollapsed}
          onToggleCollapsed={toggleHistoryCollapsed}
          onPlayed={onPlaylistPlayed}
          change={historyChange}
          customIcons={customIcons}
        />
      </section>
      ) : null}
      {/* Stays in sight above the mini-player and the tabs while the page scrolls. */}
      {notice ? (
        <div className={`app-notice browse-status service-result ${notice.ok ? "ok" : "error"}`} role={notice.ok ? "status" : "alert"}>{notice.text}</div>
      ) : null}
      {miniPlayerShown && effectiveNowPlaying?.title ? (
        <MiniPlayer
          title={effectiveNowPlaying.title}
          subtitle={effectiveNowPlaying.artist || effectiveNowPlaying.album || undefined}
          albumArtUri={effectiveNowPlaying.albumArtUri}
          roomName={selectedGroupOption?.name}
          roomColor={selectedGroupOption?.device ? undefined : selectedGroupOption?.color}
          playing={effectivePlaying}
          enabled={transportEnabled}
          live={isLiveStream}
          percent={effectiveProgress.durationSeconds > 0 ? effectiveProgress.percent : 0}
          onOpen={() => navigate("main")}
          onPlayPause={onPlayPause}
          onNext={onNextTrack}
        />
      ) : null}

      {artworkFullscreen && nowPlaying?.albumArtUri ? (
        <div className="artwork-overlay" role="dialog" aria-label="Now playing artwork" onClick={() => setArtworkFullscreen(false)}>
          {!noChrome ? (
            <div className="artwork-overlay-top">
              {!artworkMetaOpen ? (
                <button type="button" className="vu-icon-btn" aria-label="Show track info" title="Show info" onClick={(event) => { event.stopPropagation(); setArtworkMetaOpen(true); }}>
                  <Info size={20} />
                </button>
              ) : null}
              <button type="button" className="vu-icon-btn" aria-label="Close" title="Close" onClick={(event) => { event.stopPropagation(); setArtworkFullscreen(false); }}>
                <X size={22} />
              </button>
            </div>
          ) : null}
          <img src={artSrc(nowPlaying.albumArtUri)} alt="" />
          {!noChrome && artworkMetaOpen ? (
            <div className="artwork-overlay-meta">
              <h2>{nowPlaying.title}</h2>
              <p>{[nowPlaying.artist, nowPlaying.album].filter(Boolean).join(" - ")}</p>
              <button type="button" className="vu-hide artwork-meta-hide" aria-label="Hide track info" title="Hide info" onClick={(event) => { event.stopPropagation(); setArtworkMetaOpen(false); }}>
                <X size={16} />
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
      {vuOpen ? (
        <VuMeter
          // Local "this device": tap the already-playing audio. Sonos: read the
          // bridge-decoded level stream for the active track (no second download).
          getAnalysers={localMode ? localPlayer.getAnalysers : undefined}
          meterUrl={!localMode && activeQueueItem?.sourceId && activeQueueItem?.trackId
            ? apiUrl(`/api/meter/${encodeURIComponent(activeQueueItem.sourceId)}/${encodeURIComponent(activeQueueItem.trackId)}`)
            : null}
          getPosition={() => {
            const base = parseSonosTime(nowPlaying?.position);
            if (nowPlaying?.state !== "PLAYING") return base;
            const updatedAt = nowPlaying?.updatedAt ? Date.parse(nowPlaying.updatedAt) : NaN;
            return base + (Number.isFinite(updatedAt) ? Math.max(0, (serverNow() - updatedAt) / 1000) : 0);
          }}
          isLive={isLiveStream}
          isPlaying={effectivePlaying}
          noChrome={noChrome}
          title={effectiveNowPlaying?.title}
          subtitle={[effectiveNowPlaying?.artist, effectiveNowPlaying?.album].filter(Boolean).join(" — ") || undefined}
          onClose={() => setVuOpen(false)}
        />
      ) : null}
      {shortcutsOpen ? <ShortcutHelp onClose={() => setShortcutsOpen(false)} /> : null}
    </main>
  );
}

interface SourceBrowserProps {
  /** Music is on screen (it stays mounted, hidden, the rest of the time). */
  active: boolean;
  selectedGroupId?: string;
  /** The picked room's name as the room picker shows it, for "Plays it on …". */
  selectedGroupName?: string;
  customIcons: Record<string, string>;
  /** The running, switched-on sources; null until known. */
  sources: SourceDescriptor[] | null;
  /** Why the sources couldn't be read, if they couldn't. */
  sourcesError: string;
  sourcesVersion: number;
  /** Where the search box goes: a slot on the main screen, present while it shows. */
  searchSlot: HTMLElement | null;
  /** A search was submitted; its results show here, in Music. */
  onSearch: () => void;
  /** Bumped to focus the search box once it's on screen. */
  searchFocusRequest: number;
  /** The latest YouTube import, told about under the search box. */
  youtubeJob: YouTubeImportJob | null;
  onYouTubeJob: (job: YouTubeImportJob | null) => void;
}

interface BrowseCrumb {
  id: string;
  title: string;
}

function BrowseThumb({ src }: { src?: string }) {
  const [failed, setFailed] = useState(false);
  if (!src || failed) return <span className="browse-thumb browse-thumb-empty" aria-hidden="true">♪</span>;
  return <img className="browse-thumb" src={artSrc(src)} alt="" loading="lazy" onError={() => setFailed(true)} />;
}

function SourceBrowser({ active, selectedGroupId, selectedGroupName, customIcons, sources, sourcesError, sourcesVersion, searchSlot, onSearch, searchFocusRequest, youtubeJob, onYouTubeJob }: SourceBrowserProps) {
  const [chosenSourceId, setChosenSourceId] = useState<string | null>(() => readLocalPref(LAST_SOURCE_PREF));
  // "This device" can't play a source that plays only through the speakers (Spotify):
  // it's greyed out, and Music shows the first source that can play here instead,
  // going back to the chosen one when a room is picked again.
  const deviceBlocked = useMemo(
    () => selectedGroupId === LOCAL_DEVICE_ID ? speakerOnlySources(sources ?? []) : {},
    [selectedGroupId, sources]
  );
  const sourceId = shownSourceId(sources ?? [], chosenSourceId, deviceBlocked);
  const sourceInitializedRef = useRef(false);
  const favorites = useFavorites();
  const localPlayer = useLocalPlayer();
  const [menu, setMenu] = useState<{ item: SourceBrowseItem; x: number; y: number } | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [menuPos, setMenuPos] = useState<{ left: number; top: number } | null>(null);
  // The action menu opens at the click point, which is near the right edge for the
  // "…" button — nudge it back on-screen after measuring its rendered size.
  useLayoutEffect(() => {
    if (!menu) { setMenuPos(null); return; }
    const rect = menuRef.current?.getBoundingClientRect();
    if (!rect) return;
    const margin = 8;
    let left = menu.x;
    let top = menu.y;
    const overflowX = rect.right - (window.innerWidth - margin);
    if (overflowX > 0) left -= overflowX;
    const overflowY = rect.bottom - (window.innerHeight - margin);
    if (overflowY > 0) top -= overflowY;
    setMenuPos({ left: Math.max(margin, left), top: Math.max(margin, top) });
  }, [menu]);
  const [addTo, setAddTo] = useState<SourceBrowseItem | null>(null);

  const persistSourceId = useCallback((id: string) => {
    setChosenSourceId(id);
    setPref(LAST_SOURCE_PREF, id);
  }, []);
  // Each Sonos Spotify login (Mia, Pepe) is a Spotify button of its own: it picks which
  // login what's played from Music goes to. Browsing is the same Spotify account either way.
  const spotifyProfiles = useSpotifyProfiles(!!sources?.some((source) => source.id === "spotify"), active);
  // The Spotify login whose library Music shows: its own connected account, if it has one.
  const browseProfile = sourceId === "spotify" ? spotifyProfiles.selectedKey : undefined;
  // Wait for the logins before the first Spotify browse, so it doesn't show the wrong library first.
  const browseReady = sourceId !== "spotify" || spotifyProfiles.loaded;
  // Cached per login too: two logins' "Playlists" are different lists.
  const browseKey = useCallback((id: string | undefined) => `${sourceId}:${browseProfile ? `${browseProfile}|` : ""}${id ?? "root"}`, [sourceId, browseProfile]);
  const spotifyVariants: SourceVariant[] = spotifyProfiles.profiles.map((profile) => ({
    key: profile.key,
    label: profile.label,
    title: profile.title,
    selected: profile.key === spotifyProfiles.selectedKey,
    onSelect: () => {
      if (profile.key === spotifyProfiles.selectedKey) return;
      spotifyProfiles.choose(profile).catch((err: unknown) => {
        setStatus({ ok: false, message: err instanceof Error ? err.message : "Couldn't switch the Spotify login" });
      });
    }
  }));
  const [stack, setStack] = useState<BrowseCrumb[]>([]);
  const crumbsRef = useRef<HTMLElement | null>(null);
  const [refreshNonce, setRefreshNonce] = useState(0);
  // Session cache of browse results, keyed by source + container id; evicted per-key
  // by the refresh button so revisiting a level is instant.
  const browseCache = useRef<Map<string, Awaited<ReturnType<typeof bridgeApi.browseSource>>>>(new Map());
  // The top-level folders (Playlists, Liked Songs…) open in place, like the cards on the
  // other screens. Which ones are open is kept per source and login.
  const [openFolders, setOpenFolders] = useState<Record<string, string[]>>(readOpenFolders);
  const rootKey = browseKey(undefined);
  const openHere = openFolders[rootKey] ?? [];
  const toggleFolder = useCallback((id: string) => {
    setOpenFolders((current) => {
      const next = toggleEntry(current, rootKey, id);
      saveOpenFolders(next);
      return next;
    });
  }, [rootKey]);
  // A list's sections (a search's Songs and Albums, YouTube Music's shelves) fold too, like
  // Library's. Which ones are folded is kept per list: the browse key it's shown under.
  const [foldedSections, setFoldedSections] = useState<Record<string, string[]>>(readFoldedSections);
  const toggleSection = useCallback((list: string, section: SourceBrowseItem) => {
    setFoldedSections((current) => {
      const next = toggleEntry(current, list, sectionKeyOf(section));
      saveFoldedSections(next);
      return next;
    });
  }, []);
  const loadFolder = useCallback(async (id: string, fresh: boolean) => {
    const key = browseKey(id);
    const cached = browseCache.current.get(key);
    if (cached && !fresh) return cached;
    if (!sourceId) throw new Error("Pick a source first");
    const next = await bridgeApi.browseSource(sourceId, id, browseProfile);
    browseCache.current.set(key, next);
    return next;
  }, [sourceId, browseProfile, browseKey]);

  // Keep the current location (rightmost crumb) in view as the trail grows.
  useEffect(() => {
    const el = crumbsRef.current;
    if (el) el.scrollLeft = el.scrollWidth;
  }, [stack]);
  useEffect(() => {
    const onAuthChange = (event: Event) => {
      const changed = (event as CustomEvent<{ sourceId?: string }>).detail?.sourceId;
      // Evict the changed source's cached entries regardless of what's currently
      // selected, so switching back to it doesn't serve a stale (pre-auth-change)
      // list. Only force an immediate refetch when that source is on screen.
      if (changed) {
        for (const key of [...browseCache.current.keys()]) {
          if (key.startsWith(`${changed}:`)) browseCache.current.delete(key);
        }
        if (changed === sourceId) setRefreshNonce((n) => n + 1);
      } else {
        browseCache.current.clear();
        setRefreshNonce((n) => n + 1);
      }
    };
    window.addEventListener("misonos:source-auth-changed", onAuthChange);
    return () => window.removeEventListener("misonos:source-auth-changed", onAuthChange);
  }, [sourceId]);

  // The backend can drop YouTube Music cookies on its own (a 401/403 expires them),
  // possibly triggered from another tab/device. Poll auth status INDEPENDENTLY of the
  // selected source so the baseline never resets and the transition is caught wherever
  // it happens; on a drop, fire the event that evicts the (source-keyed) YT cache.
  const lastCookieAuthRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    let cancelled = false;
    const check = async () => {
      try {
        const status = await bridgeApi.sourceAuthStatus("youtube-music");
        if (cancelled) return;
        const prev = lastCookieAuthRef.current;
        lastCookieAuthRef.current = status.cookieAuth;
        const dropped = prev === "signed-in" && status.cookieAuth === "signed-out";
        // First sample: if already signed-out but we still hold cached YT entries,
        // they may be stale signed-in results from before — evict them too.
        const staleFirstSample = prev === undefined && status.cookieAuth === "signed-out"
          && [...browseCache.current.keys()].some((key) => key.startsWith("youtube-music:"));
        if (dropped || staleFirstSample) {
          window.dispatchEvent(new CustomEvent("misonos:source-auth-changed", { detail: { sourceId: "youtube-music" } }));
        }
      } catch { /* transient — ignore */ }
    };
    void check();
    const interval = window.setInterval(() => void check(), 60000);
    const onVisible = () => { if (document.visibilityState === "visible") void check(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => { cancelled = true; window.clearInterval(interval); document.removeEventListener("visibilitychange", onVisible); };
  }, []);

  const [data, setData] = useState<Awaited<ReturnType<typeof bridgeApi.browseSource>> | null>(null);
  // Settings → Order in Music, read again each time Music comes on screen.
  const [sectionOrders, setSectionOrders] = useState<Record<string, string[]>>(() => readLocalPref(SEARCH_SECTION_ORDER_PREF) ?? {});
  const [folderOrders, setFolderOrders] = useState<Record<string, string[]>>(() => readLocalPref(FOLDER_ORDER_PREF) ?? {});
  useEffect(() => {
    if (!active) return undefined;
    let cancelled = false;
    setSectionOrders(readLocalPref(SEARCH_SECTION_ORDER_PREF) ?? {});
    setFolderOrders(readLocalPref(FOLDER_ORDER_PREF) ?? {});
    void loadPref(SEARCH_SECTION_ORDER_PREF).then((value) => { if (!cancelled && value) setSectionOrders(value); });
    void loadPref(FOLDER_ORDER_PREF).then((value) => { if (!cancelled && value) setFolderOrders(value); });
    return () => { cancelled = true; };
  }, [active]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [playing, setPlaying] = useState<string | null>(null);
  const [status, setStatus] = useState<{ ok: boolean; message: string } | null>(null);
  useEffect(() => {
    if (!status) return undefined;
    const timeout = window.setTimeout(() => setStatus(null), status.ok ? 3500 : 6000);
    return () => window.clearTimeout(timeout);
  }, [status]);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchActive, setSearchActive] = useState(false);
  const [searchType, setSearchType] = useState<"song" | "artist" | "album">("song");
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const handledFocusRequestRef = useRef(searchFocusRequest);
  useEffect(() => {
    if (!searchSlot || searchFocusRequest === handledFocusRequestRef.current) return;
    handledFocusRequestRef.current = searchFocusRequest;
    searchInputRef.current?.focus();
  }, [searchSlot, searchFocusRequest]);

  const activeSource = sources?.find((entry) => entry.id === sourceId);
  const supportsSearch = activeSource?.capabilities?.includes("search") ?? false;
  const supportsTypedSearch = sourceId === "youtube-music";

  // A pasted YouTube link isn't searched for: YouTubeLinkPanel, under the box, plays it
  // (streamed, saved nowhere) or downloads it into Navidrome, on the picked room.
  const [youtube, setYoutube] = useState<YouTubeImportStatus | null>(null);
  useEffect(() => {
    void bridgeApi.youtubeStatus().then(setYoutube).catch(() => setYoutube(null));
  }, [sourcesVersion]);
  // Only while YouTube Music is on as a source (Settings → Music sources): with it
  // off, a pasted link is just searched for like anything else.
  const youtubeLinks = Boolean(youtube?.available) && !!sources?.some((entry) => entry.id === "youtube-music");
  const queryIsYouTube = youtubeLinks && isYouTubeLink(searchQuery);
  // "This device" isn't a Sonos room: the songs are then only saved to the playlist.
  const youtubeGroupId = selectedGroupId && selectedGroupId !== LOCAL_DEVICE_ID ? selectedGroupId : undefined;
  const changeQuery = (value: string) => setSearchQuery(value);
  const clearQuery = useCallback(() => setSearchQuery(""), [setSearchQuery]);
  // How the latest download is going, once the box no longer holds its link.
  const youtubeLine = !queryIsYouTube && youtubeJob
    ? {
        text: describeImport(youtubeJob, youtube?.playlist ?? "YouTube"),
        tone: youtubeJob.status === "failed" ? "error" : "info",
        dismissable: youtubeJob.status !== "resolving" && youtubeJob.status !== "running",
        stoppable: youtubeJob.status === "running" && Boolean(youtubeJob.channel) && !youtubeJob.stopping
      }
    : null;
  const youtubeLineView = youtubeLine ? (
    <p className={`youtube-import-line ${youtubeLine.tone}`} role="status">
      <span>{youtubeLine.text}</span>
      {youtubeLine.stoppable && youtubeJob ? (
        <button
          type="button"
          className="icon-button compact"
          aria-label="Stop the download"
          title="Stop the download"
          onClick={() => void bridgeApi.stopYouTubeImport(youtubeJob.id).then(onYouTubeJob).catch(() => undefined)}
        >
          <Square size={14} />
        </button>
      ) : null}
      {youtubeLine.dismissable ? (
        <button type="button" className="icon-button compact" aria-label="Dismiss" onClick={() => onYouTubeJob(null)}>
          <X size={14} />
        </button>
      ) : null}
    </p>
  ) : null;
  const supportsPin = activeSource?.capabilities?.includes("pin") ?? false;
  // Spotify plays through Sonos's own Spotify link, so there's no stream for "This device".
  const sonosOnly = activeSource?.capabilities?.includes("sonos-only") ?? false;

  const [pinnedIds, setPinnedIds] = useState<Set<string>>(new Set());
  useEffect(() => {
    if (!sourceId || !supportsPin) { setPinnedIds(new Set()); return; }
    let cancelled = false;
    void bridgeApi.sourceSubscriptions(sourceId)
      .then((result) => { if (!cancelled) setPinnedIds(new Set(result.ids)); })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, [sourceId, supportsPin, refreshNonce]);

  const togglePin = useCallback(async (item: SourceBrowseItem) => {
    if (!sourceId) return;
    const pinned = pinnedIds.has(item.id);
    setPinnedIds((prev) => {
      const next = new Set(prev);
      if (pinned) next.delete(item.id); else next.add(item.id);
      return next;
    });
    try {
      await bridgeApi.pinSource(sourceId, item.id, !pinned);
      // Pinned shows drive the root + New Episodes lists, so refetch those next time.
      browseCache.current.delete(`${sourceId}:root`);
      browseCache.current.delete(`${sourceId}:new`);
    } catch {
      // Revert on failure.
      setPinnedIds((prev) => {
        const next = new Set(prev);
        if (pinned) next.add(item.id); else next.delete(item.id);
        return next;
      });
    }
  }, [sourceId, pinnedIds]);

  const youtubeLink = useYouTubeLink({
    url: queryIsYouTube ? searchQuery.trim() : "",
    status: youtube,
    groupId: youtubeGroupId,
    groupName: youtubeGroupId ? selectedGroupName : undefined,
    onJob: onYouTubeJob,
    onStarted: clearQuery
  });

  const searchHistory = useSearchHistory();
  const rememberSearch = searchHistory.add;
  const runSearch = useCallback(async (overrideType?: "song" | "artist" | "album", text = searchQuery) => {
    const query = text.trim();
    if (!sourceId || !query) return;
    rememberSearch(query);
    setLoading(true);
    setError("");
    setSearchActive(true);
    setStack([]); // search is a fresh context — drop the browse breadcrumb trail
    const type = supportsTypedSearch ? (overrideType ?? searchType) : undefined;
    try {
      const next = await bridgeApi.searchSource(sourceId, query, type, browseProfile);
      setData(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Search failed");
    } finally {
      setLoading(false);
    }
  }, [sourceId, searchQuery, searchType, supportsTypedSearch, browseProfile, rememberSearch]);

  const submitLink = () => {
    rememberSearch(searchQuery);
    void youtubeLink.submit();
  };
  // A past search picked from the list under a search box runs again. A YouTube link only
  // goes back into the box: playing or downloading it is still to choose.
  const pickSearch = (text: string, onRun?: () => void) => {
    setSearchQuery(text);
    if (!supportsSearch || (youtubeLinks && isYouTubeLink(text))) return;
    void runSearch(undefined, text);
    onRun?.();
  };

  const clearSearch = useCallback(() => {
    setSearchQuery("");
    setSearchActive(false);
    setData(null);
  }, []);

  useEffect(() => {
    if (sourcesError) setError(sourcesError);
  }, [sourcesError]);

  useEffect(() => {
    if (!sources || sources.length === 0) return;
    if (!sourceInitializedRef.current) {
      // First list: prefer the shared bridge value (falling back to the local cache),
      // so a source picked on another device carries over here.
      sourceInitializedRef.current = true;
      void loadPref(LAST_SOURCE_PREF).then((preferred) => {
        persistSourceId(preferred && sources.some((entry) => entry.id === preferred) ? preferred : sources[0].id);
      });
      return;
    }
    // The chosen source was switched off or stopped: show the first one instead.
    if (!chosenSourceId || !sources.some((entry) => entry.id === chosenSourceId)) persistSourceId(sources[0].id);
  }, [sources, chosenSourceId, persistSourceId]);

  // Another source on screen (picked, or swapped in for "This device"): start it from the top.
  // The search text stays: it's likely meant for the new source.
  const shownSourceRef = useRef(sourceId);
  useEffect(() => {
    const before = shownSourceRef.current;
    shownSourceRef.current = sourceId;
    if (!before || !sourceId || before === sourceId) return;
    setStack((current) => current.length > 0 ? [] : current);
    setSearchActive(false);
    setData(null);
  }, [sourceId]);

  // Music scrolls with the page, like Library: another list (a step in or back, a search)
  // starts at the top. A screen change scrolls up on its own (viewHistory); while Music is
  // hidden (a source picked in the main screen's search card), the page stays put.
  useLayoutEffect(() => {
    if (active && window.scrollY > 0) window.scrollTo({ top: 0, left: 0, behavior: "instant" });
  }, [stack, searchActive, active]);

  // Another login is another library: start it from the top.
  const shownProfileRef = useRef(browseProfile);
  useEffect(() => {
    const before = shownProfileRef.current;
    shownProfileRef.current = browseProfile;
    if (before && browseProfile && before !== browseProfile) setStack([]);
  }, [browseProfile]);

  useEffect(() => {
    if (!sourceId || searchActive || !browseReady) return;
    // Ignore a stale in-flight response when the view changes again before it lands,
    // so a slow browse can't overwrite a newer one (e.g. navigating back to root).
    let cancelled = false;
    const id = stack.length > 0 ? stack[stack.length - 1].id : undefined;
    const cacheKey = browseKey(id);
    // Show cached results instantly on revisit; the refresh button evicts the key so
    // it refetches (e.g. to regenerate a Supermix). Browse results rarely change
    // moment-to-moment, so caching avoids a slow round-trip on every navigation.
    const cached = browseCache.current.get(cacheKey);
    if (cached) {
      setData(cached);
      setLoading(false);
      setError("");
      return;
    }
    setLoading(true);
    setError("");
    void (async () => {
      try {
        const next = await bridgeApi.browseSource(sourceId, id, browseProfile);
        if (cancelled) return;
        browseCache.current.set(cacheKey, next);
        setData(next);
      } catch (err) {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : "Failed to browse");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [sourceId, stack, searchActive, refreshNonce, browseReady, browseKey, browseProfile]);

  // From inside an open top-level folder, the path starts at that folder.
  const drill = useCallback((item: { id: string; title: string }, folder?: { id: string; title: string }) => {
    setSearchActive(false);
    setStack((current) => [
      ...current,
      ...(folder ? [{ id: folder.id, title: folder.title }] : []),
      { id: item.id, title: item.title }
    ]);
  }, []);

  const pop = useCallback((targetIndex: number) => {
    setStack((current) => current.slice(0, targetIndex));
  }, []);

  // Favorites are global; load once into a Set so rows can show favorited state.
  const isFavorited = (item: SourceBrowseItem): boolean => !!sourceId && favorites.isFavorited(sourceId, item.id);

  const toggleFavorite = useCallback(async (item: SourceBrowseItem) => {
    if (!sourceId) return;
    // Album rows can be containers (e.g. YouTube Music `album:…`) or kind "album".
    // The source flags live streams explicitly → favorite those as "radio".
    const kind = item.kind === "album" || item.id.startsWith("album:")
      ? "album"
      : item.isLive ? "radio" : "track";
    try {
      const nowFavorited = await favorites.toggle({
        sourceId, itemId: item.id, kind, title: item.title, subtitle: item.subtitle, artist: item.artist, album: item.album, albumArtUri: item.albumArtUri
      });
      setStatus({ ok: true, message: nowFavorited ? `Favorited “${item.title}”.` : `Removed “${item.title}” from favorites.` });
    } catch (err) {
      setStatus({ ok: false, message: err instanceof Error ? err.message : "Could not update favorite" });
    }
  }, [sourceId, favorites]);

  // Expand a browse item to playable LocalTracks (single track, or an album/container's
  // children) for the "This device" target.
  const buildLocalTracks = useCallback(async (item: SourceBrowseItem): Promise<LocalTrack[]> => {
    if (!sourceId) return [];
    if (item.kind === "playable") {
      return [{ sourceId, trackId: item.id, title: item.title, artist: item.artist, album: item.album, albumArtUri: item.albumArtUri }];
    }
    const expansion = await bridgeApi.browseSource(sourceId, item.id);
    return expansion.items
      .filter((entry) => entry.kind === "playable")
      .map((entry) => ({ sourceId, trackId: entry.id, title: entry.title, artist: entry.artist, album: entry.album, albumArtUri: entry.albumArtUri }));
  }, [sourceId]);

  const verbFor = (mode: "replace" | "next" | "end") => mode === "replace" ? "Playing" : mode === "next" ? "Queued next:" : "Queued at end:";

  const enqueueAll = useCallback(async (mode: "replace" | "next" | "end", items: SourceBrowseItem[]) => {
    if (!sourceId || !selectedGroupId) {
      setStatus({ ok: false, message: "Pick a target first." });
      return;
    }
    setPlaying(`all:${mode}`);
    setStatus(null);
    try {
      if (selectedGroupId === LOCAL_DEVICE_ID && sonosOnly) {
        setStatus({ ok: false, message: `${activeSource?.name ?? "This source"} plays only on Sonos speakers.` });
        return;
      }
      if (selectedGroupId === LOCAL_DEVICE_ID) {
        const tracks: LocalTrack[] = items
          .filter((entry) => entry.kind === "playable").slice(0, 100)
          .map((entry) => ({ sourceId, trackId: entry.id, title: entry.title, artist: entry.artist, album: entry.album, albumArtUri: entry.albumArtUri }));
        if (tracks.length === 0) { setStatus({ ok: false, message: "No playable tracks in this view." }); return; }
        localPlayer.enqueue(tracks, mode);
        setStatus({ ok: true, message: `${verbFor(mode)} ${tracks.length} tracks on this device.` });
        return;
      }
      const allTrackIds = items.filter((entry) => entry.kind === "playable").map((entry) => entry.id).slice(0, 100);
      if (allTrackIds.length === 0) { setStatus({ ok: false, message: "No playable tracks in this view." }); return; }
      await bridgeApi.playSourceItems(sourceId, { trackIds: allTrackIds, groupId: selectedGroupId, mode });
      setStatus({ ok: true, message: `${verbFor(mode)} ${allTrackIds.length} tracks.` });
    } catch (err) {
      setStatus({ ok: false, message: err instanceof Error ? err.message : "Action failed" });
    } finally {
      setPlaying(null);
    }
  }, [sourceId, selectedGroupId, localPlayer, sonosOnly, activeSource?.name]);

  const enqueueItem = useCallback(async (item: SourceBrowseItem, mode: "replace" | "next" | "end") => {
    if (!sourceId || !selectedGroupId) {
      setStatus({ ok: false, message: "Pick a target first." });
      return;
    }
    setPlaying(`${item.id}:${mode}`);
    setStatus(null);
    try {
      if (selectedGroupId === LOCAL_DEVICE_ID && sonosOnly) {
        setStatus({ ok: false, message: `${activeSource?.name ?? "This source"} plays only on Sonos speakers.` });
        return;
      }
      if (selectedGroupId === LOCAL_DEVICE_ID) {
        const tracks = await buildLocalTracks(item);
        if (tracks.length === 0) { setStatus({ ok: false, message: `“${item.title}” has no playable tracks.` }); return; }
        localPlayer.enqueue(tracks, mode);
        const label = tracks.length === 1 ? `“${item.title}”` : `${tracks.length} tracks from “${item.title}”`;
        setStatus({ ok: true, message: `${verbFor(mode)} ${label} on this device.` });
        return;
      }
      let trackIds: string[];
      if (item.kind === "playable") {
        trackIds = [item.id];
      } else if (item.playId) {
        // Queued whole in one call (Sonos expands a Spotify album or playlist itself).
        trackIds = [item.playId];
      } else {
        const expansion = await bridgeApi.browseSource(sourceId, item.id, browseProfile);
        trackIds = expansion.items.filter((entry) => entry.kind === "playable").map((entry) => entry.id);
        if (trackIds.length === 0) {
          setStatus({ ok: false, message: `“${item.title}” has no playable tracks.` });
          return;
        }
      }
      await bridgeApi.playSourceItems(sourceId, { trackIds, groupId: selectedGroupId, mode });
      const label = trackIds.length === 1 || item.playId ? `“${item.title}”` : `${trackIds.length} tracks from “${item.title}”`;
      setStatus({ ok: true, message: `${verbFor(mode)} ${label}.` });
    } catch (err) {
      setStatus({ ok: false, message: err instanceof Error ? err.message : "Action failed" });
    } finally {
      setPlaying(null);
    }
  }, [sourceId, selectedGroupId, buildLocalTracks, localPlayer, sonosOnly, activeSource?.name, browseProfile]);

  // Song radio from a song in the list: that song, then songs like it, in place of the queue.
  const startRadio = useCallback(async (item: SourceBrowseItem) => {
    if (!sourceId || !selectedGroupId) {
      setStatus({ ok: false, message: "Pick a target first." });
      return;
    }
    if (selectedGroupId === LOCAL_DEVICE_ID) {
      setStatus({ ok: false, message: "A song radio plays on the speakers: pick a room first." });
      return;
    }
    setPlaying(`${item.id}:radio`);
    setStatus({ ok: true, message: `Finding songs like “${item.title}”…` });
    try {
      const result = await bridgeApi.startSongRadio(selectedGroupId, { sourceId, trackId: item.id, title: item.title, artist: item.artist });
      setStatus({ ok: true, message: songRadioMessage(result) });
    } catch (err) {
      setStatus({ ok: false, message: err instanceof Error ? err.message : "Couldn't start the song radio" });
    } finally {
      setPlaying(null);
    }
  }, [sourceId, selectedGroupId]);

  // At the top of a source, its plain folders open in place (BrowseFolder); deeper down,
  // and in search results, a folder opens as its own list with a path back.
  const atRoot = stack.length === 0 && !searchActive;
  // The top-level folders, or a search's sections, in the order picked in Settings for
  // this source and Spotify login.
  const shownItems = useMemo(() => {
    const items = data?.items ?? [];
    if (!sourceId) return items;
    if (searchActive) return orderSearchSections(items, savedOrder(sectionOrders, sourceId, browseProfile));
    return stack.length === 0 ? orderFolders(items, savedOrder(folderOrders, sourceId, browseProfile)) : items;
  }, [data, searchActive, stack.length, sourceId, sectionOrders, folderOrders, browseProfile]);
  const isFolder = (item: SourceBrowseItem) => item.kind === "container" && !item.albumArtUri && !(supportsPin && item.id.startsWith("show:"));

  // "Play all" for a list of two or more songs.
  const renderBulk = (items: SourceBrowseItem[]) => {
    const playableCount = items.filter((entry) => entry.kind === "playable").length;
    if (playableCount < 2) return null;
    const enqueueLimit = Math.min(playableCount, 100);
    return (
      <div className="browse-bulk">
        <span>{playableCount > 100 ? `Bulk actions act on first 100 of ${playableCount}` : `${playableCount} tracks`}</span>
        <div className="browse-bulk-actions">
          <button type="button" disabled={playing !== null || !selectedGroupId} onClick={() => void enqueueAll("replace", items)}>
            <Play size={14} /> Play all ({enqueueLimit})
          </button>
          <button type="button" disabled={playing !== null || !selectedGroupId} onClick={() => void enqueueAll("next", items)}>
            <ListPlus size={14} /> Play next
          </button>
          <button type="button" disabled={playing !== null || !selectedGroupId} onClick={() => void enqueueAll("end", items)}>
            <ListEnd size={14} /> Add to end
          </button>
        </div>
      </div>
    );
  };

  // One row of a list; folder is the open top-level folder it sits in, if any.
  const renderItem = (item: SourceBrowseItem, index: number, folder?: SourceBrowseItem): ReactNode => {
    // Sources (notably YouTube Music) can repeat an id across shelves, so the
    // list index is part of the key — duplicate keys make React keep stale rows.
    const itemKey = `${item.id}-${index}`;
    if (item.kind === "container") {
      // A followable podcast show (id "show:…") always shows a thumb row with a
      // follow toggle — even without art — so it can be (un)followed from any
      // list. Other art-bearing containers (albums/artists/playlists) get a
      // thumb row too; purely navigational folders (Home, New Episodes) stay a
      // plain button.
      const isFollowable = supportsPin && item.id.startsWith("show:");
      // Album containers (e.g. YouTube Music `album:…`) can be favorited.
      const isAlbumContainer = item.id.startsWith("album:");
      return (
        <li key={itemKey}>
          {item.albumArtUri || isFollowable ? (
            <div className="browse-track">
              <BrowseThumb src={item.albumArtUri} />
              <button type="button" className="browse-drill-inline" onClick={() => drill(item, folder)}>
                <span>{item.title}</span>
                {item.subtitle ? <small>{item.subtitle}</small> : null}
              </button>
              {isFollowable ? (
                <button
                  type="button"
                  className={`browse-action${pinnedIds.has(item.id) ? " pinned" : ""}`}
                  title={pinnedIds.has(item.id) ? "Unfollow" : "Follow"}
                  aria-label={pinnedIds.has(item.id) ? `Unfollow ${item.title}` : `Follow ${item.title}`}
                  aria-pressed={pinnedIds.has(item.id)}
                  onClick={() => void togglePin(item)}
                >
                  <Pin size={16} fill={pinnedIds.has(item.id) ? "currentColor" : "none"} />
                </button>
              ) : null}
              {isAlbumContainer ? (
                <button
                  type="button"
                  className={`browse-action${isFavorited(item) ? " pinned" : ""}`}
                  title={isFavorited(item) ? "Unfavorite album" : "Favorite album"}
                  aria-label={isFavorited(item) ? `Unfavorite ${item.title}` : `Favorite ${item.title}`}
                  aria-pressed={isFavorited(item)}
                  onClick={() => void toggleFavorite(item)}
                >
                  <Heart size={16} fill={isFavorited(item) ? "currentColor" : "none"} />
                </button>
              ) : null}
            </div>
          ) : (
            <button type="button" className="browse-drill" onClick={() => drill(item, folder)}>
              <span>{item.title}</span>
              {item.subtitle ? <small>{item.subtitle}</small> : null}
            </button>
          )}
        </li>
      );
    }
    const subtitle = item.kind === "album"
      ? item.subtitle
      : [item.artist, item.album].filter(Boolean).join(" · ") + (item.durationSeconds ? ` · ${formatDuration(item.durationSeconds)}` : "");
    const isAlbum = item.kind === "album";
    return (
      <li key={itemKey}>
        <div className="browse-track">
          <BrowseThumb src={item.albumArtUri} />
          {isAlbum ? (
            <button type="button" className="browse-drill-inline" onClick={() => drill(item, folder)}>
              <span>{item.title}</span>
              {subtitle ? <small>{subtitle}</small> : null}
            </button>
          ) : (
            <div className="browse-track-meta">
              <span>{item.title}</span>
              {subtitle ? <small>{subtitle}</small> : null}
            </div>
          )}
          <div className="browse-actions">
            <button
              type="button"
              className="browse-action"
              title={isAlbum ? "Play this concert (replace queue)" : "Play now (replace queue)"}
              aria-label="Play now"
              disabled={playing !== null || !selectedGroupId}
              onClick={() => void enqueueItem(item, "replace")}
            >
              {playing === `${item.id}:replace` ? "…" : <Play size={14} />}
            </button>
            <button
              type="button"
              className="browse-action"
              title="More actions"
              aria-label="More actions"
              onClick={(event) => setMenu({ item, x: event.clientX, y: event.clientY })}
            >
              <MoreHorizontal size={14} />
            </button>
          </div>
        </div>
      </li>
    );
  };

  const renderRows = (items: SourceBrowseItem[], folder?: SourceBrowseItem) => (
    <ol className="browse-list">{items.map((item, index) => renderItem(item, index, folder))}</ol>
  );
  // A list's rows under its "Play all" bar.
  const renderBlock = (items: SourceBrowseItem[], folder?: SourceBrowseItem) => (
    <div className="browse-block">
      {renderBulk(items)}
      {renderRows(items, folder)}
    </div>
  );
  const isFolded = (list: string, section: SourceBrowseItem) => foldedSections[list]?.includes(sectionKeyOf(section)) ?? false;

  // An open top-level folder's items, in its card; its sections (YouTube Music's shelves) fold as rows.
  const renderFolderItems = (items: SourceBrowseItem[], folder: SourceBrowseItem): ReactNode => {
    const { head, sections } = splitSections(items);
    if (sections.length === 0) return renderBlock(items, folder);
    const list = browseKey(folder.id);
    return (
      <div className="browse-block">
        {head.length > 0 ? renderBlock(head, folder) : null}
        {sections.map(({ section, items: rows }, index) => {
          const folded = isFolded(list, section);
          return (
            <div className="browse-block" key={`${section.id}-${index}`}>
              <CollapsibleHeading row title={section.title} what={section.title} collapsed={folded} onToggle={() => toggleSection(list, section)}>
                <span>{rows.length}</span>
              </CollapsibleHeading>
              {folded ? null : rows.length === 0 ? <div className="empty-panel">No items.</div> : renderBlock(rows, folder)}
            </div>
          );
        })}
      </div>
    );
  };

  // The list on screen as cards, like Library's sections: each top-level folder, and each
  // section of a list (a search's Songs, Albums…), is a card of its own that folds. Rows
  // outside them (an album's songs) share a plain card.
  const shownList = searchActive ? browseKey("?search") : browseKey(stack[stack.length - 1]?.id);
  const shownName = searchActive ? "Search results" : stack[stack.length - 1]?.title ?? activeSource?.name ?? "Music";
  const renderCards = (): ReactNode => {
    const message = (content: ReactNode) => <section className="queue-panel" aria-label={shownName}>{content}</section>;
    if (error) return message(<div className="empty-panel error-panel"><span>{error}</span></div>);
    if (!data) return loading ? message(<div className="empty-panel">Loading…</div>) : null;
    if (shownItems.length === 0) return message(<div className="empty-panel">No items.</div>);
    const { head, sections } = splitSections(shownItems);
    const cards: ReactNode[] = [];
    let rows: SourceBrowseItem[] = [];
    const addRows = () => {
      if (rows.length > 0) cards.push(<section className="queue-panel" key={`rows-${cards.length}`} aria-label={shownName}>{renderBlock(rows)}</section>);
      rows = [];
    };
    head.forEach((item, index) => {
      if (!atRoot || !isFolder(item)) {
        rows.push(item);
        return;
      }
      addRows();
      cards.push(
        <BrowseFolder
          key={`${rootKey}|${item.id}-${index}`}
          folder={item}
          open={openHere.includes(item.id)}
          onToggle={() => toggleFolder(item.id)}
          cached={browseCache.current.get(browseKey(item.id))}
          load={loadFolder}
          renderItems={(items) => renderFolderItems(items, item)}
        />
      );
    });
    addRows();
    sections.forEach(({ section, items: sectionRows }, index) => {
      const folded = isFolded(shownList, section);
      cards.push(
        <CollapsibleCard
          key={`${shownList}|${section.id}-${index}`}
          title={section.title}
          what={section.title}
          count={sectionRows.length}
          collapsed={folded}
          onToggle={() => toggleSection(shownList, section)}
        >
          {sectionRows.length === 0 ? <div className="empty-panel">No items.</div> : renderBlock(sectionRows)}
        </CollapsibleCard>
      );
    });
    return cards;
  };

  if (sources && sources.length === 0) {
    return (
      <section className="queue-panel">
        <div className="empty-panel">No browse sources are running. Start a source service (e.g. <code>npm run dev:grateful</code>), or turn one back on under Settings → Music sources.</div>
      </section>
    );
  }

  return (
    <>
    <section className="queue-panel browse-top" aria-label="Source browser">

      <div className="browse-controls">
        <div className="browse-source">
          <span>Source</span>
          <SourceTabs
            sources={sources ?? []}
            value={sourceId}
            onChange={(id) => { persistSourceId(id); setStack([]); clearSearch(); }}
            customIcons={customIcons}
            variants={spotifyVariants.length > 0 ? { spotify: spotifyVariants } : undefined}
            disabled={deviceBlocked}
          />
        </div>
      </div>
      {searchSlot ? createPortal(
        <>
        <form
          className="main-search-form"
          role="search"
          aria-label="Search music"
          onSubmit={(event) => {
            event.preventDefault();
            if (queryIsYouTube) {
              submitLink();
              return;
            }
            if (!supportsSearch || !searchQuery.trim()) return;
            void runSearch();
            onSearch();
          }}
        >
          {/* Switching source keeps what's typed: it's likely meant for the new source. */}
          <SourcePicker
            sources={sources ?? []}
            value={sourceId}
            onChange={(id) => { persistSourceId(id); setStack([]); setSearchActive(false); setData(null); }}
            customIcons={customIcons}
            disabled={deviceBlocked}
          />
          <SearchHistoryBox className="main-search-field" history={searchHistory} query={searchQuery} onPick={(text) => pickSearch(text, onSearch)}>
            <Search size={18} aria-hidden="true" />
            <input
              ref={searchInputRef}
              type="search"
              value={searchQuery}
              onChange={(event) => changeQuery(event.target.value)}
              placeholder={supportsSearch
                ? `Search ${activeSource?.name ?? "music"}${youtubeLinks ? " or paste a YouTube link" : ""}`
                : youtubeLinks ? "Paste a YouTube link" : `${activeSource?.name ?? "This source"} has no search`}
              aria-label={`Search ${activeSource?.name ?? "music"}`}
              aria-keyshortcuts="/"
              enterKeyHint="search"
              autoComplete="off"
              disabled={!supportsSearch && !youtubeLinks}
            />
          </SearchHistoryBox>
          {searchActive ? (
            <button type="button" onClick={clearSearch} className="browse-search-clear">Clear</button>
          ) : null}
        </form>
        <YouTubeLinkPanel controller={youtubeLink} />
        {youtubeLineView}
        </>,
        searchSlot
      ) : null}

      {/* Music's own box; it shares the query with the one on the main screen. */}
      {supportsSearch ? (
        <div className="browse-search-label">
          <span>Search</span>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (queryIsYouTube) submitLink();
              else void runSearch();
            }}
            style={{ display: "flex", gap: 6 }}
          >
            <SearchHistoryBox history={searchHistory} query={searchQuery} onPick={(text) => pickSearch(text)}>
              <input
                type="search"
                value={searchQuery}
                onChange={(event) => changeQuery(event.target.value)}
                placeholder={`Search ${activeSource?.name ?? ""}${youtubeLinks ? " or paste a YouTube link" : ""}`}
                aria-label={`Search ${activeSource?.name ?? "music"}`}
                aria-keyshortcuts="/"
                enterKeyHint="search"
                autoComplete="off"
              />
            </SearchHistoryBox>
            {searchActive ? (
              <button type="button" onClick={clearSearch} className="browse-search-clear">Clear</button>
            ) : null}
          </form>
          <YouTubeLinkPanel controller={youtubeLink} />
          {youtubeLineView}
          {supportsTypedSearch ? (
            <div className="browse-search-types" role="tablist">
              {([
                { value: "artist", label: "Artists" },
                { value: "song", label: "Songs" },
                { value: "album", label: "Albums" }
              ] as const).map((entry) => (
                <button
                  key={entry.value}
                  type="button"
                  role="tab"
                  aria-selected={searchType === entry.value}
                  className={searchType === entry.value ? "selected" : undefined}
                  onClick={() => {
                    setSearchType(entry.value);
                    if (searchQuery.trim()) void runSearch(entry.value);
                  }}
                >
                  {entry.label}
                </button>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}

      {stack.length > 0 ? (
        <nav className="browse-crumbs" aria-label="Path" ref={crumbsRef}>
          <button type="button" className="browse-crumb-reset" aria-label="Return to root" onClick={() => pop(0)}>
            <X size={14} />
          </button>
          {stack.map((crumb, index) => (
            <span className="browse-crumb-item" key={`${crumb.id}-${index}`}>
              <span className="browse-crumb-sep" aria-hidden="true">/</span>
              <button type="button" onClick={() => pop(index + 1)}>{crumb.title}</button>
            </span>
          ))}
          <button
            type="button"
            className="browse-crumb-refresh"
            title="Refresh"
            aria-label="Refresh"
            disabled={loading}
            onClick={() => {
              const id = stack.length > 0 ? stack[stack.length - 1].id : undefined;
              browseCache.current.delete(browseKey(id));
              setRefreshNonce((nonce) => nonce + 1);
            }}
          >
            <RefreshCw size={14} className={loading ? "spin" : undefined} />
          </button>
        </nav>
      ) : null}
    </section>

    {renderCards()}

    {/* Stays in sight above the mini-player while the page scrolls. */}
    {status ? (
      <div className={`browse-status service-result ${status.ok ? "ok" : "error"}`} role="status">{status.message}</div>
    ) : null}

    {menu ? (
      <>
        <div className="action-menu-backdrop" onClick={() => setMenu(null)} onContextMenu={(event) => { event.preventDefault(); setMenu(null); }} />
        <div ref={menuRef} className="action-menu" style={{ left: menuPos?.left ?? menu.x, top: menuPos?.top ?? menu.y }} role="menu">
          <button type="button" className="action-menu-item" onClick={() => { void enqueueItem(menu.item, "next"); setMenu(null); }}>
            <ListPlus size={16} /> <span className="action-menu-item-label"><span>Play next</span></span>
          </button>
          <button type="button" className="action-menu-item" onClick={() => { void enqueueItem(menu.item, "end"); setMenu(null); }}>
            <ListEnd size={16} /> <span className="action-menu-item-label"><span>Add to end</span></span>
          </button>
          {menu.item.kind === "playable" && !menu.item.isLive ? (
            <button
              type="button"
              className="action-menu-item"
              title="This song, then songs like it, in place of the queue"
              disabled={playing !== null}
              onClick={() => { void startRadio(menu.item); setMenu(null); }}
            >
              <RadioTower size={16} /> <span className="action-menu-item-label"><span>Start radio</span></span>
            </button>
          ) : null}
          <button type="button" className="action-menu-item" onClick={() => { void toggleFavorite(menu.item); setMenu(null); }}>
            <Heart size={16} fill={isFavorited(menu.item) ? "currentColor" : "none"} />
            <span className="action-menu-item-label"><span>{isFavorited(menu.item) ? "Unfavorite" : "Favorite"}</span></span>
          </button>
          <button type="button" className="action-menu-item" onClick={() => { setAddTo(menu.item); setMenu(null); }}>
            <Plus size={16} /> <span className="action-menu-item-label"><span>Add to playlist</span></span>
          </button>
        </div>
      </>
    ) : null}

    {addTo && sourceId ? (
      <AddToPlaylistModal
        sourceId={sourceId}
        item={{ id: addTo.id, kind: addTo.kind, title: addTo.title, artist: addTo.artist, album: addTo.album, durationSeconds: addTo.durationSeconds }}
        onClose={() => setAddTo(null)}
        onDone={(message) => setStatus({ ok: true, message })}
      />
    ) : null}
    </>
  );
}

interface MusicSourcesProps {
  settings: SourceSettings;
  toggleError: string;
  customIcons: Record<string, string>;
  onToggle: (sourceId: string, enabled: boolean) => void;
  /** Navidrome's login changed: it may have appeared or vanished. */
  onLoginChanged: () => void;
  /** A source's own logo was uploaded or reset. */
  onLogoChanged: () => void;
}

// The on/off switch of every source the bridge knows. A switched-off source is gone
// from Music and its own Settings (Spotify, YouTube, Navidrome's login, registration).
// A switched-on source's row also takes a logo of your own.
function MusicSources({ settings, toggleError, customIcons, onToggle, onLoginChanged, onLogoChanged }: MusicSourcesProps) {
  const [logoBusy, setLogoBusy] = useState<string | null>(null);
  const [logoError, setLogoError] = useState("");
  const logoInputs = useRef<Record<string, HTMLInputElement | null>>({});

  const changeLogo = useCallback(async (sourceId: string, action: () => Promise<unknown>, failure: string) => {
    setLogoBusy(sourceId);
    setLogoError("");
    try {
      await action();
      onLogoChanged();
    } catch (err) {
      setLogoError(err instanceof Error ? err.message : failure);
    } finally {
      setLogoBusy(null);
    }
  }, [onLogoChanged]);

  const uploadLogo = (sourceId: string, file: File | undefined) => {
    if (!file) return;
    if (!file.type.startsWith("image/")) { setLogoError("Please choose an image file."); return; }
    void changeLogo(sourceId, () => bridgeApi.uploadSourceIcon(sourceId, file), "Upload failed");
  };

  if (!settings?.length) return null;
  return (
    <SettingsSection id="music-sources" title="Music sources">
      <p className="pref-hint">
        Switch a source off to hide it from Music on every device, along with its settings here. Favorites, playlists
        and queued tracks from it still play. The upload button puts a logo of your own on a source: SVG, PNG, JPEG,
        WebP or GIF, up to 2 MB.
      </p>
      {toggleError ? <div className="service-result error">{toggleError}</div> : null}
      {logoError ? <div className="service-result error">{logoError}</div> : null}
      <div className="source-toggles">
        {settings.map((source) => {
          const switchId = `source-switch-${source.id}`;
          const busy = logoBusy === source.id;
          return (
            <Fragment key={source.id}>
              <div className={source.enabled ? "pref-row source-toggle" : "pref-row source-toggle off"}>
                <label className="source-toggle-name" htmlFor={switchId}>
                  <ServiceIcon sourceId={source.id} customVersion={customIcons[source.id]} />
                  <span className="pref-label">
                    <strong>{source.name}</strong>
                    {source.available ? null : <small>Not running or not configured</small>}
                  </span>
                </label>
                <span className="source-toggle-actions">
                  {source.enabled ? (
                    <>
                      <input
                        ref={(element) => { logoInputs.current[source.id] = element; }}
                        type="file"
                        accept="image/png,image/jpeg,image/svg+xml,image/webp,image/gif"
                        hidden
                        onChange={(event) => { uploadLogo(source.id, event.target.files?.[0]); event.target.value = ""; }}
                      />
                      <button
                        type="button"
                        className="browse-action"
                        title="Upload logo"
                        aria-label={`Upload logo for ${source.name}`}
                        disabled={busy}
                        onClick={() => logoInputs.current[source.id]?.click()}
                      >
                        <Upload size={15} />
                      </button>
                      {customIcons[source.id] ? (
                        <button
                          type="button"
                          className="browse-action"
                          title="Reset to the default logo"
                          aria-label={`Reset ${source.name} logo`}
                          disabled={busy}
                          onClick={() => void changeLogo(source.id, () => bridgeApi.deleteSourceIcon(source.id), "Reset failed")}
                        >
                          <RotateCcw size={15} />
                        </button>
                      ) : null}
                    </>
                  ) : null}
                  <input
                    id={switchId}
                    type="checkbox"
                    role="switch"
                    aria-label={`Show ${source.name}`}
                    checked={source.enabled}
                    onChange={(event) => onToggle(source.id, event.target.checked)}
                  />
                </span>
              </div>
              {source.id === "navidrome" && source.enabled ? <NavidromeLogin onChanged={onLoginChanged} /> : null}
            </Fragment>
          );
        })}
      </div>
    </SettingsSection>
  );
}

interface CustomMusicServicesProps {
  zones: SonosZone[];
  /** Switched-off sources, which have nothing to register. */
  disabledSourceIds: ReadonlySet<string>;
}

function CustomMusicServices({ zones, disabledSourceIds }: CustomMusicServicesProps) {
  const [presets, setPresets] = useState<Awaited<ReturnType<typeof bridgeApi.customServicePresets>> | null>(null);
  const [discovered, setDiscovered] = useState<Awaited<ReturnType<typeof bridgeApi.musicServices>> | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [zoneByPreset, setZoneByPreset] = useState<Record<string, string>>({});
  const [hostByPreset, setHostByPreset] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [results, setResults] = useState<Record<string, { ok: boolean; message: string }>>({});

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const [nextPresets, nextDiscovered] = await Promise.all([
        bridgeApi.customServicePresets(),
        bridgeApi.musicServices().catch(() => null)
      ]);
      setPresets(nextPresets);
      setDiscovered(nextDiscovered);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const registeredNames = useMemo(() => new Set(discovered?.services.map((service) => service.name.toLowerCase()) ?? []), [discovered]);
  // True only when the WHOLE household is confirmed S2 (a Sonos household is
  // uniformly S1 or S2). On S2 the customsd page is gone and registration is
  // neither possible nor needed — MiSonos plays every source directly. every()
  // (not some()) + a non-empty guard so a not-yet-discovered zone can't wrongly
  // suppress registration on an S1 system. The bridge still decides per target
  // zone, and reports registrationUnavailable if a stray S2 register slips through.
  const allZonesS2 = useMemo(() => zones.length > 0 && zones.every((zone) => zone.swGen === 2), [zones]);

  const register = useCallback(async (presetId: string) => {
    if (!presets) return;
    const preset = presets.find((entry) => entry.id === presetId);
    if (!preset) return;
    const zoneId = zoneByPreset[presetId] ?? zones[0]?.id;
    if (!zoneId) {
      setResults((current) => ({ ...current, [presetId]: { ok: false, message: "No reachable speakers" } }));
      return;
    }
    setBusy(presetId);
    setResults((current) => {
      const { [presetId]: _omit, ...rest } = current;
      void _omit;
      return rest;
    });
    try {
      const hostOverride = hostByPreset[presetId]?.trim();
      const result = await bridgeApi.registerCustomService({
        presetId,
        zoneId,
        hostOverride: hostOverride || undefined
      });
      const ok = result.status === 200 || !!result.registrationUnavailable;
      const trimmedBody = result.body.length > 600 ? `${result.body.slice(0, 600)}…` : result.body;
      setResults((current) => ({
        ...current,
        [presetId]: {
          ok,
          message: result.status === 200
            ? `Registered as ${preset.name} via ${result.attemptedUri}. Open the Sonos app and add it from “Add a Service.”`
            : result.registrationUnavailable
              ? `No registration needed — ${preset.name} plays directly on S2. (S2 firmware has no customsd page.)`
              : `Speaker ${result.speakerIp} returned HTTP ${result.status} from its customsd page.\n${trimmedBody}`
        }
      }));
      await load();
    } catch (err) {
      setResults((current) => ({ ...current, [presetId]: { ok: false, message: err instanceof Error ? err.message : "Failed" } }));
    } finally {
      setBusy(null);
    }
  }, [presets, zoneByPreset, hostByPreset, zones, load]);

  const renderCard = (preset: NonNullable<typeof presets>[number]) => {
    const isRegistered = registeredNames.has(preset.name.toLowerCase());
    const result = results[preset.id];
    const chosenZone = zoneByPreset[preset.id] ?? zones[0]?.id ?? "";
    const hostOverride = hostByPreset[preset.id] ?? "";
    const effectiveUri = hostOverride
      ? `http://${hostOverride}:${preset.port}${preset.path ?? "/"}`
      : preset.uri ?? "(no LAN IP detected — set host override)";
    return (
      <article key={preset.id} className="custom-service-card">
        <header>
          <div>
            <h3>{preset.name}</h3>
            <small>{preset.description}</small>
          </div>
          <span className={isRegistered || allZonesS2 ? "service-status registered" : "service-status pending"}>
            {isRegistered ? "Registered" : allZonesS2 ? "Plays directly" : "Not registered"}
          </span>
        </header>
        <dl>
          <dt>Endpoint</dt>
          <dd><code style={{ wordBreak: "break-all" }}>{effectiveUri}</code></dd>
          <dt>Auth</dt>
          <dd>{preset.authType}</dd>
          <dt>Poll</dt>
          <dd>{preset.pollInterval}s</dd>
        </dl>
        {allZonesS2 ? (
          <p className="custom-service-note">
            Registering on the speaker isn’t available on S2 firmware (Sonos removed the customsd page) — and isn’t needed. MiSonos streams this directly with full metadata.
          </p>
        ) : (
          <div className="custom-service-controls">
            <label>
              <span>Register on speaker</span>
              <select value={chosenZone} onChange={(event) => setZoneByPreset((current) => ({ ...current, [preset.id]: event.target.value }))}>
                {zones.map((zone) => (
                  <option key={zone.id} value={zone.id}>{zone.name} ({zone.ipAddress})</option>
                ))}
              </select>
            </label>
            <label>
              <span>Host override (optional)</span>
              <input
                value={hostOverride}
                onChange={(event) => setHostByPreset((current) => ({ ...current, [preset.id]: event.target.value }))}
                placeholder={preset.detectedHostIp ?? "192.168.x.x"}
              />
            </label>
            <button
              type="button"
              onClick={() => void register(preset.id)}
              disabled={busy !== null || zones.length === 0}
            >
              {busy === preset.id ? "Registering..." : isRegistered ? "Re-register" : "Register"}
            </button>
          </div>
        )}
        {result ? (
          <div className={result.ok ? "service-result ok" : "service-result error"}>{result.message}</div>
        ) : null}
      </article>
    );
  };

  // A switched-off source has nothing to register.
  const enabledPresets = presets?.filter((preset) => !disabledSourceIds.has(preset.id)) ?? [];
  const requiredPresets = enabledPresets.filter((preset) => preset.registrationRequired);
  const optionalPresets = enabledPresets.filter((preset) => !preset.registrationRequired);
  // Every service here is switched off: nothing to show.
  if (presets && !error && enabledPresets.length === 0) return null;

  return (
    <SettingsSection
      id="custom-music-services"
      title="Custom Music Services"
      label="Custom music services"
      actions={(
        <button className="icon-button compact" type="button" onClick={() => void load()} title="Refresh">
          <RefreshCw size={16} />
        </button>
      )}
    >
      {loading && !presets ? (
        <div className="empty-panel">Loading...</div>
      ) : error ? (
        <div className="empty-panel error-panel"><span>{error}</span></div>
      ) : presets ? (
        <div className="custom-services-groups">
          {requiredPresets.length > 0 ? (
            <div className="custom-services-group">
              <div className="custom-services-group-heading">
                <h3>{allZonesS2 ? "Plays directly" : "Required to register"}</h3>
                <p>{allZonesS2
                  ? "On S2, MiSonos streams these directly with full track metadata. The legacy on-speaker registration was removed from S2 firmware — and isn’t needed."
                  : "MiSonos can’t play these until the service is registered on a speaker — playback runs through the registered Sonos service."}</p>
              </div>
              <div className="custom-services">{requiredPresets.map(renderCard)}</div>
            </div>
          ) : null}
          {optionalPresets.length > 0 ? (
            <div className="custom-services-group">
              <div className="custom-services-group-heading">
                <h3>Optional</h3>
                <p>{allZonesS2
                  ? "MiSonos already plays these directly. Adding them to the official Sonos app isn’t available on S2 firmware."
                  : "MiSonos already plays these. Register only to also browse and play them in the official Sonos app and other controllers."}</p>
              </div>
              <div className="custom-services">{optionalPresets.map(renderCard)}</div>
            </div>
          ) : null}
        </div>
      ) : null}
    </SettingsSection>
  );
}

// Navidrome's login, saved by the source itself (as a Subsonic salt + token, not
// the password). It takes precedence over the MISONOS_NAVIDROME_* env vars, which
// remain the fallback.
function NavidromeLogin({ onChanged }: { onChanged: () => void }) {
  const [status, setStatus] = useState<Awaited<ReturnType<typeof bridgeApi.sourceLogin>> | null>(null);
  const [editing, setEditing] = useState(false);
  const [serverUrl, setServerUrl] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    void bridgeApi.sourceLogin("navidrome").then(setStatus).catch((err) => {
      setError(err instanceof Error ? `Navidrome service: ${err.message}` : "Navidrome service unreachable");
    });
  }, []);

  const startEditing = () => {
    setServerUrl(status?.serverUrl ?? "");
    setUsername(status?.username ?? "");
    setPassword("");
    setError("");
    setEditing(true);
  };

  const save = async () => {
    setBusy(true);
    setError("");
    try {
      setStatus(await bridgeApi.saveSourceLogin("navidrome", { serverUrl, username, password }));
      setPassword("");
      setEditing(false);
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't save the login");
    } finally {
      setBusy(false);
    }
  };

  const forget = async () => {
    setBusy(true);
    setError("");
    try {
      setStatus(await bridgeApi.clearSourceLogin("navidrome"));
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't forget the login");
    } finally {
      setBusy(false);
    }
  };

  const summary = !status
    ? null
    : status.source === "none"
      ? "Not logged in."
      : `${status.username} on ${status.serverUrl}${status.source === "saved" ? " (saved here)" : " (from env vars)"}`;

  return (
    <div className="source-login">
      {summary && !editing ? (
        <div className="settings-card-row">
          <span className="source-login-summary">{summary}</span>
          <span className="source-login-actions">
            {status?.source === "saved" ? (
              <button
                type="button"
                className="secondary"
                disabled={busy}
                title={status.envConfigured ? "Go back to the login from the env vars" : "Hide Navidrome until you log in again"}
                onClick={() => void forget()}
              >
                {status.envConfigured ? "Use env login" : "Log out"}
              </button>
            ) : null}
            <button type="button" disabled={busy} onClick={startEditing}>{status?.source === "none" ? "Log in" : "Change"}</button>
          </span>
        </div>
      ) : null}
      {editing ? (
        <form
          className="custom-service-controls"
          onSubmit={(event) => { event.preventDefault(); void save(); }}
        >
          <label>
            <span>Server URL</span>
            <input value={serverUrl} onChange={(event) => setServerUrl(event.target.value)} placeholder="http://127.0.0.1:4533" autoComplete="off" required />
          </label>
          <label>
            <span>Username</span>
            <input value={username} onChange={(event) => setUsername(event.target.value)} autoComplete="username" required />
          </label>
          <label>
            <span>Password</span>
            <input type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="current-password" required />
          </label>
          <span className="source-login-actions">
            <button type="submit" disabled={busy}>{busy ? "Testing…" : "Save"}</button>
            <button type="button" className="secondary" disabled={busy} onClick={() => { setEditing(false); setError(""); }}>Cancel</button>
          </span>
        </form>
      ) : null}
      {error ? <p className="settings-card-error">{error}</p> : null}
    </div>
  );
}

interface EqSliderProps {
  label: string;
  value: number;
  disabled?: boolean;
  onInput: (value: number) => void;
  onCommit: (value: number) => void;
  min?: number;
  max?: number;
}

function EqSlider({ label, value, disabled, onInput, onCommit, min = -10, max = 10 }: EqSliderProps) {
  return (
    <div className="eq-slider">
      <span className="eq-slider-label">{label}</span>
      <input
        aria-label={label}
        type="range"
        min={min}
        max={max}
        step="1"
        value={value}
        disabled={disabled}
        onChange={(event) => onInput(Number.parseInt(event.currentTarget.value, 10))}
        onPointerUp={(event) => onCommit(Number.parseInt(event.currentTarget.value, 10))}
        onKeyUp={(event) => onCommit(Number.parseInt(event.currentTarget.value, 10))}
      />
      <output>{value > 0 ? `+${value}` : value}</output>
    </div>
  );
}

interface EqualizerProps {
  zones: SonosZone[];
}

function Equalizer({ zones }: EqualizerProps) {
  const [zoneId, setZoneId] = useState<string>("");
  const [eq, setEq] = useState<EqState | null>(null);
  const [state, setState] = useState<"idle" | "loading" | "ready" | "error">("idle");
  const [error, setError] = useState("");
  const [presets, setPresets] = useState<EqPreset[]>([]);
  const [newName, setNewName] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (zones.length === 0) { setZoneId(""); return; }
    if (!zones.some((zone) => zone.id === zoneId)) setZoneId(zones[0].id);
  }, [zones, zoneId]);

  const loadEq = useCallback(async (id: string) => {
    setState("loading");
    setError("");
    try {
      setEq(await bridgeApi.zoneEq(id));
      setState("ready");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load EQ");
      setState("error");
    }
  }, []);

  useEffect(() => {
    if (zoneId) void loadEq(zoneId);
  }, [zoneId, loadEq]);

  const loadPresets = useCallback(async () => {
    try { setPresets(await bridgeApi.eqPresets()); } catch { /* non-fatal */ }
  }, []);
  useEffect(() => { void loadPresets(); }, [loadPresets]);

  const commit = useCallback(async (payload: EqPayload) => {
    if (!zoneId) return;
    setBusy(true);
    setError("");
    try {
      setEq(await bridgeApi.setZoneEq(zoneId, payload));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to set EQ");
    } finally {
      setBusy(false);
    }
  }, [zoneId]);

  const applyPreset = useCallback((values: EqPresetValues) => {
    setEq((current) => (current ? { ...current, bass: values.bass, treble: values.treble, loudness: values.loudness } : current));
    void commit({ bass: values.bass, treble: values.treble, loudness: values.loudness });
  }, [commit]);

  const saveCurrent = useCallback(async () => {
    if (!eq || !newName.trim()) return;
    setBusy(true);
    setError("");
    try {
      await bridgeApi.createEqPreset({ name: newName.trim(), bass: eq.bass, treble: eq.treble, loudness: eq.loudness });
      setNewName("");
      await loadPresets();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save preset");
    } finally {
      setBusy(false);
    }
  }, [eq, newName, loadPresets]);

  const removePreset = useCallback(async (id: number) => {
    setBusy(true);
    try {
      await bridgeApi.deleteEqPreset(id);
      await loadPresets();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete preset");
    } finally {
      setBusy(false);
    }
  }, [loadPresets]);

  return (
    <SettingsSection id="equalizer" title="Equalizer">
      {zones.length === 0 ? (
        <div className="empty-panel">No speakers found.</div>
      ) : (
        <div className="eq-panel">
          <label className="eq-zone">
            <span>Speaker</span>
            <select value={zoneId} onChange={(event) => setZoneId(event.target.value)}>
              {zones.map((zone) => <option key={zone.id} value={zone.id}>{zone.name}</option>)}
            </select>
          </label>

          {state === "error" ? (
            <div className="empty-panel error-panel"><span>{error}</span></div>
          ) : eq ? (
            <>
              <EqSlider label="Bass" value={eq.bass} disabled={busy}
                onInput={(value) => setEq({ ...eq, bass: value })}
                onCommit={(value) => void commit({ bass: value })} />
              <EqSlider label="Treble" value={eq.treble} disabled={busy}
                onInput={(value) => setEq({ ...eq, treble: value })}
                onCommit={(value) => void commit({ treble: value })} />
              {eq.subGain !== undefined ? (
                <EqSlider label="Sub level" value={eq.subGain} min={-15} max={15} disabled={busy}
                  onInput={(value) => setEq({ ...eq, subGain: value })}
                  onCommit={(value) => void commit({ subGain: value })} />
              ) : null}
              <label className="pref-row">
                <span className="pref-label">
                  <strong>Loudness</strong>
                  <small>Boost bass &amp; treble at low volume.</small>
                </span>
                <input
                  type="checkbox"
                  role="switch"
                  checked={eq.loudness}
                  disabled={busy}
                  onChange={(event) => { setEq({ ...eq, loudness: event.target.checked }); void commit({ loudness: event.target.checked }); }}
                />
              </label>

              <div className="eq-presets">
                <span className="eq-presets-label">Presets</span>
                <div className="eq-chip-row">
                  {BUILT_IN_EQ_PRESETS.map((preset) => (
                    <button key={preset.name} type="button" className="eq-chip" disabled={busy} onClick={() => applyPreset(preset)}>
                      {preset.name}
                    </button>
                  ))}
                </div>
                {presets.length > 0 ? (
                  <div className="eq-chip-row">
                    {presets.map((preset) => (
                      <span key={preset.id} className="eq-chip saved">
                        <button type="button" disabled={busy} onClick={() => applyPreset(preset)}>{preset.name}</button>
                        <button type="button" className="eq-chip-remove" aria-label={`Delete ${preset.name}`} disabled={busy} onClick={() => void removePreset(preset.id)}>
                          <X size={12} />
                        </button>
                      </span>
                    ))}
                  </div>
                ) : null}
                <div className="eq-save">
                  <input
                    type="text"
                    placeholder="Save current as…"
                    value={newName}
                    maxLength={40}
                    onChange={(event) => setNewName(event.target.value)}
                  />
                  <button type="button" disabled={busy || !newName.trim()} onClick={() => void saveCurrent()}>Save</button>
                </div>
              </div>
            </>
          ) : (
            <div className="empty-panel">Loading…</div>
          )}
        </div>
      )}
    </SettingsSection>
  );
}

interface PreferencesProps {
  showDevPanels: boolean;
  onShowDevPanelsChange: (value: boolean) => void;
  noChrome: boolean;
  onNoChromeChange: (value: boolean) => void;
  queueDragReorder: boolean;
  onQueueDragReorderChange: (value: boolean) => void;
  mediaKeysHere: boolean;
  onMediaKeysHereChange: (value: boolean) => void;
  maxVolume: number;
  onMaxVolumeChange: (value: number) => void;
  onMaxVolumeCommit: (value: number) => void;
  /** Sources with a Playlists folder; null while they're being looked up. */
  playlistSources: PlaylistSource[] | null;
  /** A source id or "off". */
  playlistsSource: string;
  onPlaylistsSourceChange: (value: string) => void;
  onShowShortcuts: () => void;
}

function Preferences({ showDevPanels, onShowDevPanelsChange, noChrome, onNoChromeChange, queueDragReorder, onQueueDragReorderChange, mediaKeysHere, onMediaKeysHereChange, maxVolume, onMaxVolumeChange, onMaxVolumeCommit, playlistSources, playlistsSource, onPlaylistsSourceChange, onShowShortcuts }: PreferencesProps) {
  // Keep a picked source listed while it's away (signed out, switched off).
  const playlistsSourceMissing = playlistsSource !== "off" && !!playlistSources && !playlistSources.some((entry) => entry.source.id === playlistsSource);
  return (
    <SettingsSection id="preferences" title="Preferences">
      <label className="pref-row">
        <span className="pref-label">
          <strong>Maximum volume</strong>
          <small>The volume sliders span 0–this, so the controller never goes louder.</small>
        </span>
        <span className="pref-volume">
          <input
            type="range"
            min="0"
            max="100"
            step="1"
            value={maxVolume}
            aria-label="Maximum volume"
            onChange={(event) => onMaxVolumeChange(Number.parseInt(event.currentTarget.value, 10))}
            onPointerUp={(event) => onMaxVolumeCommit(Number.parseInt(event.currentTarget.value, 10))}
            onKeyUp={(event) => onMaxVolumeCommit(Number.parseInt(event.currentTarget.value, 10))}
          />
          <output>{maxVolume}</output>
        </span>
      </label>
      <label className="pref-row">
        <span className="pref-label">
          <strong>Playlists in Library</strong>
          <small>Shows this source&rsquo;s playlists as a grid in Library, after the MiSonos playlists. Tap one to play it.</small>
        </span>
        <select
          className="pref-select"
          value={playlistsSource}
          disabled={!playlistSources}
          onChange={(event) => onPlaylistsSourceChange(event.target.value)}
        >
          <option value="off">Off</option>
          {playlistSources?.map((entry) => <option key={entry.source.id} value={entry.source.id}>{entry.source.name}</option>)}
          {playlistsSourceMissing ? <option value={playlistsSource}>{playlistsSource} (not available)</option> : null}
        </select>
      </label>
      <label className="pref-row">
        <span className="pref-label">
          <strong>No chrome on fullscreen</strong>
          <small>Hide every control (even the close button) on the full-screen cover art and VU meter — a tap dismisses.</small>
        </span>
        <input
          type="checkbox"
          role="switch"
          checked={noChrome}
          onChange={(event) => onNoChromeChange(event.target.checked)}
        />
      </label>
      <label className="pref-row">
        <span className="pref-label">
          <strong>Drag to reorder the queue</strong>
          <small>Drag a track by its handle instead of the up/down buttons. Turn off if dragging misbehaves on a device.</small>
        </span>
        <input
          type="checkbox"
          role="switch"
          checked={queueDragReorder}
          onChange={(event) => onQueueDragReorderChange(event.target.checked)}
        />
      </label>
      <label className="pref-row">
        <span className="pref-label">
          <strong>Show developer panels</strong>
          <small>Reveal the Music Services and Browse debug tools below, and Custom Music Services on S2 speakers, where there&rsquo;s nothing to register.</small>
        </span>
        <input
          type="checkbox"
          role="switch"
          checked={showDevPanels}
          onChange={(event) => onShowDevPanelsChange(event.target.checked)}
        />
      </label>
      <div className="pref-row">
        <span className="pref-label">
          <strong>Keyboard shortcuts</strong>
          <small>Every control on the main screen has a key. Press ? anywhere to list them.</small>
        </span>
        <button type="button" className="pref-button" onClick={onShowShortcuts}>Show</button>
      </div>
      <label className="pref-row">
        <span className="pref-label">
          <strong>Media keys follow this device</strong>
          <small>The keyboard&rsquo;s media keys (the Windows media-key script) control the room picked on this device. Off, they control the room picked last on any device.</small>
        </span>
        <input
          type="checkbox"
          role="switch"
          checked={mediaKeysHere}
          onChange={(event) => onMediaKeysHereChange(event.target.checked)}
        />
      </label>
    </SettingsSection>
  );
}

function AboutSystem() {
  const [state, setState] = useState<"idle" | "loading" | "ready" | "error">("idle");
  const [devices, setDevices] = useState<Awaited<ReturnType<typeof bridgeApi.devices>> | null>(null);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    setState("loading");
    setError("");
    try {
      setDevices(await bridgeApi.devices());
      setState("ready");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed");
      setState("error");
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  return (
    <SettingsSection
      id="about-system"
      title="About My Sonos System"
      label="About my Sonos system"
      actions={(
        <button className="icon-button compact" type="button" onClick={() => void load()} title="Refresh">
          <RefreshCw size={16} />
        </button>
      )}
    >
      {state === "loading" && !devices ? (
        <div className="empty-panel">Loading...</div>
      ) : state === "error" ? (
        <div className="empty-panel error-panel"><span>{error}</span></div>
      ) : devices && devices.length > 0 ? (
        <div className="about-system">
          {devices.map((device) => (
            <article key={device.uuid} className="about-system-card">
              <header>
                <h3>{device.zoneName}</h3>
                <span>{device.displayName ?? device.modelName ?? "Sonos"}</span>
              </header>
              <dl>
                {/* A bonded Sub names itself "Sub (S)", so say which room it plays in. */}
                <Row label="Room" value={device.zoneName.startsWith(device.roomName) ? undefined : device.roomName} />
                <Row label="Model" value={device.modelName} />
                <Row label="Model #" value={device.modelNumber} />
                <Row label="Serial" value={device.serialNumber} mono />
                <Row label="Sonos OS" value={swGenLabel(device.swGen)} />
                <Row label="Software" value={device.softwareVersion} />
                <Row label="Hardware" value={device.hardwareVersion} />
                <Row label="DSP" value={device.dspVersion} />
                <Row label="IP" value={device.ipAddress} mono />
                <Row label="MAC" value={device.macAddress} mono />
                <Row label="Min compatible" value={device.minCompatibleVersion} />
                <Row label="Extra" value={device.extraInfo} />
              </dl>
            </article>
          ))}
        </div>
      ) : (
        <div className="empty-panel">No reachable speakers.</div>
      )}
    </SettingsSection>
  );
}

function Row({ label, value, mono = false }: { label: string; value: string | undefined; mono?: boolean }) {
  if (!value) return null;
  return (
    <>
      <dt>{label}</dt>
      <dd style={mono ? { fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace", fontSize: "0.82rem" } : undefined}>{value}</dd>
    </>
  );
}

function swGenLabel(value: string | undefined): string | undefined {
  if (!value) return undefined;
  if (value === "1") return "S1";
  if (value === "2") return "S2";
  return value;
}

function MusicServicesDebug() {
  const [servicesState, setServicesState] = useState<"idle" | "loading" | "ready" | "error">("idle");
  const [services, setServices] = useState<Awaited<ReturnType<typeof bridgeApi.musicServices>> | null>(null);
  const [servicesError, setServicesError] = useState<string>("");

  const [accountsState, setAccountsState] = useState<"idle" | "loading" | "ready" | "error">("idle");
  const [accounts, setAccounts] = useState<Awaited<ReturnType<typeof bridgeApi.sonosAccounts>> | null>(null);
  const [accountsError, setAccountsError] = useState<string>("");

  const loadServices = useCallback(async () => {
    setServicesState("loading");
    setServicesError("");
    try {
      setServices(await bridgeApi.musicServices());
      setServicesState("ready");
    } catch (err) {
      setServicesError(err instanceof Error ? err.message : "Failed");
      setServicesState("error");
    }
  }, []);

  const loadAccounts = useCallback(async () => {
    setAccountsState("loading");
    setAccountsError("");
    try {
      setAccounts(await bridgeApi.sonosAccounts());
      setAccountsState("ready");
    } catch (err) {
      setAccountsError(err instanceof Error ? err.message : "Failed");
      setAccountsState("error");
    }
  }, []);

  const ytmServiceId = services?.youtubeMusic?.id ?? null;
  const matchingAccount = useMemo(() => {
    if (!accounts || ytmServiceId === null) return null;
    return accounts.accounts.find((account) => account.type - 2048 === ytmServiceId)
      ?? accounts.accounts.find((account) => account.type === ytmServiceId)
      ?? null;
  }, [accounts, ytmServiceId]);

  return (
    <SettingsSection
      id="music-services-debug"
      title="Music Services (debug)"
      label="Music services"
      actions={(
        <button className="icon-button compact" type="button" onClick={() => void loadServices()} title="Discover services">
          <RefreshCw size={16} />
        </button>
      )}
    >
      {servicesState === "idle" ? (
        <div className="empty-panel">Tap refresh to discover services.</div>
      ) : servicesState === "loading" ? (
        <div className="empty-panel">Discovering...</div>
      ) : servicesState === "error" ? (
        <div className="empty-panel error-panel"><span>{servicesError}</span></div>
      ) : services ? (
        <div className="music-services-debug">
          <p>
            <strong>YouTube Music:</strong>{" "}
            {services.youtubeMusic
              ? `id ${services.youtubeMusic.id} · auth ${services.youtubeMusic.authType ?? "?"}`
              : "not linked"}
          </p>
        </div>
      ) : null}

      <div className="section-heading" style={{ marginTop: 16 }}>
        <h2>Linked accounts</h2>
        <div className="heading-actions">
          <button className="icon-button compact" type="button" onClick={() => void loadAccounts()} title="Fetch accounts">
            <RefreshCw size={16} />
          </button>
        </div>
      </div>
      {accountsState === "idle" ? (
        <div className="empty-panel">Tap refresh to fetch /status/accounts.</div>
      ) : accountsState === "loading" ? (
        <div className="empty-panel">Fetching...</div>
      ) : accountsState === "error" ? (
        <div className="empty-panel error-panel"><span>{accountsError}</span></div>
      ) : accounts ? (
        <div className="music-services-debug">
          <p>
            <strong>YouTube Music account:</strong>{" "}
            {matchingAccount
              ? `type ${matchingAccount.type} · serial ${matchingAccount.serialNum ?? "?"} · key ${maskToken(matchingAccount.key)} · user ${matchingAccount.username ?? "—"}`
              : ytmServiceId !== null
                ? `not matched (looked for type=${ytmServiceId + 2048} or type=${ytmServiceId})`
                : "(load services first to match)"}
          </p>
          <details>
            <summary>All accounts ({accounts.accounts.length})</summary>
            <ul>
              {accounts.accounts.map((account, index) => (
                <li key={`${account.type}-${account.serialNum ?? index}`}>
                  <code>type {account.type}</code>{" "}
                  {account.serialNum ? `serial ${account.serialNum} · ` : ""}
                  {account.username ? `user ${account.username} · ` : ""}
                  key {maskToken(account.key)}
                </li>
              ))}
            </ul>
          </details>
          <details>
            <summary>Raw XML ({accounts.raw.length} bytes)</summary>
            <pre style={{ whiteSpace: "pre-wrap", fontSize: "0.7rem" }}>{accounts.raw}</pre>
          </details>
        </div>
      ) : null}
    </SettingsSection>
  );
}

type BrowseRecord = { request: { kind: "browse" | "search"; objectId: string; criteria?: string }; result: Awaited<ReturnType<typeof bridgeApi.musicBrowse>>; at: string } | { request: { kind: "browse" | "search"; objectId: string; criteria?: string }; error: string; at: string };

function BrowseDebug() {
  const [objectId, setObjectId] = useState("S:");
  const [criteria, setCriteria] = useState("");
  const [history, setHistory] = useState<BrowseRecord[]>([]);
  const [busy, setBusy] = useState(false);

  const presets = useMemo(() => ([
    { label: "Root", objectId: "S:" },
    { label: "YT Music root (S:284)", objectId: "S:284" },
    { label: "YT Music root (SQ:284)", objectId: "SQ:284" },
    { label: "Service 284 search", objectId: "SE:284" },
    { label: "Saved queue (Q:0)", objectId: "Q:0" }
  ]), []);

  const run = useCallback(async (kind: "browse" | "search") => {
    setBusy(true);
    const request = { kind, objectId, criteria: kind === "search" ? criteria : undefined };
    try {
      const result = kind === "browse"
        ? await bridgeApi.musicBrowse({ objectId, requestedCount: 50 })
        : await bridgeApi.musicSearch({ containerId: objectId, searchCriteria: criteria, requestedCount: 50 });
      setHistory((current) => [{ request, result, at: new Date().toISOString() }, ...current].slice(0, 20));
    } catch (err) {
      setHistory((current) => [{ request, error: err instanceof Error ? err.message : "Failed", at: new Date().toISOString() }, ...current].slice(0, 20));
    } finally {
      setBusy(false);
    }
  }, [objectId, criteria]);

  return (
    <SettingsSection id="browse-debug" title="ContentDirectory Browse / Search" label="ContentDirectory browse/search">
      <div style={{ display: "grid", gap: 8, padding: "0 0 12px" }}>
        <label style={{ display: "grid", gap: 4 }}>
          <span style={{ fontSize: "0.78rem", color: "#aeb4ad" }}>ObjectID / ContainerID</span>
          <input value={objectId} onChange={(event) => setObjectId(event.target.value)} style={inputStyle} />
        </label>
        <label style={{ display: "grid", gap: 4 }}>
          <span style={{ fontSize: "0.78rem", color: "#aeb4ad" }}>SearchCriteria (only used for Search)</span>
          <input value={criteria} onChange={(event) => setCriteria(event.target.value)} placeholder="e.g. dc:title contains &quot;phish&quot;" style={inputStyle} />
        </label>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <button type="button" disabled={busy || !objectId} onClick={() => void run("browse")} style={buttonStyle}>Browse</button>
          <button type="button" disabled={busy || !objectId || !criteria} onClick={() => void run("search")} style={buttonStyle}>Search</button>
        </div>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          {presets.map((preset) => (
            <button key={preset.label} type="button" onClick={() => setObjectId(preset.objectId)} style={presetButtonStyle}>{preset.label}</button>
          ))}
        </div>
      </div>
      {history.length === 0 ? (
        <div className="empty-panel">No requests yet. Try Browse with the presets above.</div>
      ) : (
        <ol className="browse-history" style={{ display: "grid", gap: 12, listStyle: "none", padding: 0 }}>
          {history.map((record, index) => (
            <li key={`${record.at}-${index}`} style={{ border: "1px solid rgba(242,240,232,0.1)", borderRadius: 8, padding: 10 }}>
              <div style={{ fontSize: "0.78rem", color: "#aeb4ad" }}>
                {record.request.kind === "browse" ? "Browse" : "Search"} · <code>{record.request.objectId}</code>
                {record.request.criteria ? <> · criteria: <code>{record.request.criteria}</code></> : null}
              </div>
              {"error" in record ? (
                <div style={{ color: "#ff8a80", marginTop: 6 }}>{record.error}</div>
              ) : (
                <>
                  <div style={{ fontSize: "0.78rem", marginTop: 6 }}>
                    {record.result.numberReturned ?? "?"} of {record.result.totalMatches ?? "?"} items
                  </div>
                  {record.result.items.length > 0 ? (
                    <ul style={{ paddingLeft: 18, margin: "8px 0" }}>
                      {record.result.items.slice(0, 12).map((item, itemIndex) => (
                        <li key={`${item.id}-${itemIndex}`} style={{ fontSize: "0.85rem", marginBottom: 4 }}>
                          <strong>{item.title}</strong>
                          {item.artist ? ` · ${item.artist}` : ""}
                          {item.uri ? <div style={{ fontSize: "0.7rem", color: "#aeb4ad", wordBreak: "break-all" }}><code>{item.uri}</code></div> : null}
                          <div style={{ fontSize: "0.7rem", color: "#8a8e88" }}>id: <code>{item.id}</code>{item.itemClass ? ` · class: ${item.itemClass}` : ""}</div>
                        </li>
                      ))}
                    </ul>
                  ) : null}
                  <details>
                    <summary>Raw DIDL ({record.result.raw.length} bytes)</summary>
                    <pre style={{ whiteSpace: "pre-wrap", fontSize: "0.7rem" }}>{record.result.raw}</pre>
                  </details>
                </>
              )}
            </li>
          ))}
        </ol>
      )}
    </SettingsSection>
  );
}

const inputStyle: React.CSSProperties = {
  background: "rgba(255,255,255,0.06)",
  border: "1px solid rgba(242,240,232,0.18)",
  borderRadius: 6,
  color: "#f2f0e8",
  padding: "8px 10px",
  fontSize: "0.9rem",
  fontFamily: "inherit"
};

const buttonStyle: React.CSSProperties = {
  background: "rgba(145,211,196,0.18)",
  border: "1px solid rgba(145,211,196,0.5)",
  borderRadius: 6,
  color: "#f2f0e8",
  padding: "8px 14px",
  fontSize: "0.9rem",
  cursor: "pointer"
};

const presetButtonStyle: React.CSSProperties = {
  background: "rgba(255,255,255,0.06)",
  border: "1px solid rgba(242,240,232,0.18)",
  borderRadius: 999,
  color: "#f2f0e8",
  padding: "4px 10px",
  fontSize: "0.78rem",
  cursor: "pointer"
};

function maskToken(value: string | undefined): string {
  if (!value) return "—";
  if (value.length <= 12) return `${value.slice(0, 4)}…`;
  return `${value.slice(0, 6)}…${value.slice(-4)} (${value.length} chars)`;
}

interface QueueListProps {
  queue: QueueItem[];
  activeIndex: number;
  isPlaying: boolean;
  /** Plays the queue from this row on: the track, then the ones after it. */
  onPlay: (index: number) => void;
  /** Pauses or resumes the row that's playing now, without restarting it. */
  onTogglePlay: () => void;
  onRemove: (index: number) => void;
  onReorder: (from: number, to: number) => void;
  dragReorder: boolean;
  isFavorite: (item: QueueItem) => boolean;
  onFavorite: (item: QueueItem) => void;
}

function QueueList({ queue, activeIndex, isPlaying, onPlay, onTogglePlay, onRemove, onReorder, dragReorder, isFavorite, onFavorite }: QueueListProps) {
  const listRef = useRef<HTMLOListElement | null>(null);
  const activeItemRef = useRef<HTMLLIElement | null>(null);

  // Pointer-based drag reorder (mouse + touch). Floating model: the grabbed row lifts
  // out of flow (position:fixed, following the cursor), so the remaining rows reflow
  // and close the gap. `to` is the row's final 0-based index — the number of *other*
  // rows whose midpoint sits above the pointer — which is exactly the value the up/down
  // buttons and reorderQueueItem already use. The green line is drawn from the same
  // `to`, so what you see is always where it lands.
  type DragState = { from: number; to: number; top: number; left: number; width: number };
  const [drag, setDrag] = useState<DragState | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const grabOffsetRef = useRef(0);

  const computeTo = (from: number, y: number): number => {
    const ol = listRef.current;
    if (!ol) return from;
    const children = Array.from(ol.children);
    let to = 0;
    for (let i = 0; i < children.length; i++) {
      if (i === from) continue; // grabbed row floats out of flow; ignore its slot
      const rect = children[i].getBoundingClientRect();
      const mid = (rect.top + rect.bottom) / 2;
      if (y > mid) to++; // pointer is below this row → land after it
    }
    return to;
  };

  const beginDrag = (event: React.PointerEvent, index: number) => {
    const ol = listRef.current;
    const row = ol?.children[index] as HTMLElement | undefined;
    if (!ol || !row) return;
    const rect = row.getBoundingClientRect();
    grabOffsetRef.current = event.clientY - rect.top;
    event.preventDefault();
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    const next = { from: index, to: index, top: rect.top, left: rect.left, width: rect.width };
    dragRef.current = next;
    setDrag(next);
  };
  const moveDrag = (event: React.PointerEvent) => {
    const current = dragRef.current;
    if (!current) return;
    const to = computeTo(current.from, event.clientY);
    const next = { ...current, to, top: event.clientY - grabOffsetRef.current };
    dragRef.current = next;
    setDrag(next);
  };
  const endDrag = (event: React.PointerEvent) => {
    (event.currentTarget as HTMLElement).releasePointerCapture?.(event.pointerId);
    const current = dragRef.current;
    dragRef.current = null;
    setDrag(null);
    if (current && current.to !== current.from) onReorder(current.from, current.to);
  };

  useEffect(() => {
    if (activeIndex < 0) return;
    const list = listRef.current;
    const item = activeItemRef.current;
    if (!list || !item) return;
    const itemRect = typeof item.getBoundingClientRect === "function" ? item.getBoundingClientRect() : null;
    const listRect = typeof list.getBoundingClientRect === "function" ? list.getBoundingClientRect() : null;
    if (!itemRect || !listRect) return;
    const itemTop = itemRect.top - listRect.top + list.scrollTop;
    const itemBottom = itemTop + itemRect.height;
    const viewTop = list.scrollTop;
    const viewBottom = viewTop + list.clientHeight;
    if (itemTop < viewTop || itemBottom > viewBottom) {
      const target = Math.max(0, Math.min(list.scrollHeight - list.clientHeight, itemTop - 16));
      if (typeof list.scrollTo === "function") {
        list.scrollTo({ top: target, behavior: "smooth" });
      } else {
        list.scrollTop = target;
      }
    }
  }, [activeIndex]);

  return (
    <ol className="queue-list" ref={listRef}>
      {queue.map((item, index) => {
        const isActive = index === activeIndex;
        const isDragging = drag?.from === index;
        const classes = ["queue-item"];
        if (isActive) classes.push("active");
        if (isDragging) classes.push("dragging");
        // The insertion line lives before the row whose final index equals `to`. In the
        // full (un-lifted) list that row sits at `to` when dropping above the grabbed
        // row, or `to + 1` when dropping below it (the grabbed slot is skipped).
        if (drag && !isDragging) {
          const lineIndex = drag.to < drag.from ? drag.to : drag.to + 1;
          if (lineIndex === index) classes.push("drop-before");
          else if (lineIndex >= queue.length && index === queue.length - 1) classes.push("drop-after");
        }
        return (
          <li
            key={`${item.id}-${index}`}
            ref={isActive ? activeItemRef : undefined}
            data-qindex={index}
            className={classes.join(" ")}
            style={isDragging && drag ? { position: "fixed", top: drag.top, left: drag.left, width: drag.width, zIndex: 50 } : undefined}
          >
            <div className="queue-reorder">
              {dragReorder ? (
                <button
                  type="button"
                  className="queue-drag-handle"
                  aria-label={`Drag ${item.title} to reorder`}
                  title="Drag to reorder"
                  onPointerDown={(event) => beginDrag(event, index)}
                  onPointerMove={moveDrag}
                  onPointerUp={endDrag}
                  onPointerCancel={endDrag}
                >
                  <GripVertical size={16} />
                </button>
              ) : (
                <>
                  <button type="button" title="Move up" aria-label={`Move ${item.title} up`} disabled={index === 0} onClick={() => onReorder(index, index - 1)}>
                    <ChevronUp size={15} />
                  </button>
                  <button type="button" title="Move down" aria-label={`Move ${item.title} down`} disabled={index === queue.length - 1} onClick={() => onReorder(index, index + 1)}>
                    <ChevronDown size={15} />
                  </button>
                </>
              )}
            </div>
            <button type="button" className="queue-item-main" onClick={() => onPlay(index)} aria-current={isActive ? "true" : undefined}>
              <span className="queue-indicator" aria-hidden="true">
                {isActive ? <AudioLines size={16} className={isPlaying ? "queue-indicator-active playing" : "queue-indicator-active"} /> : <span className="queue-track-number">{index + 1}</span>}
              </span>
              <BrowseThumb src={item.albumArtUri} />
              <span className="queue-meta">
                <span>{item.title}</span>
                <small>{[item.artist, item.album].filter(Boolean).join(" - ")}</small>
              </span>
            </button>
            {isActive ? (
              <button
                type="button"
                className="queue-action queue-play on"
                title={isPlaying ? "Pause" : "Resume"}
                aria-label={isPlaying ? `Pause ${item.title}` : `Resume ${item.title}`}
                onClick={onTogglePlay}
              >
                {isPlaying ? <Pause size={15} /> : <Play size={15} />}
              </button>
            ) : (
              <button
                type="button"
                className="queue-action queue-play"
                title="Play from here"
                aria-label={`Play from ${item.title}`}
                onClick={() => onPlay(index)}
              >
                <Play size={15} />
              </button>
            )}
            {item.sourceId && item.trackId ? (
              <button
                type="button"
                className={`queue-action${isFavorite(item) ? " on" : ""}`}
                title={isFavorite(item) ? "Unfavorite" : "Favorite"}
                aria-label={isFavorite(item) ? `Unfavorite ${item.title}` : `Favorite ${item.title}`}
                aria-pressed={isFavorite(item)}
                onClick={() => onFavorite(item)}
              >
                <Heart size={15} fill={isFavorite(item) ? "currentColor" : "none"} />
              </button>
            ) : null}
            <button type="button" className="queue-remove" title="Remove from queue" aria-label={`Remove ${item.title} from queue`} onClick={() => onRemove(index)}>
              <X size={16} />
            </button>
          </li>
        );
      })}
    </ol>
  );
}

interface SleepTimerProps {
  remainingSeconds?: number;
  disabled: boolean;
  onSet: (seconds: number) => void;
}

const SLEEP_TIMER_OPTIONS: { label: string; seconds: number }[] = [
  { label: "Off", seconds: 0 },
  { label: "15 minutes", seconds: 15 * 60 },
  { label: "30 minutes", seconds: 30 * 60 },
  { label: "45 minutes", seconds: 45 * 60 },
  { label: "1 hour", seconds: 60 * 60 },
  { label: "2 hours", seconds: 120 * 60 }
];

function SleepTimer({ remainingSeconds, disabled, onSet }: SleepTimerProps) {
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<number | null>(null);
  const ref = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLUListElement | null>(null);
  const active = (remainingSeconds ?? 0) > 0;
  // Which option shows a check: the one the user picked while active, or "Off" when the
  // timer is off. (Remaining decreases, so we can't infer the original preset after the fact.)
  const checkedSeconds = picked !== null ? picked : active ? null : 0;

  useEffect(() => {
    if (!open) return;
    const onClick = (event: MouseEvent) => {
      if (!ref.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      setOpen(false);
      triggerRef.current?.focus();
    };
    document.addEventListener("mousedown", onClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  // The open menu takes focus on the checked option, so the keyboard (T, then ↑/↓
  // and Enter) can pick a time.
  useEffect(() => {
    if (!open) return;
    const menu = menuRef.current;
    (menu?.querySelector<HTMLButtonElement>("button.selected") ?? menu?.querySelector<HTMLButtonElement>("button"))?.focus();
  }, [open]);

  // Drop the remembered pick when the timer turns off (so "Off" reads as selected).
  useEffect(() => {
    if (!active) setPicked(null);
  }, [active]);

  return (
    <div className="sleep-timer" ref={ref}>
      <button
        ref={triggerRef}
        className={`icon-button mode${active ? " active labeled" : ""}`}
        type="button"
        title={`${active ? `Sleep timer: ${Math.ceil((remainingSeconds ?? 0) / 60)} min left` : "Sleep timer"} (T)`}
        aria-label="Sleep timer"
        aria-keyshortcuts="T"
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => setOpen((current) => !current)}
      >
        {active
          ? <span className="sleep-timer-label" aria-label="Minutes left">{Math.ceil((remainingSeconds ?? 0) / 60)}</span>
          : <Moon size={16} />}
      </button>
      {open ? (
        <ul
          ref={menuRef}
          className="sleep-timer-menu"
          role="menu"
          onKeyDown={(event) => {
            if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
            event.preventDefault();
            const items = [...(menuRef.current?.querySelectorAll<HTMLButtonElement>("button") ?? [])];
            const index = items.indexOf(document.activeElement as HTMLButtonElement);
            items[(index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus();
          }}
        >
          {SLEEP_TIMER_OPTIONS.map((option) => {
            const selected = option.seconds === checkedSeconds;
            return (
              <li key={option.seconds}>
                <button
                  type="button"
                  className={selected ? "selected" : undefined}
                  onClick={() => { setPicked(option.seconds === 0 ? 0 : option.seconds); onSet(option.seconds); setOpen(false); }}
                >
                  <span>{option.label}</span>
                  {selected ? <Check size={15} aria-hidden="true" /> : null}
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}

interface PlaybackScrubberProps {
  percent: number;
  durationSeconds: number;
  positionLabel: string;
  durationLabel: string;
  disabled: boolean;
  onSeek: (seconds: number) => void;
}

// The bar fill is driven by the confirmed `percent` from the device, but a live
// seek round-trips through Sonos before that catches up. To keep scrubbing
// snappy we track the drag locally and only fire `onSeek` on release; the target
// time floats above the thumb in an enlarged bubble while the finger is down.
function PlaybackScrubber({ percent, durationSeconds, positionLabel, durationLabel, disabled, onSeek }: PlaybackScrubberProps) {
  const barRef = useRef<HTMLButtonElement>(null);
  const [scrubRatio, setScrubRatio] = useState<number | null>(null);
  const scrubbing = scrubRatio !== null;
  const displayPercent = scrubbing ? scrubRatio * 100 : percent;
  const scrubSeconds = scrubbing ? Math.round(scrubRatio * durationSeconds) : 0;

  const ratioFromClientX = (clientX: number) => {
    const rect = barRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0) return 0;
    return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  };

  const commit = (ratio: number) => {
    setScrubRatio(null);
    if (!disabled && durationSeconds) onSeek(Math.round(ratio * durationSeconds));
  };

  return (
    <div className="progress-copy">
      <span>{scrubbing ? formatDuration(scrubSeconds) : positionLabel}</span>
      <button
        ref={barRef}
        type="button"
        className="playback-progress"
        role="slider"
        aria-label="Playback progress (drag to seek)"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(displayPercent)}
        disabled={disabled || !durationSeconds}
        onPointerDown={(event) => {
          if (disabled || !durationSeconds) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          setScrubRatio(ratioFromClientX(event.clientX));
        }}
        onPointerMove={(event) => {
          if (scrubRatio === null) return;
          setScrubRatio(ratioFromClientX(event.clientX));
        }}
        onPointerUp={(event) => {
          if (scrubRatio === null) return;
          commit(ratioFromClientX(event.clientX));
        }}
        onPointerCancel={() => setScrubRatio(null)}
        onKeyDown={(event) => {
          if (disabled || !durationSeconds) return;
          const step = event.shiftKey ? 30 : 5;
          const current = Math.round((scrubRatio ?? percent / 100) * durationSeconds);
          if (event.key === "ArrowLeft") { event.preventDefault(); commit(Math.max(0, current - step) / durationSeconds); }
          else if (event.key === "ArrowRight") { event.preventDefault(); commit(Math.min(durationSeconds, current + step) / durationSeconds); }
        }}
      >
        <span className="fill" style={{ width: `${displayPercent}%` }} />
        {scrubbing && (
          <span className="scrub-bubble" style={{ left: `${displayPercent}%` }}>{formatDuration(scrubSeconds)}</span>
        )}
      </button>
      <span>{durationLabel}</span>
    </div>
  );
}

interface VolumeControlProps {
  label: string;
  value: number;
  muted: boolean;
  maxVolume?: number;
  disabled?: boolean;
  onChange: (volume: number) => void;
  onMute: () => void;
  onSliderPointerDown?: () => void;
  swallowFirstAdjustment?: boolean;
  /** Bind M and ↑/↓ to this control: only the main volume, not the per-room ones. */
  shortcuts?: boolean;
}

// How long after a −/+ tap the next one builds on the value it sent, rather than on
// the device volume, which confirms each change with a lag.
const VOLUME_STEP_WINDOW_MS = 1500;

function VolumeControl({ label, value, muted, maxVolume = 100, disabled = false, onChange, onMute, onSliderPointerDown, swallowFirstAdjustment = false, shortcuts = false }: VolumeControlProps) {
  const ignoreUntilRelease = useRef(false);
  const dragging = useRef(false);
  const lastStep = useRef<{ volume: number; at: number } | null>(null);
  // While the finger is down we keep the value local and defer the (laggy) Sonos
  // send until release, so dragging tracks the thumb instantly instead of fighting
  // a stream of device confirmations. `dragValue` is non-null only mid-drag.
  const [dragValue, setDragValue] = useState<number | null>(null);
  const committed = Math.min(value, maxVolume);
  const displayValue = dragValue ?? committed;

  const endDrag = () => {
    dragging.current = false;
    const pending = dragValue;
    setDragValue(null);
    if (ignoreUntilRelease.current) { ignoreUntilRelease.current = false; return; }
    if (pending !== null && pending !== committed) onChange(pending);
  };

  // −/+ nudge the volume by one for fine control, which the slider is too coarse for
  // on a phone. Quick repeated taps build on the last value sent.
  const step = (delta: number) => {
    const now = Date.now();
    const recent = lastStep.current && now - lastStep.current.at < VOLUME_STEP_WINDOW_MS ? lastStep.current.volume : committed;
    const next = Math.max(0, Math.min(maxVolume, recent + delta));
    lastStep.current = { volume: next, at: now };
    if (next !== recent) onChange(next);
  };

  return (
    <div className="volume-control">
      <button className={muted ? "icon-button muted" : "icon-button"} type="button" title={`${muted ? "Unmute" : "Mute"}${shortcuts ? " (M)" : ""}`} aria-label={`${muted ? "Unmute" : "Mute"} ${label}`} aria-keyshortcuts={shortcuts ? "M" : undefined} disabled={disabled} onClick={() => void onMute()}>
        {muted ? <VolumeX size={17} /> : <Volume2 size={17} />}
      </button>
      <button className="icon-button compact volume-step" type="button" title={shortcuts ? "Volume down (↓)" : "Volume down"} aria-label={`Lower ${label} volume`} aria-keyshortcuts={shortcuts ? "ArrowDown" : undefined} disabled={disabled || committed <= 0} onClick={() => step(-1)}>
        <Minus size={15} />
      </button>
      <div className="scrub-wrap">
        <input
          aria-label={`${label} volume`}
          type="range"
          min="0"
          max={maxVolume}
          value={displayValue}
          disabled={disabled}
          onPointerDown={() => {
            if (swallowFirstAdjustment) ignoreUntilRelease.current = true;
            dragging.current = true;
            setDragValue(Math.min(value, maxVolume));
            onSliderPointerDown?.();
          }}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onFocus={onSliderPointerDown}
          onChange={(event) => {
            if (ignoreUntilRelease.current) return;
            const next = Number.parseInt(event.currentTarget.value, 10);
            // Pointer drags stay local until release; keyboard/click changes have
            // no intermediate spray, so commit them straight through.
            if (dragging.current) setDragValue(next);
            else onChange(next);
          }}
        />
        {dragValue !== null && (
          <span className="scrub-bubble" style={{ left: `${maxVolume > 0 ? (displayValue / maxVolume) * 100 : 0}%` }}>{displayValue}</span>
        )}
      </div>
      <button className="icon-button compact volume-step" type="button" title={shortcuts ? "Volume up (↑)" : "Volume up"} aria-label={`Raise ${label} volume`} aria-keyshortcuts={shortcuts ? "ArrowUp" : undefined} disabled={disabled || committed >= maxVolume} onClick={() => step(1)}>
        <Plus size={15} />
      </button>
      {/* Keep showing the committed volume here while dragging — the target lives
          in the bubble, so the two together read as "from X → Y". */}
      <output>{committed}</output>
    </div>
  );
}

function playbackProgressFromNowPlaying(nowPlaying: NowPlaying | null, tick: number) {
  const positionSeconds = parseSonosTime(nowPlaying?.position);
  const durationSeconds = parseSonosTime(nowPlaying?.duration);
  const updatedAt = nowPlaying?.updatedAt ? Date.parse(nowPlaying.updatedAt) : Number.NaN;
  const elapsedSinceUpdate = nowPlaying?.state === "PLAYING" && Number.isFinite(updatedAt)
    ? Math.max(0, Math.floor((serverNow(tick) - updatedAt) / 1000))
    : 0;
  const livePosition = durationSeconds
    ? Math.min(durationSeconds, positionSeconds + elapsedSinceUpdate)
    : positionSeconds + elapsedSinceUpdate;
  const percent = durationSeconds > 0 ? Math.max(0, Math.min(100, (livePosition / durationSeconds) * 100)) : 0;

  return {
    percent,
    positionLabel: formatDuration(livePosition),
    durationLabel: durationSeconds > 0 ? formatDuration(durationSeconds) : "0:00",
    durationSeconds
  };
}

function parseSonosTime(value: string | undefined): number {
  if (!value || value === "NOT_IMPLEMENTED") return 0;
  const parts = value.split(":").map((part) => Number.parseInt(part, 10));
  if (parts.some((part) => !Number.isFinite(part))) return 0;
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  return parts[0] ?? 0;
}

function formatDuration(totalSeconds: number): string {
  const safeSeconds = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(safeSeconds / 3600);
  const minutes = Math.floor((safeSeconds % 3600) / 60);
  const seconds = safeSeconds % 60;
  if (hours > 0) {
    return `${hours}:${minutes.toString().padStart(2, "0")}:${seconds.toString().padStart(2, "0")}`;
  }
  return `${minutes}:${seconds.toString().padStart(2, "0")}`;
}

function readStoredGroupKey(): string {
  return readLocalPref(LAST_GROUP_PREF) ?? "";
}

function membershipKey(group: SonosGroup): string {
  return group.zones
    .filter((zone) => zone.visible)
    .map((zone) => zone.uuid)
    .sort()
    .join("|");
}

function randomEditId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    try { return crypto.randomUUID(); } catch { /* fall through */ }
  }
  return `edit-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function groupsTopologyKey(groups: SonosGroup[]): string {
  return groups.map(groupTopologyKey).join("|");
}

function groupTopologyKey(group: SonosGroup): string {
  const zones = group.zones
    .map((zone) => `${zone.id}:${zone.uuid}:${zone.name}:${zone.ipAddress}:${zone.groupId ?? ""}:${zone.coordinatorId ?? ""}`)
    .sort()
    .join(",");
  return `${group.id}:${group.coordinatorId}:${group.coordinatorName}:${zones}`;
}

function applyPendingGroupEdits(groups: SonosGroup[], pendingEdits: PendingGroupEdit[]): SonosGroup[] {
  let nextGroups = cloneGroups(groups);
  for (const edit of pendingEdits) {
    // A join whose group is already gone (a fresher topology gave it a new id) leaves the
    // room where that topology has it, rather than hiding it until the edit clears.
    const target = edit.type === "join" ? nextGroups.find((group) => group.id === edit.groupId) : undefined;
    if (edit.type === "join" && !target) continue;
    const zone = removeZone(nextGroups, edit.zoneId);
    if (!zone) continue;
    if (target) {
      target.zones.push({
        ...zone,
        groupId: target.id,
        coordinatorId: target.coordinatorId
      });
    } else {
      const groupId = optimisticGroupId(edit.id, zone.id);
      nextGroups.push({
        id: groupId,
        coordinatorId: zone.uuid,
        coordinatorName: zone.name,
        zones: [{
          ...zone,
          groupId,
          coordinatorId: zone.uuid
        }]
      });
    }
    nextGroups = normalizeDisplayGroups(nextGroups);
  }
  return nextGroups;
}

function cloneGroups(groups: SonosGroup[]): SonosGroup[] {
  return groups.map((group) => ({
    ...group,
    zones: group.zones.map((zone) => ({ ...zone }))
  }));
}

function removeZone(groups: SonosGroup[], zoneId: string) {
  for (const group of groups) {
    const index = group.zones.findIndex((zone) => zone.id === zoneId);
    if (index !== -1) {
      return group.zones.splice(index, 1)[0];
    }
  }
  return undefined;
}

function normalizeDisplayGroups(groups: SonosGroup[]): SonosGroup[] {
  return groups
    .filter((group) => group.zones.length > 0)
    .map((group) => {
      if (group.zones.some((zone) => zone.uuid === group.coordinatorId)) return group;
      const coordinator = group.zones[0];
      return {
        ...group,
        coordinatorId: coordinator.uuid,
        coordinatorName: coordinator.name,
        zones: group.zones.map((zone) => ({
          ...zone,
          coordinatorId: coordinator.uuid
        }))
      };
    });
}

function optimisticGroupId(editId: string, zoneId: string): string {
  return `pending:${editId}:${zoneId}`;
}

function isOptimisticGroupId(groupId: string): boolean {
  return groupId.startsWith("pending:");
}
