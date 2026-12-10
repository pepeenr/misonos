import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { GroupDropdown } from "./GroupDropdown.js";
import type { GroupOption } from "./groupPalette.js";
import { separationText } from "./roomGrouping.js";

const OFFICE: GroupOption = { id: "RINCON_A:1", key: "RINCON_A", name: "Mint", color: "#91d3c4", zoneList: "Office" };
const LIVING: GroupOption = { id: "RINCON_B:1", key: "RINCON_B", name: "Amber", color: "#f1b555", zoneList: "Living Room" };
const DEVICE: GroupOption = { id: "local-device", key: "local-device", name: "This device", color: "", zoneList: "Plays in this browser", device: true };

const openMenu = () => fireEvent.click(screen.getByRole("button", { name: /Office|This device/ }));

describe("GroupDropdown: unite and separate", () => {
  it("unites every room with the selected one, naming who joins", () => {
    const onUniteAll = vi.fn();
    render(<GroupDropdown options={[OFFICE, LIVING, DEVICE]} selectedId={OFFICE.id} selectedOption={OFFICE} onSelect={vi.fn()} onUniteAll={onUniteAll} uniteTargets={["Living Room", "Den"]} />);
    openMenu();
    const unite = screen.getByRole("button", { name: /Unite all rooms/ });
    expect(unite).toHaveTextContent("Living Room, Den join Office");
    fireEvent.click(unite);
    expect(onUniteAll).toHaveBeenCalledOnce();
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  });

  it("is off once every room plays together, and then offers to separate them", () => {
    const onSeparate = vi.fn();
    render(<GroupDropdown options={[OFFICE, DEVICE]} selectedId={OFFICE.id} selectedOption={OFFICE} onSelect={vi.fn()} onUniteAll={vi.fn()} uniteTargets={[]} onSeparate={onSeparate} separateHint="Den splits off, quiet. Office plays on." />);
    openMenu();
    expect(screen.getByRole("button", { name: /Unite all rooms/ })).toBeDisabled();
    expect(screen.getByText("Every room already plays together")).toBeInTheDocument();
    const separate = screen.getByRole("button", { name: /Separate rooms/ });
    expect(separate).toHaveTextContent("Den splits off, quiet. Office plays on.");
    fireEvent.click(separate);
    expect(onSeparate).toHaveBeenCalledOnce();
  });

  it("offers neither on This device, nor Separate for a room alone", () => {
    const { unmount } = render(<GroupDropdown options={[OFFICE, DEVICE]} selectedId={DEVICE.id} selectedOption={DEVICE} onSelect={vi.fn()} onPauseAll={vi.fn()} />);
    openMenu();
    expect(screen.queryByRole("button", { name: /Unite all rooms/ })).not.toBeInTheDocument();
    unmount();
    render(<GroupDropdown options={[OFFICE, LIVING, DEVICE]} selectedId={OFFICE.id} selectedOption={OFFICE} onSelect={vi.fn()} onUniteAll={vi.fn()} uniteTargets={["Living Room"]} />);
    openMenu();
    expect(screen.queryByRole("button", { name: /Separate rooms/ })).not.toBeInTheDocument();
  });

  it("says who splits off and who plays on", () => {
    const name = (uuid: string) => ({ L: "Living Room", O: "Office", D: "Den", K: "Kitchen" })[uuid] ?? uuid;
    expect(separationText({ stays: ["L", "O"], splits: [["D"]] }, name)).toBe("Den splits off, quiet. Living Room + Office play on.");
    expect(separationText({ stays: ["L"], splits: [["O"], ["D", "K"]] }, name)).toBe("Office and Den + Kitchen split off, quiet. Living Room plays on.");
  });
});
