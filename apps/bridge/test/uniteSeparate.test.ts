import type { BridgeSnapshot, GroupLayout, SonosGroup, SonosZone } from "@misonos/sonos-protocol";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadConfig } from "../src/config.js";
import { SonosSoapError } from "../src/sonosSoap.js";
import { SonosService } from "../src/sonosService.js";

const { callSoap, discoverSsdp } = vi.hoisted(() => ({ callSoap: vi.fn(), discoverSsdp: vi.fn() }));
vi.mock("../src/ssdp.js", () => ({ discoverSsdp }));
vi.mock("../src/sonosSoap.js", async (importActual) => ({ ...(await importActual<typeof import("../src/sonosSoap.js")>()), callSoap }));

const zone = (uuid: string, name: string, ip: string, extra: Partial<SonosZone> = {}): SonosZone =>
  ({ id: uuid, uuid, name, ipAddress: ip, location: "", coordinatorId: uuid, groupId: `${uuid}:1`, visible: true, ...extra });

const OFFICE = zone("RINCON_A", "Office", "10.0.0.35");
const LIVING = zone("RINCON_B", "Living Room", "10.0.0.24");
// The right half of the Living Room stereo pair: hidden, follows its visible member.
const LIVING_R = zone("RINCON_C", "Living Room", "10.0.0.25", { visible: false, bondedTo: "RINCON_B", coordinatorId: "RINCON_B", groupId: "RINCON_B:1" });
const KITCHEN = zone("RINCON_D", "Kitchen", "10.0.0.40");
const DEN = zone("RINCON_E", "Den", "10.0.0.50");

function service(groups: SonosGroup[]) {
  const service = new SonosService({ ...loadConfig(), manualSpeakerIps: [] });
  const state = service as unknown as { zones: Map<string, SonosZone>; groups: Map<string, SonosGroup>; lastDiscovery: number; discover: () => Promise<BridgeSnapshot> };
  state.zones = new Map(groups.flatMap((group) => group.zones).map((member) => [member.uuid, member]));
  state.groups = new Map(groups.map((group) => [group.id, group]));
  state.lastDiscovery = Date.now();
  const discover = vi.fn(async () => ({ zones: [], groups: [] }) as unknown as BridgeSnapshot);
  state.discover = discover;
  return { service, discover };
}

const group = (id: string, coordinator: SonosZone, zones: SonosZone[]): SonosGroup =>
  ({ id, coordinatorId: coordinator.uuid, coordinatorName: coordinator.name, zones });
const calls = () => callSoap.mock.calls.map((call) => [call[0], call[2], call[3].CurrentURI].filter(Boolean));

describe("uniteAllZones", () => {
  beforeEach(() => {
    callSoap.mockReset();
    discoverSsdp.mockReset();
  });

  it("points every visible room outside the group at its coordinator, then rereads the topology", async () => {
    callSoap.mockResolvedValue({});
    const { service: sonos, discover } = service([
      group("RINCON_A:1", OFFICE, [OFFICE]),
      group("RINCON_B:1", LIVING, [LIVING, LIVING_R]),
      group("RINCON_D:1", KITCHEN, [KITCHEN])
    ]);
    expect((await sonos.uniteAllZones("RINCON_A:1")).failed).toEqual([]);
    expect(calls()).toEqual([
      ["10.0.0.24", "SetAVTransportURI", "x-rincon:RINCON_A"],
      ["10.0.0.40", "SetAVTransportURI", "x-rincon:RINCON_A"]
    ]);
    expect(discover).toHaveBeenCalledOnce();
  });

  it("does nothing when every room already plays with the group", async () => {
    const { service: sonos, discover } = service([group("RINCON_A:1", OFFICE, [OFFICE, { ...LIVING, coordinatorId: "RINCON_A", groupId: "RINCON_A:1" }])]);
    await sonos.uniteAllZones("RINCON_A:1");
    expect(callSoap).not.toHaveBeenCalled();
    expect(discover).not.toHaveBeenCalled();
  });

  it("carries on past a room that refuses, names it, and fails only when none could join", async () => {
    callSoap.mockImplementation(async (ip: string) => {
      if (ip === "10.0.0.24") throw new SonosSoapError("Transition not available (code=701)", 500, "701");
      return {};
    });
    const groups = [group("RINCON_A:1", OFFICE, [OFFICE]), group("RINCON_B:1", LIVING, [LIVING]), group("RINCON_D:1", KITCHEN, [KITCHEN])];
    const { service: sonos, discover } = service(groups);
    expect((await sonos.uniteAllZones("RINCON_A:1")).failed).toEqual(["Living Room"]);
    expect(callSoap).toHaveBeenCalledTimes(2);
    expect(discover).toHaveBeenCalledOnce();

    const { service: lonely } = service(groups.slice(0, 2));
    await expect(lonely.uniteAllZones("RINCON_A:1")).rejects.toBeInstanceOf(SonosSoapError);
  });
});

