"use client";

import { markPoster, Poster } from "./ui/Poster";
import type { CSSProperties } from "react";
import { Star } from "lucide-react";
import { cn } from "@/lib/utils";

interface MovieCardProps {
  id: number;
  title: string;
  posterUrl?: string | null;
  mediaType?: "movie" | "tv" | string;
  releaseYear?: number;
  voteAverage?: number;
  score?: number;
  showScore?: boolean;
  genres?: string[];
  onClick: (id: number, type: "movie" | "series") => void;
  dimmed?: boolean;
  onFocusEnter?: () => void;
  onFocusLeave?: () => void;
  className?: string;
  style?: CSSProperties;
}

export function MovieCard({
  id,
  title,
  posterUrl,
  mediaType = "movie",
  releaseYear,
  voteAverage,
  score,
  showScore = false,
  genres,
  onClick,
  className,
  style,
}: MovieCardProps) {
  const isSeries = mediaType === "tv" || mediaType === "series";
  const open = (element: HTMLElement) => {
    markPoster(element);
    onClick(id, isSeries ? "series" : "movie");
  };

  return (
    <div
      role="button"
      tabIndex={0}
      aria-label={`${title}${releaseYear ? `, ${releaseYear}` : ""} · ${isSeries ? "Series" : "Movie"}`}
      data-title={title}
      className={cn(
        "ct-movie-card group relative w-28 md:w-36 shrink-0 rounded-xl cursor-pointer select-none outline-none",
        "focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-background",
        className,
      )}
      style={style}
      onClick={(e) => open(e.currentTarget)}
      onKeyDown={(e) => {
        if (!e.repeat && (e.key === "Enter" || e.key === " ")) {
          e.preventDefault();
          open(e.currentTarget);
        }
      }}
    >
      {/* ── Poster ── */}
      <div className="relative rounded-xl aspect-[2/3] overflow-hidden">
        <Poster url={posterUrl} title={title} />
        {/* Gradient overlay */}
        <div className="ct-poster-gradient absolute inset-x-0 bottom-0 h-[55%] rounded-b-xl pointer-events-none bg-gradient-to-t from-black/80 via-black/35 to-transparent" />

        {showScore && score !== undefined && (
          <div className="match-badge ct-badge absolute top-2 right-2 px-2 py-0.5 rounded-full text-xs font-bold text-white">
            {score}%
          </div>
        )}

        {!showScore && voteAverage !== undefined && voteAverage > 0 && (
          <div className="ct-badge absolute top-2 right-2 bg-black/70 text-white text-xs font-bold px-2 py-0.5 rounded-full flex items-center gap-1">
            <Star className="w-3 h-3 text-yellow-400 fill-yellow-400" />
            {voteAverage.toFixed(1)}
          </div>
        )}
      </div>

      {/* ── Text ── */}
      <div className="pt-2 pb-1 px-0.5">
        <p className="ct-card-title font-semibold text-sm line-clamp-2 leading-snug opacity-95">
          {title}
        </p>
        <div className="ct-card-meta flex items-center gap-1.5 mt-1.5 flex-wrap opacity-85">
          <span
            className={cn(
              "px-1.5 py-0.5 rounded text-[10px] font-bold uppercase",
              isSeries
                ? "bg-purple-500/20 text-purple-400"
                : "bg-primary/20 text-primary",
            )}
          >
            {isSeries ? "Series" : "Movie"}
          </span>
          {releaseYear && releaseYear > 0 && (
            <span className="text-xs text-muted-foreground">{releaseYear}</span>
          )}
        </div>
        {genres && genres.length > 0 && (
          <p className="ct-card-meta text-[11px] text-muted-foreground mt-1 line-clamp-1 opacity-85">
            {genres.slice(0, 3).join(" · ")}
          </p>
        )}
      </div>
    </div>
  );
}
