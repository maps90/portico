import { Link } from "react-router-dom";
import { Heart } from "lucide-react";
import type { SpaceCard } from "../api.js";
import { ago } from "../format.js";

/** A stable hue per Space, so each tile is recognisable at a glance. */
const hue = (s: string): number => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);

export function SpaceTile({ slug, title }: { slug: string; title: string }): JSX.Element {
  return (
    <span
      aria-hidden="true"
      className="grid w-12 shrink-0 place-items-center self-stretch rounded-l-card text-lg font-semibold text-white"
      style={{ background: `hsl(${hue(slug)} 55% 42%)` }}
    >
      {title.trim().charAt(0).toUpperCase() || "S"}
    </span>
  );
}

/** One Space in a grid: tile, title, description, owner and age, hearts. */
export function SpaceCardView({
  space,
  onFavorite,
}: {
  space: SpaceCard;
  onFavorite: (on: boolean) => void;
}): JSX.Element {
  return (
    <li className="flex min-h-[112px] rounded-card border border-line bg-surface shadow-card transition-colors hover:border-line-strong">
      <SpaceTile slug={space.slug} title={space.title} />
      <div className="flex min-w-0 flex-1 flex-col gap-1 p-3">
        <div className="flex items-start gap-2">
          <Link to={`/s/${space.slug}`} className="min-w-0 flex-1 truncate font-medium text-fg no-underline hover:underline">
            {space.title}
          </Link>
          <button
            type="button"
            className={`inline-flex items-center gap-1 text-xs ${space.favorited ? "text-danger" : "text-fg-subtle hover:text-fg"}`}
            aria-pressed={space.favorited}
            aria-label={space.favorited ? `Remove ${space.title} from favourites` : `Add ${space.title} to favourites`}
            onClick={() => onFavorite(!space.favorited)}
          >
            <Heart size={14} fill={space.favorited ? "currentColor" : "none"} aria-hidden="true" />
            {space.favorites > 0 ? space.favorites : null}
          </button>
        </div>
        <p className="line-clamp-2 text-[13px] text-fg-muted">{space.description || "No description."}</p>
        <div className="mt-auto flex flex-wrap items-center gap-2 text-xs text-fg-subtle">
          <span className="truncate">{space.mine ? "you" : space.ownerEmail}</span>
          <span>· updated {ago(space.updatedAt)}</span>
          {space.isNew ? <span className="badge badge-connected py-0">New</span> : null}
        </div>
      </div>
    </li>
  );
}
