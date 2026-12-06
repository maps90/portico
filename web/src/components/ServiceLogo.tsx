import { Plug } from "lucide-react";
import {
  siApachesuperset,
  siClickhouse,
  siFigma,
  siGrafana,
  siGithub,
  siGooglecalendar,
  siGoogledocs,
  siGoogledrive,
  siGooglesheets,
  siGoogleslides,
  siJira,
  type SimpleIcon,
} from "simple-icons";

/**
 * Official brand marks (via simple-icons) rather than hand-copied approximations,
 * tinted with each vendor's own colour so a service is recognisable before you read
 * the row. Anything not in the map falls back to a neutral icon, so the registry can
 * grow without the UI breaking.
 */
const BRANDS: Record<string, SimpleIcon> = {
  atlassian: siJira,
  "google-drive": siGoogledrive,
  "google-calendar": siGooglecalendar,
  "google-docs": siGoogledocs,
  "google-sheets": siGooglesheets,
  "google-slides": siGoogleslides,
  figma: siFigma,
  grafana: siGrafana,
  superset: siApachesuperset,
  clickhouse: siClickhouse,
  github: siGithub,
};

/**
 * Marks simple-icons no longer ships (Slack asked for its removal), drawn in the
 * vendor's own colours: one [colour, path] per part of the logo.
 */
const MULTICOLOR: Record<string, [string, string][]> = {
  slack: [
    ["#E01E5A", "M5.042 15.165a2.528 2.528 0 0 1-2.52 2.523A2.528 2.528 0 0 1 0 15.165a2.527 2.527 0 0 1 2.522-2.52h2.52v2.52zM6.313 15.165a2.527 2.527 0 0 1 2.521-2.52 2.527 2.527 0 0 1 2.521 2.52v6.313A2.528 2.528 0 0 1 8.834 24a2.528 2.528 0 0 1-2.521-2.522v-6.313z"],
    ["#36C5F0", "M8.834 5.042a2.528 2.528 0 0 1-2.521-2.52A2.528 2.528 0 0 1 8.834 0a2.528 2.528 0 0 1 2.521 2.522v2.52H8.834zM8.834 6.313a2.528 2.528 0 0 1 2.521 2.521 2.528 2.528 0 0 1-2.521 2.521H2.522A2.528 2.528 0 0 1 0 8.834a2.528 2.528 0 0 1 2.522-2.521h6.312z"],
    ["#2EB67D", "M18.956 8.834a2.528 2.528 0 0 1 2.522-2.521A2.528 2.528 0 0 1 24 8.834a2.528 2.528 0 0 1-2.522 2.521h-2.522V8.834zM17.688 8.834a2.528 2.528 0 0 1-2.523 2.521 2.527 2.527 0 0 1-2.52-2.521V2.522A2.527 2.527 0 0 1 15.165 0a2.528 2.528 0 0 1 2.523 2.522v6.312z"],
    ["#ECB22E", "M15.165 18.956a2.528 2.528 0 0 1 2.523 2.522A2.528 2.528 0 0 1 15.165 24a2.527 2.527 0 0 1-2.52-2.522v-2.522h2.52zM15.165 17.688a2.527 2.527 0 0 1-2.52-2.523 2.526 2.526 0 0 1 2.52-2.52h6.313A2.527 2.527 0 0 1 24 15.165a2.528 2.528 0 0 1-2.522 2.523h-6.313z"],
  ],
};

export function ServiceLogo({ id }: { id: string }): JSX.Element {
  const brand = BRANDS[id];
  const parts = MULTICOLOR[id];

  return (
    <span
      className={
        "grid h-9 w-9 shrink-0 place-items-center rounded-[9px] border border-line bg-surface-2 " +
        // GitHub's brand black would sink into the dark surface, so lift it to the
        // foreground there. The mark draws in currentColor to make that possible.
        (id === "github" ? "dark:!text-fg" : "")
      }
      style={brand ? { color: `#${brand.hex}` } : undefined}
      aria-hidden="true"
    >
      {parts ? (
        <svg viewBox="0 0 24 24" className="h-[18px] w-[18px]">
          {parts.map(([fill, d]) => (
            <path key={fill} d={d} fill={fill} />
          ))}
        </svg>
      ) : brand ? (
        <svg viewBox="0 0 24 24" fill="currentColor" className="h-[18px] w-[18px]">
          <path d={brand.path} />
        </svg>
      ) : (
        <Plug size={18} strokeWidth={1.75} />
      )}
    </span>
  );
}
