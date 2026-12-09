import type { SonosGroup, SonosZone } from "@misonos/sonos-protocol";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadConfig } from "../src/config.js";
import { SonosSoapError } from "../src/sonosSoap.js";
import { SonosService } from "../src/sonosService.js";
import { FakeQueueSpeaker } from "./fakeQueueSpeaker.js";

const { callSoap, discoverSsdp } = vi.hoisted(() => ({ callSoap: vi.fn(), discoverSsdp: vi.fn() }));
vi.mock("../src/ssdp.js", () => ({ discoverSsdp }));
vi.mock("../src/sonosSoap.js", async (importActual) => ({ ...(await importActual<typeof import("../src/sonosSoap.js")>()), callSoap }));

const zone = (uuid: string, name: string, ip: string, extra: Partial<SonosZone> = {}): SonosZone =>
  ({ id: uuid, uuid, name, ipAddress: ip, location: "", coordinatorId: uuid, groupId: `${uuid}:1`, visible: true, ...extra });

const DEN = zone("RINCON_A", "Den", "10.0.0.30");
const OFFICE = zone("RINCON_B", "Office", "10.0.0.35");
const LIVING = zone("RINCON_C", "Living Room", "10.0.0.24", { coordinatorId: "RINCON_B", groupId: "RINCON_B:1" });
const KITCHEN = zone("RINCON_D", "Kitchen", "10.0.0.40");

const group = (coordinator: SonosZone, zones: SonosZone[] = [coordinator]): SonosGroup =>
  ({ id: `${coordinator.uuid}:1`, coordinatorId: coordinator.uuid, coordinatorName: coordinator.name, zones });

function service(groups: SonosGroup[]): SonosService {
  const sonos = new SonosService({ ...loadConfig(), manualSpeakerIps: [] });
  const state = sonos as unknown as { zones: Map<string, SonosZone>; groups: Map<string, SonosGroup>; lastDiscovery: number };
  state.zones = new Map(groups.flatMap((entry) => entry.zones).map((member) => [member.uuid, member]));
  state.groups = new Map(groups.map((entry) => [entry.id, entry]));
  state.lastDiscovery = Date.now();
  return sonos;
}

const QUEUE_ITEM = (n: number) =>
  `<item id="Q:0/${n}" parentID="Q:0" restricted="true"><res protocolInfo="http-get:*:audio/flac:*">http://10.0.0.84:6173/api/stream/navidrome/t${n}</res><dc:title>Song ${n}</dc:title></item>`;

/** Den (10.0.0.30) plays `currentUri`, at song 2, 1:23 in; every other speaker takes whatever it's told. */
function speakers({ currentUri, state = "PLAYING", failOn }: { currentUri: string; state?: string; failOn?: string }) {
  callSoap.mockImplementation(async (ip: string, _service: string, action: string) => {
    if (ip === failOn) throw new SonosSoapError("Transition not available (code=701)", 500, "701");
    if (ip !== "10.0.0.30") return {};
    switch (action) {
      case "GetMediaInfo": return { CurrentURI: currentUri, CurrentURIMetaData: "<DIDL-Lite>radio</DIDL-Lite>" };
      case "GetTransportInfo": return { CurrentTransportState: state };
      case "GetTransportSettings": return { PlayMode: "REPEAT_ALL" };
      case "GetPositionInfo": return { Track: "2", RelTime: "0:01:23" };
      case "Browse": return { Result: `<DIDL-Lite>${QUEUE_ITEM(1)}${QUEUE_ITEM(2)}</DIDL-Lite>`, TotalMatches: "2" };
      default: return {};
    }
  });
}

const callsTo = (ip: string) => callSoap.mock.calls.filter((call) => call[0] === ip).map((call) => [call[2], call[3]] as [string, Record<string, unknown>]);
const actionsOn = (ip: string) => callsTo(ip).map(([action]) => action);

