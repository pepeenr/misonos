import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { DialogProvider, useDialogs } from "../src/dialogs.js";

let dialogs: ReturnType<typeof useDialogs>;
function Grab() {
  dialogs = useDialogs();
  return null;
}

describe("confirm dialog", () => {
  it("shows a title over the message, and a trash badge for removals", async () => {
    const { container } = render(<DialogProvider><Grab /></DialogProvider>);
    let answer: Promise<boolean> = Promise.resolve(false);
    act(() => {
      answer = dialogs.confirm({ title: "Clear the queue?", message: "All 50 songs will be removed from Lime.", confirmLabel: "Clear", tone: "danger" });
    });
    const dialog = screen.getByRole("dialog", { name: "Clear the queue?" });
    expect(dialog).toHaveClass("danger");
    expect(screen.getByRole("heading", { name: "Clear the queue?" })).toBeInTheDocument();
    expect(screen.getByText("All 50 songs will be removed from Lime.")).not.toHaveClass("lead");
    expect(container.querySelector(".confirm-modal-icon")).not.toBeNull();
    expect(screen.getByRole("button", { name: "Clear" })).toHaveFocus();

    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    await expect(answer).resolves.toBe(true);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("makes a lone message the heading, without a badge, and cancels on Escape", async () => {
    const { container } = render(<DialogProvider><Grab /></DialogProvider>);
    let answer: Promise<boolean> = Promise.resolve(true);
    act(() => {
      answer = dialogs.confirm({ message: "Change volume from 10% to 90%?", confirmLabel: "Change volume" });
    });
    const dialog = screen.getByRole("dialog", { name: "Change volume from 10% to 90%?" });
    expect(dialog).not.toHaveClass("danger");
    expect(screen.getByText("Change volume from 10% to 90%?")).toHaveClass("lead");
    expect(container.querySelector(".confirm-modal-icon")).toBeNull();

    fireEvent.keyDown(dialog, { key: "Escape" });
    await expect(answer).resolves.toBe(false);
  });
});
