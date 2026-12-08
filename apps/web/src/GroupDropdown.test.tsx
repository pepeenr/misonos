import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { GroupDropdown } from "./GroupDropdown.js";
import type { GroupOption } from "./groupPalette.js";

const OFFICE: GroupOption = { id: "RINCON_A:1", key: "RINCON_A", name: "Mint", color: "#91d3c4", zoneList: "Office" };
const LIVING: GroupOption = { id: "RINCON_B:1", key: "RINCON_B", name: "Amber", color: "#f1b555", zoneList: "Living Room" };
const DEVICE: GroupOption = { id: "local-device", key: "local-device", name: "This device", color: "", zoneList: "Plays in this browser", device: true };

const openMenu = () => fireEvent.click(screen.getByRole("button", { name: /Office|This device/ }));

describe("GroupDropdown mirror", () => {
  it("mirrors the selected room to the others, naming who gets it", () => {
    const onMirrorAll = vi.fn();
    render(<GroupDropdown options={[OFFICE, LIVING, DEVICE]} selectedId={OFFICE.id} selectedOption={OFFICE} onSelect={vi.fn()} onMirrorAll={onMirrorAll} mirrorTargets={["Living Room"]} />);
    openMenu();
    const mirror = screen.getByRole("button", { name: /Mirror to all rooms/ });
    expect(mirror).toHaveTextContent("Living Room plays it too, on its own");
    fireEvent.click(mirror);
    expect(onMirrorAll).toHaveBeenCalledOnce();
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  });

  it("is off once every room plays together", () => {
    render(<GroupDropdown options={[OFFICE, DEVICE]} selectedId={OFFICE.id} selectedOption={OFFICE} onSelect={vi.fn()} onMirrorAll={vi.fn()} mirrorTargets={[]} />);
    openMenu();
    expect(screen.getByRole("button", { name: /Mirror to all rooms/ })).toBeDisabled();
    expect(screen.getByText("Every room already plays together")).toBeInTheDocument();
  });

  it("isn't offered on This device", () => {
    render(<GroupDropdown options={[OFFICE, DEVICE]} selectedId={DEVICE.id} selectedOption={DEVICE} onSelect={vi.fn()} onPauseAll={vi.fn()} />);
    openMenu();
    expect(screen.queryByRole("button", { name: /Mirror to all rooms/ })).not.toBeInTheDocument();
  });
});
