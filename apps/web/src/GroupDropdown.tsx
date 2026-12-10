import { useEffect, useRef, useState } from "react";
import { AudioLines, ChevronDown, Group, Pause, Play, Smartphone, Ungroup } from "lucide-react";
import { IconCategoryPlus } from "@tabler/icons-react";
import type { PlaybackState } from "@misonos/sonos-protocol";
import { hexToRgba, type GroupOption } from "./groupPalette.js";

interface GroupDropdownProps {
  options: GroupOption[];
  selectedId?: string;
  selectedOption?: GroupOption;
  onSelect: (groupId: string) => void;
  onEditGroups?: () => void;
  playback?: Record<string, PlaybackState>;
  onTogglePlay?: (groupId: string, playing: boolean) => void;
  onPauseAll?: () => void;
  /** Every other room joins the selected group, to play what it plays, in sync. Absent on "This device". */
  onUniteAll?: () => void;
  /** The rooms that uniting would add; none when every room already plays together. */
  uniteTargets?: string[];
  /** Splits the selected group again. Absent while it's one room (or "This device"). */
  onSeparate?: () => void;
  /** Says who splits off, e.g. "Den goes back on its own, quiet". */
  separateHint?: string;
  onOpen?: () => void;
}

export function GroupDropdown({ options, selectedId, selectedOption, onSelect, onEditGroups, playback = {}, onTogglePlay, onPauseAll, onUniteAll, uniteTargets = [], onSeparate, separateHint, onOpen }: GroupDropdownProps) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const anyPlaying = Object.values(playback).some((state) => state === "PLAYING");

  const toggleOpen = () => {
    setOpen((current) => {
      const next = !current;
      if (next) onOpen?.();
      return next;
    });
  };

  useEffect(() => {
    if (!open) return;
    const onClick = (event: MouseEvent) => {
      if (!containerRef.current?.contains(event.target as Node)) setOpen(false);
    };
    // Handled here first, so the app's Esc (go back) doesn't also fire.
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.preventDefault(); setOpen(false); }
    };
    document.addEventListener("mousedown", onClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  if (options.length === 0) {
    return <div className="topbar-group-empty">No groups</div>;
  }

  return (
    <div className="topbar-group" ref={containerRef}>
      <button
        type="button"
        className="topbar-group-trigger"
        style={selectedOption && !selectedOption.device ? { background: hexToRgba(selectedOption.color, 0.18), borderColor: hexToRgba(selectedOption.color, 0.55) } : undefined}
        onClick={toggleOpen}
        aria-haspopup="listbox"
        aria-expanded={open}
      >
        {selectedOption ? (
          <>
            {selectedOption.device
              ? <Smartphone size={15} className="group-device-icon" aria-hidden="true" />
              : <span className="group-color-chip" style={{ background: selectedOption.color }} aria-hidden="true" />}
            {selectedId && playback[selectedId] === "PLAYING" ? (
              <AudioLines size={15} className="group-playing-indicator playing" aria-label="Playing" />
            ) : null}
            <span className="topbar-group-label">
              <strong>{selectedOption.name}</strong>
              {selectedOption.zoneList ? <small>{selectedOption.zoneList}</small> : null}
            </span>
          </>
        ) : (
          <span className="topbar-group-label"><strong>Select group</strong></span>
        )}
        <ChevronDown size={16} aria-hidden="true" />
      </button>
      {open ? (
        <ul className="topbar-group-menu" role="listbox">
          {options.map((option) => {
            const playing = playback[option.id] === "PLAYING";
            return (
              <li key={option.key} className="topbar-group-option">
                <button
                  type="button"
                  role="option"
                  aria-selected={option.id === selectedId}
                  className={option.id === selectedId ? "selected" : undefined}
                  style={option.device ? undefined : { background: hexToRgba(option.color, 0.18), borderColor: hexToRgba(option.color, 0.55) }}
                  onClick={() => { onSelect(option.id); setOpen(false); }}
                >
                  {option.device
                    ? <Smartphone size={15} className="group-device-icon" aria-hidden="true" />
                    : <span className="group-color-chip" style={{ background: option.color }} aria-hidden="true" />}
                  {playing ? <AudioLines size={15} className="group-playing-indicator playing" aria-label="Playing" /> : null}
                  <span className="topbar-group-label">
                    <strong>{option.name}</strong>
                    {option.zoneList ? <small>{option.zoneList}</small> : null}
                  </span>
                </button>
                {onTogglePlay ? (
                  <button
                    type="button"
                    className="group-play-toggle"
                    title={playing ? `Pause ${option.name}` : `Play ${option.name}`}
                    aria-label={playing ? `Pause ${option.name}` : `Play ${option.name}`}
                    onClick={(event) => { event.stopPropagation(); onTogglePlay(option.id, playing); }}
                  >
                    {playing ? <Pause size={16} /> : <Play size={16} />}
                  </button>
                ) : null}
              </li>
            );
          })}
          {onPauseAll || onUniteAll || onSeparate || onEditGroups ? <li className="topbar-group-menu-separator" aria-hidden="true" /> : null}
          {onPauseAll ? (
            <li>
              <button
                type="button"
                className="topbar-group-menu-action"
                disabled={!anyPlaying}
                onClick={() => { onPauseAll(); setOpen(false); }}
              >
                <Pause size={16} aria-hidden="true" />
                <span className="topbar-group-label"><strong>Pause all zones</strong></span>
              </button>
            </li>
          ) : null}
          {onUniteAll ? (
            <li>
              <button
                type="button"
                className="topbar-group-menu-action"
                disabled={uniteTargets.length === 0}
                onClick={() => { onUniteAll(); setOpen(false); }}
              >
                <Group size={16} aria-hidden="true" />
                <span className="topbar-group-label">
                  <strong>Unite all rooms</strong>
                  <small>
                    {uniteTargets.length === 0
                      ? "Every room already plays together"
                      : `${uniteTargets.join(", ")} ${uniteTargets.length === 1 ? "joins" : "join"} ${selectedOption?.zoneList || "this room"}`}
                  </small>
                </span>
              </button>
            </li>
          ) : null}
          {onSeparate ? (
            <li>
              <button
                type="button"
                className="topbar-group-menu-action"
                onClick={() => { onSeparate(); setOpen(false); }}
              >
                <Ungroup size={16} aria-hidden="true" />
                <span className="topbar-group-label">
                  <strong>Separate rooms</strong>
                  {separateHint ? <small>{separateHint}</small> : null}
                </span>
              </button>
            </li>
          ) : null}
          {onEditGroups ? (
            <li>
              <button
                type="button"
                className="topbar-group-menu-action"
                onClick={() => { onEditGroups(); setOpen(false); }}
              >
                <IconCategoryPlus size={16} aria-hidden="true" />
                <span className="topbar-group-label"><strong>Edit Groups</strong></span>
              </button>
            </li>
          ) : null}
        </ul>
      ) : null}
    </div>
  );
}
