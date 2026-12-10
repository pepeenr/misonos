import { describe, expect, it } from "vitest";
import { groupLayoutOf, parseGroupLayout, separationPlan, type GroupLayout } from "../src/grouping.js";
import type { SonosGroup, SonosZone } from "../src/types.js";

const zone = (uuid: string, extra: Partial<SonosZone> = {}): SonosZone =>
  ({ id: uuid, uuid, name: uuid, ipAddress: "", location: "", visible: true, ...extra });
const group = (coordinatorId: string, zones: SonosZone[]): SonosGroup =>
  ({ id: `${coordinatorId}:1`, coordinatorId, coordinatorName: coordinatorId, zones });

// Living Room is a stereo pair (LIVING_R hidden); Office was with it, Den and Kitchen alone.
const LIVING = zone("LIVING"), LIVING_R = zone("LIVING_R", { visible: false }), OFFICE = zone("OFFICE"), DEN = zone("DEN"), KITCHEN = zone("KITCHEN");
const BEFORE: GroupLayout = {
  savedAt: "2026-12-10T10:00:00.000Z",
  groups: [
    { coordinatorId: "LIVING", zoneIds: ["LIVING", "OFFICE"] },
    { coordinatorId: "DEN", zoneIds: ["DEN"] },
    { coordinatorId: "KITCHEN", zoneIds: ["KITCHEN"] }
  ]
};
const UNITED = group("LIVING", [LIVING, LIVING_R, OFFICE, DEN, KITCHEN]);

describe("grouping", () => {
  it("records each group's coordinator and visible rooms", () => {
    const layout = groupLayoutOf([group("LIVING", [LIVING, LIVING_R, OFFICE]), group("DEN", [DEN]), group("KITCHEN", [KITCHEN])], BEFORE.savedAt);
    expect(layout).toEqual(BEFORE);
    expect(parseGroupLayout(JSON.parse(JSON.stringify(layout)))).toEqual(BEFORE);
    expect(parseGroupLayout(null)).toBeUndefined();
    expect(parseGroupLayout({ savedAt: "x", groups: [{ coordinatorId: 1 }] })).toBeUndefined();
  });

  it("splits a united group back into the groups from before; the coordinator's keep playing", () => {
    expect(separationPlan(UNITED, BEFORE)).toEqual({ stays: ["LIVING", "OFFICE"], splits: [["DEN"], ["KITCHEN"]] });
  });

  it("re-forms an old group that left together, led by its old coordinator", () => {
    const layout: GroupLayout = { ...BEFORE, groups: [{ coordinatorId: "DEN", zoneIds: ["DEN"] }, { coordinatorId: "LIVING", zoneIds: ["OFFICE", "LIVING", "KITCHEN"] }] };
    expect(separationPlan(group("DEN", [DEN, OFFICE, LIVING, LIVING_R, KITCHEN]), layout)).toEqual({ stays: ["DEN"], splits: [["LIVING", "OFFICE", "KITCHEN"]] });
  });

  it("sends every room off alone without a layout, and a room the layout doesn't know", () => {
    expect(separationPlan(UNITED)).toEqual({ stays: ["LIVING"], splits: [["OFFICE"], ["DEN"], ["KITCHEN"]] });
    const partial: GroupLayout = { ...BEFORE, groups: BEFORE.groups.filter((before) => before.coordinatorId !== "KITCHEN") };
    expect(separationPlan(UNITED, partial)).toEqual({ stays: ["LIVING", "OFFICE"], splits: [["DEN"], ["KITCHEN"]] });
  });

  it("has nothing to split for a room alone", () => {
    expect(separationPlan(group("DEN", [DEN]), BEFORE)).toEqual({ stays: ["DEN"], splits: [] });
  });
});