describe("separateGroup", () => {
  // Everything united on Living Room; before that, Office was with Living Room, and
  // Kitchen with Den (Den leading).
  const joined = (member: SonosZone) => ({ ...member, coordinatorId: "RINCON_B", groupId: "RINCON_B:1" });
  const UNITED = group("RINCON_B:1", LIVING, [LIVING, LIVING_R, joined(OFFICE), joined(KITCHEN), joined(DEN)]);
  const BEFORE: GroupLayout = {
    savedAt: "2026-12-10T10:00:00.000Z",
    groups: [
      { coordinatorId: "RINCON_B", zoneIds: ["RINCON_B", "RINCON_A"] },
      { coordinatorId: "RINCON_E", zoneIds: ["RINCON_D", "RINCON_E"] }
    ]
  };

  beforeEach(() => {
    callSoap.mockReset();
    discoverSsdp.mockReset();
  });

  it("re-forms the groups from before: each lead leaves first, quiet, then its rooms join it", async () => {
    callSoap.mockResolvedValue({});
    const { service: sonos, discover } = service([UNITED]);
    expect((await sonos.separateGroup(UNITED.id, BEFORE)).failed).toEqual([]);
    expect(calls()).toEqual([
      ["10.0.0.50", "BecomeCoordinatorOfStandaloneGroup"],
      ["10.0.0.40", "SetAVTransportURI", "x-rincon:RINCON_E"]
    ]);
    // Nothing tells the rooms that split off to play.
    expect(callSoap.mock.calls.some((call) => call[2] === "Play")).toBe(false);
    expect(discover).toHaveBeenCalledOnce();
  });

  it("sends every other room off alone when nothing was saved", async () => {
    callSoap.mockResolvedValue({});
    const { service: sonos } = service([UNITED]);
    await sonos.separateGroup(UNITED.id);
    expect(calls()).toEqual([
      ["10.0.0.35", "BecomeCoordinatorOfStandaloneGroup"],
      ["10.0.0.40", "BecomeCoordinatorOfStandaloneGroup"],
      ["10.0.0.50", "BecomeCoordinatorOfStandaloneGroup"]
    ]);
  });

  it("names the rooms of a group whose lead won't leave, and carries on", async () => {
    callSoap.mockImplementation(async (ip: string) => {
      if (ip === "10.0.0.50") throw new SonosSoapError("Transition not available (code=701)", 500, "701");
      return {};
    });
    const { service: sonos } = service([UNITED]);
    expect((await sonos.separateGroup(UNITED.id)).failed).toEqual(["Den"]);
    await expect(service([UNITED]).service.separateGroup(UNITED.id, { ...BEFORE, groups: [BEFORE.groups[0], { coordinatorId: "RINCON_E", zoneIds: ["RINCON_E", "RINCON_D"] }] }))
      .rejects.toBeInstanceOf(SonosSoapError);
  });

  it("leaves a room alone as it is", async () => {
    const { service: sonos, discover } = service([group("RINCON_E:1", DEN, [DEN])]);
    await sonos.separateGroup("RINCON_E:1", BEFORE);
    expect(callSoap).not.toHaveBeenCalled();
    expect(discover).not.toHaveBeenCalled();
  });
});