describe("mirrorPlayback", () => {
  beforeEach(() => {
    callSoap.mockReset();
    discoverSsdp.mockReset();
  });

  it("starts a shuffled queue at the song the room plays, even in a room that shuffles already", async () => {
    const den = new FakeQueueSpeaker("RINCON_A", ["s1", "s2", "s3", "s4"], { track: 2, mode: "SHUFFLE" });
    const office = new FakeQueueSpeaker("RINCON_B", ["old1", "old2", "old3"], { mode: "SHUFFLE_NOREPEAT", state: "STOPPED" });
    const fakes: Record<string, FakeQueueSpeaker> = { "10.0.0.30": den, "10.0.0.35": office };
    callSoap.mockImplementation(async (ip: string, _service: string, action: string, args: Record<string, unknown>) => fakes[ip].handle(action, args));

    await service([group(DEN), group(OFFICE, [OFFICE, LIVING])]).mirrorPlayback("RINCON_A:1");
    expect(den.current).toBe("s3");
    expect(office.current).toBe("s3");
    expect(office.relTime).toBe("0:01:05");
    expect(office.mode).toBe("SHUFFLE");
    expect([...office.queue].sort()).toEqual(["s1", "s2", "s3", "s4"]);
  });

  it("copies the queue to every other group, each on its own, and starts it at the same song and second", async () => {
    speakers({ currentUri: "x-rincon-queue:RINCON_A#0" });
    const result = await service([group(DEN), group(OFFICE, [OFFICE, LIVING]), group(KITCHEN)]).mirrorPlayback("RINCON_A:1");
    expect(result).toEqual({ mirrored: ["Office + Living Room", "Kitchen"], failed: [] });

    // Nothing joins anything: no room is pointed at another one.
    expect(callSoap.mock.calls.some((call) => String(call[3]?.CurrentURI ?? "").startsWith("x-rincon:"))).toBe(false);
    for (const [ip, uuid] of [["10.0.0.35", "RINCON_B"], ["10.0.0.40", "RINCON_D"]]) {
      expect(actionsOn(ip).filter((action) => action !== "Browse" && action !== "GetPositionInfo")).toEqual(
        ["RemoveAllTracksFromQueue", "AddMultipleURIsToQueue", "SetAVTransportURI", "SetPlayMode", "Seek", "Seek", "Play"]
      );
      const calls = callsTo(ip);
      const added = calls.find(([action]) => action === "AddMultipleURIsToQueue")![1];
      expect(added.EnqueuedURIs).toBe("http://10.0.0.84:6173/api/stream/navidrome/t1 http://10.0.0.84:6173/api/stream/navidrome/t2");
      expect(String(added.EnqueuedURIsMetaData)).toContain('id="-1" parentID="-1"');
      expect(calls.find(([action]) => action === "SetAVTransportURI")![1].CurrentURI).toBe(`x-rincon-queue:${uuid}#0`);
      expect(calls.find(([action]) => action === "SetPlayMode")![1].NewPlayMode).toBe("REPEAT_ALL");
      expect(calls.filter(([action]) => action === "Seek").map(([, args]) => args.Target)).toEqual(["2", "0:01:23"]);
    }
    // Den itself is only read.
    expect(actionsOn("10.0.0.30").every((action) => action.startsWith("Get") || action === "Browse")).toBe(true);
  });

  it("tunes a stream in as it is, and leaves the rooms paused when the source is", async () => {
    speakers({ currentUri: "x-sonosapi-stream:s12345?sid=254&flags=8224&sn=0", state: "PAUSED_PLAYBACK" });
    await service([group(DEN), group(KITCHEN)]).mirrorPlayback("RINCON_A:1");
    expect(callsTo("10.0.0.40")).toEqual([
      ["SetAVTransportURI", { InstanceID: 0, CurrentURI: "x-sonosapi-stream:s12345?sid=254&flags=8224&sn=0", CurrentURIMetaData: "<DIDL-Lite>radio</DIDL-Lite>" }]
    ]);
  });

  it("names a room that couldn't, and plays on in the others", async () => {
    speakers({ currentUri: "x-rincon-queue:RINCON_A#0", failOn: "10.0.0.40" });
    const result = await service([group(DEN), group(OFFICE), group(KITCHEN)]).mirrorPlayback("RINCON_A:1");
    expect(result.mirrored).toEqual(["Office"]);
    expect(result.failed).toEqual([{ room: "Kitchen", error: "Transition not available (code=701)" }]);
    expect(actionsOn("10.0.0.35")).toContain("Play");
  });

  it("refuses what only grouping can share, and has nothing to do with one group", async () => {
    speakers({ currentUri: "x-sonos-vli:RINCON_A:1,spotify:abc" });
    await expect(service([group(DEN), group(KITCHEN)]).mirrorPlayback("RINCON_A:1")).rejects.toThrow(/only grouping can share/);
    expect(actionsOn("10.0.0.40")).toEqual([]);

    callSoap.mockClear();
    expect(await service([group(DEN, [DEN, { ...KITCHEN, coordinatorId: "RINCON_A" }])]).mirrorPlayback("RINCON_A:1")).toEqual({ mirrored: [], failed: [] });
    expect(callSoap).not.toHaveBeenCalled();
  });
});
