import { useRef, useState, useEffect, useCallback, useId } from "react";
import type { CSSProperties } from "react";
import { MovieCard } from "./MovieCard";
import { ChevronLeft, ChevronRight } from "lucide-react";

export interface RowItem {
  id?: number;
  movieId?: number;
  title: string;
  poster_url?: string | null;
  poster_path?: string | null;
  media_type?: string;
  release_year?: number;
  vote_average?: number;
  score?: number;
  genre_ids?: number[];
  genres?: string[];
}

interface HorizontalRowProps {
  title: string;
  subtitle?: string;
  items: RowItem[];
  showScore?: boolean;
  accentBorder?: boolean;
  entranceIndex?: number;
  onSelect: (id: number, type: "movie" | "series") => void;
}

export function HorizontalRow({
  title,
  subtitle,
  items,
  showScore = false,
  accentBorder = false,
  entranceIndex,
  onSelect,
}: HorizontalRowProps) {
  const rowId = useId();
  const scrollRef = useRef<HTMLDivElement>(null);
  const [selected, setSelected] = useState(0);
  const [showLeftArrow, setShowLeftArrow] = useState(false);
  const [showRightArrow, setShowRightArrow] = useState(true);

  const scrollRow = (direction: "left" | "right") => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollBy({
      left: (direction === "left" ? -1 : 1) * (el.children[0].clientWidth + 16),
    });
  };
  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const next = Math.max(
      0,
      Math.min(items.length - 1, selected + (e.key === "ArrowLeft" ? -1 : 1)),
    );
    scrollRef.current?.children[next]
      ?.querySelector<HTMLElement>("[role=button]")
      ?.focus();
  };

  const handleScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el || !el.children.length) return;
    setShowLeftArrow(el.scrollLeft > 1);
    setShowRightArrow(el.scrollLeft < el.scrollWidth - el.clientWidth - 1);
    setSelected(
      Math.max(
        0,
        Math.min(
          items.length - 1,
          Math.round(el.scrollLeft / (el.children[0].clientWidth + 16)),
        ),
      ),
    );
  }, [items.length]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const observer = new ResizeObserver(handleScroll);
    observer.observe(el);
    return () => observer.disconnect();
  }, [handleScroll]);

  if (items.length === 0) return null;

  return (
    <section
      aria-label={title || "Recommendations"}
      className={`ct-stagger-item${accentBorder ? " ct-accent-border" : ""}`}
      style={
        entranceIndex === undefined
          ? undefined
          : ({
              "--ct-stagger-delay": `${entranceIndex * 55}ms`,
            } as CSSProperties)
      }
    >
      <div className="flex items-center gap-2 mb-3">
        <div className="flex-1">
          {title && <h2 className="text-xl font-bold">{title}</h2>}
          {subtitle && (
            <p className="text-sm text-muted-foreground">{subtitle}</p>
          )}
        </div>
        <span className="text-sm tabular-nums text-muted-foreground">
          {selected + 1} / {items.length}
        </span>
        {(["left", "right"] as const).map((side) => (
          <button
            key={side}
            disabled={side === "left" ? !showLeftArrow : !showRightArrow}
            className="grid place-items-center size-11 rounded-full border border-border disabled:opacity-40 hover:text-primary"
            onClick={() => scrollRow(side)}
            aria-label={"Scroll " + side}
          >
            {side === "left" ? (
              <ChevronLeft size={18} />
            ) : (
              <ChevronRight size={18} />
            )}
          </button>
        ))}
      </div>
      <div className="relative">
        <div
          ref={scrollRef}
          role="list"
          aria-label={title || "Recommendations"}
          tabIndex={0}
          onKeyDown={handleKeyDown}
          onScroll={handleScroll}
          // py-4 gives lifted cards room to breathe vertically without being clipped
          // overflow-y-visible would fight overflow-x-auto, so we use padding instead
          className="ct-rail flex gap-4 overflow-x-auto py-4 -my-4 snap-x snap-mandatory hide-scrollbar focus:outline-none"
          style={{ WebkitOverflowScrolling: "touch" }}
        >
          {items.map((item, index) => {
            const id = item.movieId ?? item.id ?? 0;
            const posterUrl =
              item.poster_url ||
              (item.poster_path
                ? `https://image.tmdb.org/t/p/w342${item.poster_path}`
                : null);

            return (
              <div
                key={`${rowId}-${id}-${index}`}
                role="listitem"
                className="snap-start shrink-0 ct-card-lift-wrapper"
                data-selected={selected === index}
                onFocus={() => setSelected(index)}
                style={
                  {
                    "--ct-stagger-delay": `${Math.min(index, 12) * 45}ms`,
                  } as CSSProperties
                }
              >
                <MovieCard
                  id={id}
                  title={item.title}
                  posterUrl={posterUrl}
                  mediaType={item.media_type}
                  releaseYear={item.release_year}
                  voteAverage={item.vote_average}
                  score={item.score}
                  showScore={showScore}
                  genres={item.genres}
                  onClick={onSelect}
                />
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
