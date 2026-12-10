import type { SeparationPlan } from "@misonos/sonos-protocol";

// "Unite all rooms" and "Separate rooms" in the room menu.

/** Shared with the bridge, which saves how the rooms were grouped on "Unite all rooms". */
export const GROUP_LAYOUT_PREF = "groupsBeforeUnite";

/** What "Separate rooms" will do, e.g. "Den splits off, quiet. Living Room + Office play on." */
export function separationText(plan: SeparationPlan, name: (uuid: string) => string): string {
  const parts = plan.splits.map((ids) => ids.map(name).join(" + "));
  const leaving = parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
  const one = parts.length === 1 && plan.splits[0].length === 1;
  const stays = plan.stays.map(name).join(" + ");
  return `${leaving} ${one ? "splits" : "split"} off, quiet.${stays ? ` ${stays} ${plan.stays.length === 1 ? "plays" : "play"} on.` : ""}`;
}
