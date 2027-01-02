import { Airplay, Cable, Tv } from "lucide-react";
import { ServiceIcon } from "./SourcePicker.js";

// Every source by name, switched-off ones too: their songs stay in the history.
const SOURCE_NAMES: Record<string, string> = {
  "spotify": "Spotify",
  "navidrome": "Navidrome",
  "youtube-music": "YouTube Music",
  "grateful-dead-archive": "Grateful Dead Archive",
  "live-music-archive": "Live Music Archive",
  "phish-in": "Phish.in",
  "podcasts": "Podcasts",
  "tunein": "TuneIn",
  "airplay": "AirPlay",
  "tv": "TV",
  "line-in": "Line-in"
};

// What plays straight into the speakers isn't a source with a logo.
const INPUT_ICONS = { "airplay": Airplay, "tv": Tv, "line-in": Cable };

interface SourceBadgeProps {
  /** A source's id, or "airplay", "tv", "line-in" (NowPlaying.source). */
  source: string;
  /** Uploaded logos: source id → version. */
  customIcons?: Record<string, string>;
  /** Only the logo, for a list; the name is its tooltip and what a screen reader says. */
  iconOnly?: boolean;
}

/** Where a song comes from: the source's logo and name. */
export function SourceBadge({ source, customIcons = {}, iconOnly = false }: SourceBadgeProps) {
  const name = SOURCE_NAMES[source] ?? source;
  const InputIcon = INPUT_ICONS[source as keyof typeof INPUT_ICONS];
  const icon = InputIcon ? <InputIcon size={16} aria-hidden="true" /> : <ServiceIcon sourceId={source} customVersion={customIcons[source]} />;
  return iconOnly
    ? <span className="source-badge" role="img" aria-label={`From ${name}`} title={name}>{icon}</span>
    : <span className="source-badge" title={`This song comes from ${name}`}>{icon}{name}</span>;
}
