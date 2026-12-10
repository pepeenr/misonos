import type { BridgeSnapshot, SonosGroup } from "./types.js";

// "Unite all rooms" groups the whole house; "Separate rooms" splits a group again. Both
// the bridge (which moves the rooms) and the app (which says who will move) use this.

/** How the rooms were grouped before "Unite all rooms": each group's coordinator and visible rooms (uuids). */
export interface GroupLayout {
  savedAt: string;
  groups: { coordinatorId: string; zoneIds: string[] }[];
}

/**
 * What "Separate rooms" does to a group. `stays`: the rooms that stay with its
 * coordinator and keep playing. `splits`: the groups that split off, quiet; each one's
 * first room leads it and the others join that room.
 */
export interface SeparationPlan {
  stays: string[];
  splits: string[][];
}

/** The answer to uniting or separating: the rooms as they are now, the layout Separate restores, and the rooms that wouldn't move. */
export interface GroupingResult {
  snapshot: BridgeSnapshot;
  layout?: GroupLayout;
  failed: string[];
}

export function groupLayoutOf(groups: SonosGroup[], savedAt = new Date().toISOString()): GroupLayout {
  return {
    savedAt,
    groups: groups
      .map((group) => ({ coordinatorId: group.coordinatorId, zoneIds: group.zones.filter((zone) => zone.visible).map((zone) => zone.uuid) }))
      .filter((group) => group.zoneIds.length > 0)
  };
}

/** A stored layout, or undefined for anything else (none saved, or not one). */
export function parseGroupLayout(value: unknown): GroupLayout | undefined {
  if (!value || typeof value !== "object") return undefined;
  const { savedAt, groups } = value as Partial<GroupLayout>;
  if (typeof savedAt !== "string" || !Array.isArray(groups)) return undefined;
  const valid = groups.every((group) =>
    group && typeof group.coordinatorId === "string" && Array.isArray(group.zoneIds) && group.zoneIds.every((id) => typeof id === "string")
  );
  return valid ? { savedAt, groups } : undefined;
}

/**
 * Back to the groups from before uniting: the rooms that were with the coordinator stay,
 * every other old group re-forms (led by its old coordinator when it's here). A room the
 * layout doesn't know, or every room when there's no layout, goes off on its own.
 */
export function separationPlan(group: SonosGroup, layout?: GroupLayout): SeparationPlan {
  const rooms = group.zones.filter((zone) => zone.visible).map((zone) => zone.uuid);
  const keeper = layout?.groups.find((before) => before.zoneIds.includes(group.coordinatorId));
  const stays = rooms.filter((id) => id === group.coordinatorId || keeper?.zoneIds.includes(id));
  const leaving = rooms.filter((id) => !stays.includes(id));
  const placed = new Set<string>();
  const splits: string[][] = [];
  for (const before of layout?.groups ?? []) {
    if (before === keeper) continue;
    const part = before.zoneIds.filter((id) => leaving.includes(id) && !placed.has(id));
    if (part.length === 0) continue;
    const lead = part.includes(before.coordinatorId) ? before.coordinatorId : part[0];
    splits.push([lead, ...part.filter((id) => id !== lead)]);
    part.forEach((id) => placed.add(id));
  }
  for (const id of leaving) if (!placed.has(id)) splits.push([id]);
  return { stays, splits };
}
