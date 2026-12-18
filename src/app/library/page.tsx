"use client";

import { useEffect, useState, useCallback, useRef, useMemo } from "react";
import { toast } from "@/components/ui/Notifications";
import { MovieRow } from "@/features/movies/movieRepository";
import { markPoster, Poster } from "@/components/ui/Poster";
import { Segments } from "@/components/ui/Segments";
import { EmptyState } from "@/components/ui/EmptyState";
import { ErrorState } from "@/components/ui/ErrorState";
import { LibraryCardSkeleton } from "@/components/ui/Skeleton";
import { AppShell } from "@/components/AppShell";
import Link from "next/link";
import { removeWithMotion } from "@/components/ui/removal";
import { Modal } from "@/components/ui/Modal";
import { Plus, Search, Ellipsis } from "lucide-react";
import { isAnime } from "@/features/movies/animeClassifier";
import { MovieDetailsModal } from "@/components/MovieDetailsModal";
import { useAppStore } from "@/lib/appStore";
import { useScreenContext } from "@/lib/screenContext";
import { useIdempotentMutation, withIdempotencyKey, isIdempotencyError, getIdempotencyErrorCode } from "@/lib/idempotencyClient";

// Persist filter/scroll state across navigations
const SESSION_KEY = "ct-library-state";

interface LibrarySessionState {
  search: string;
  statusFilter: string;
  typeFilter: string;
  sortBy: string;
  scrollY: number;
}

function saveSession(s: LibrarySessionState) {
  try { sessionStorage.setItem(SESSION_KEY, JSON.stringify(s)); } catch {}
}

function loadSession(): Partial<LibrarySessionState> {
  try {
    const raw = sessionStorage.getItem(SESSION_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch { return {}; }
}

export default function MovieLibraryPage() {
  const { state, getLibrary, dispatch } = useAppStore();
  const { setScreenDetails } = useScreenContext();

  const [saved] = useState(loadSession);
  const [movies, setMovies] = useState<MovieRow[]>(state.library?.data ?? []);
  const [loading, setLoading] = useState(!state.library);
  const [error, setError] = useState(false);
  const [search, setSearch] = useState(saved.search ?? "");
  const [statusFilter, setStatusFilter] = useState(saved.statusFilter ?? "all");
  const [typeFilter, setTypeFilter] = useState(saved.typeFilter ?? "all");
  const [sortBy, setSortBy] = useState(saved.sortBy ?? "added_desc");
  const [actions, setActions] = useState<MovieRow | null>(null);
  const [selectedItem, setSelectedItem] = useState<{ id: number; type: "movie" | "series" } | null>(null);
  const scrollRestored = useRef(false);

  // Centralized idempotent mutation lifecycle
  const mutation = useIdempotentMutation();

  // Load from cache immediately, then refresh in background
  useEffect(() => {
    getLibrary(false)
      .then(data => { setMovies(data); setLoading(false); })
      .catch(() => {
        if (!state.library) setError(true);
        setLoading(false);
      });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Live UI sync when the AI chatbot mutates library/queue
  useEffect(() => {
    const onAgentMutated = (e: Event) => {
      const detail = (e as CustomEvent).detail as { invalidate?: string[] } | undefined;
      const targets = detail?.invalidate || [];
      if (targets.includes("library") || targets.includes("queue")) {
        getLibrary(true).then(data => setMovies(data)).catch(() => {});
      }
    };
    window.addEventListener("cinetaste:agent-mutated", onAgentMutated);
    return () => window.removeEventListener("cinetaste:agent-mutated", onAgentMutated);
  }, [getLibrary]);

  // Restore scroll after render
  useEffect(() => {
    if (!loading && movies.length > 0 && !scrollRestored.current) {
      scrollRestored.current = true;
      const y = saved.scrollY ?? 0;
      if (y > 0) requestAnimationFrame(() => window.scrollTo(0, y));
    }
  }, [loading, movies.length]);

  // Persist state on every change
  useEffect(() => {
    const onUnload = () => saveSession({ search, statusFilter, typeFilter, sortBy, scrollY: window.scrollY });
    window.addEventListener("beforeunload", onUnload);
    return () => window.removeEventListener("beforeunload", onUnload);
  }, [search, statusFilter, typeFilter, sortBy]);

  const handleSaveScroll = useCallback(() => {
    saveSession({ search, statusFilter, typeFilter, sortBy, scrollY: window.scrollY });
  }, [search, statusFilter, typeFilter, sortBy]);

  const refresh = useCallback(async () => {
    if (!movies.length) setLoading(true);
    try {
      const data = await getLibrary(true);
      setError(false);
      setMovies(data);
    } catch { setError(true); } finally { setLoading(false); }
  }, [getLibrary, movies.length]);

  const handleStatusUpdate = async (e: React.MouseEvent, id: number, newStatus: string) => {
    e.stopPropagation();
    const payload = { status: newStatus };
    // Optimistic update
    dispatch({ type: "UPDATE_LIBRARY_ITEM", payload: { id, updates: payload } });
    setMovies(prev => prev.map(m => m.id === id ? { ...m, status: newStatus as any } : m));
    try {
      const outcome = await mutation.run("update_movie", id, payload, (key) =>
        fetch(`/api/movies/${id}`, withIdempotencyKey({
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        }, key))
      );
      if (outcome.blocked || !outcome.response) return;
      const res = outcome.response;

      if (isIdempotencyError(res)) {
        const code = await getIdempotencyErrorCode(res);
        if (code === "IN_PROGRESS") {
          toast.info("Request already in progress, please wait...");
        } else if (code === "CONFLICT") {
          toast.error("Invalid request - please try again");
        } else {
          toast.error("Duplicate request detected");
        }
        refresh();
      } else if (res.ok) {
        toast.success("Status updated");
      } else {
        toast.error("Error updating status");
        refresh();
      }
    } catch { toast.error("Error updating status"); refresh(); }
  };

  const handleDelete = async (e: React.MouseEvent, id: number) => {
    e.stopPropagation();
    if (!confirm("Are you sure?")) return;
    // Optimistic remove
    dispatch({ type: "REMOVE_LIBRARY_ITEM", payload: id });
    setMovies(prev => prev.filter(m => m.id !== id));
    try {
      const outcome = await mutation.run("delete_movie", id, { id }, (key) =>
        fetch(`/api/movies/${id}`, withIdempotencyKey({
          method: "DELETE",
        }, key))
      );
      if (outcome.blocked || !outcome.response) return;
      const res = outcome.response;

      if (isIdempotencyError(res)) {
        const code = await getIdempotencyErrorCode(res);
        if (code === "IN_PROGRESS") {
          toast.info("Request already in progress, please wait...");
        } else if (code === "CONFLICT") {
          toast.error("Invalid request - please try again");
        } else {
          toast.error("Duplicate request detected");
        }
        refresh();
      } else if (res.ok) {
        toast.success("Movie deleted");
      } else {
        toast.error("Error deleting movie");
        refresh();
      }
    } catch { toast.error("Error deleting movie"); refresh(); }
  };

  const handleMove = async (e: React.MouseEvent, id: number, direction: "up" | "down") => {
    e.stopPropagation();
    const pendingMovies = [...movies]
      .filter(m => m.status === "pending")
      .sort((a, b) => (a.watch_order_rank || 0) - (b.watch_order_rank || 0));
    const currentIndex = pendingMovies.findIndex(m => m.id === id);
    if (currentIndex === -1) return;
    const swapIndex = direction === "up" ? currentIndex - 1 : currentIndex + 1;
    if (swapIndex < 0 || swapIndex >= pendingMovies.length) return;
    const curr = pendingMovies[currentIndex];
    const swap = pendingMovies[swapIndex];
    const currRank = curr.watch_order_rank || 0;
    const swapRank = swap.watch_order_rank || 0;
    // Optimistic
    setMovies(prev => prev.map(m => {
      if (m.id === curr.id) return { ...m, watch_order_rank: swapRank };
      if (m.id === swap.id) return { ...m, watch_order_rank: currRank };
      return m;
    }));
    try {
      const outcome = await mutation.run(`move_movie_${direction}`, id, { id, direction }, (key) =>
        fetch(`/api/queue/${id}`, withIdempotencyKey({
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ direction }),
        }, key))
      );
      if (outcome.blocked || !outcome.response) return;
      const res = outcome.response;
      if (!res.ok) {
        toast.error("Error updating watch order");
        refresh();
      }
    } catch { toast.error("Error updating watch order"); refresh(); }
  };

  // Targeted 2-row update after a rank swap from the modal — no full reload
  const handleRankChanged = useCallback((
    movedId: number, movedNewRank: number | null,
    swappedId: number, swappedNewRank: number | null
  ) => {
    const patch = (prev: MovieRow[]) => prev.map(m => {
      if (m.id === movedId)   return { ...m, watch_order_rank: movedNewRank };
      if (m.id === swappedId) return { ...m, watch_order_rank: swappedNewRank };
      return m;
    });
    setMovies(patch);
    dispatch({ type: "UPDATE_LIBRARY_ITEM", payload: { id: movedId,   updates: { watch_order_rank: movedNewRank   } } });
    dispatch({ type: "UPDATE_LIBRARY_ITEM", payload: { id: swappedId, updates: { watch_order_rank: swappedNewRank } } });
  }, [dispatch]);

  const filteredMovies = useMemo(() => {
    return movies.filter(m => {
      if (search && !m.movie_name.toLowerCase().includes(search.toLowerCase())) return false;
      if (statusFilter !== "all" && m.status !== statusFilter) return false;
      if (typeFilter !== "all" && m.type !== typeFilter) return false;
      return true;
    }).sort((a, b) => {
      if (sortBy === "added_desc") return b.id - a.id;
      if (sortBy === "rating_desc") return b.rating - a.rating;
      if (sortBy === "name_asc") return a.movie_name.localeCompare(b.movie_name);
      if (sortBy === "watch_order") return (a.watch_order_rank || Infinity) - (b.watch_order_rank || Infinity);
      return 0;
    });
  }, [movies, search, statusFilter, typeFilter, sortBy]);

  const displayedTitles = useMemo(() => {
    return filteredMovies.slice(0, 15).map((m) => m.movie_name);
  }, [filteredMovies]);

  // Keep chatbot screen context aware of library view and displayed titles
  useEffect(() => {
    setScreenDetails({
      searchQuery: search,
      appliedFilters: {
        sort: sortBy,
        subType: typeFilter !== "all" ? typeFilter : undefined,
      },
      displayedTitles,
    });
  }, [search, sortBy, typeFilter, displayedTitles, setScreenDetails]);

  return (
    <AppShell>
      <div className="p-4 md:p-8 ct-wide mx-auto page-enter">
        {loading ? (
          <>
            <div className="flex justify-between items-center mb-8">
              <h1 className="text-3xl font-bold">Library</h1>
            </div>
            <div className="ct-grid">
              {Array.from({ length: 12 }).map((_, i) => <LibraryCardSkeleton key={i} />)}
            </div>
          </>
        ) : error && movies.length === 0 ? (
          <ErrorState title="Library failed to load" message="We couldn't load your movie library. Please try again." onRetry={refresh} />
        ) : (
          <>
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-8">
              <div>
                <h1 className="font-heading text-3xl md:text-4xl font-extrabold text-[#F5F7F6]">
                  Your library
                </h1>
                <p className="text-sm text-[#A1AAA6] mt-1">
                  Track movies, series and anime in one place.
                </p>
              </div>
              <Link className="ct-action self-start" href="/movies" onClick={handleSaveScroll}>
                  <Plus className="w-4 h-4 mr-2" /> Browse Movies
              </Link>
            </div>

            <div className="ct-library-tools flex flex-wrap gap-3 mb-4">
              <div className="grow basis-64 relative">
                <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-emerald-400 pointer-events-none" />
                <input
                  className="w-full bg-[#0D1013] border border-white/[0.08] rounded-xl pl-10 pr-4 py-2.5 text-sm text-[#F5F7F6] focus:outline-none focus:border-emerald-500/50 focus:ring-1 focus:ring-emerald-500/30 placeholder:text-[#A1AAA6]/50"
                  aria-label="Search library" type="search" placeholder="Search library by title..."
                  value={search}
                  onChange={e => setSearch(e.target.value)}
                />
              </div>
              <select
                className="h-10 rounded-xl border border-white/[0.08] bg-[#0D1013] px-3.5 text-sm text-[#F5F7F6] focus:outline-none focus:border-emerald-500/50 cursor-pointer"
                aria-label="Format" value={typeFilter}
                onChange={e => setTypeFilter(e.target.value)}
              >
                <option value="all">All Formats</option>
                <option value="movie">Movies</option>
                <option value="series">Series</option>
              </select>
              <select
                className="h-10 rounded-xl border border-white/[0.08] bg-[#0D1013] px-3.5 text-sm text-[#F5F7F6] focus:outline-none focus:border-emerald-500/50 cursor-pointer"
                aria-label="Sort by" value={sortBy}
                onChange={e => setSortBy(e.target.value)}
              >
                <option value="added_desc">Recently Added</option>
                <option value="rating_desc">Highest Rated</option>
                <option value="name_asc">Alphabetical (A-Z)</option>
                <option value="watch_order">Watch Order</option>
              </select>
            </div>

            <Segments label="Watch status" value={statusFilter} onChange={setStatusFilter}
              items={[["all","All titles"],["pending","Pending (Queue)"],["watching","Watching"],["on_hold","On hold"],["completed","Completed"],["dropped","Dropped"]]}/>

            {filteredMovies.length === 0 ? (
              <EmptyState
                title={movies.length ? "No matching titles" : "Your library is empty"}
                description="Add a movie or series, or adjust your filters to reveal saved titles."
                action={<Link className="ct-action" href="/movies">Browse Movies</Link>}
              />
            ) : (
              <div className="ct-grid py-4 -my-4">
                {filteredMovies.map(movie => (
                  <div key={movie.id} data-entry={movie.id} className="ct-card-lift-wrapper">
                    <button className="ct-overflow" aria-label={`Actions for ${movie.movie_name}`} aria-haspopup="dialog"
                      onClick={e => { e.currentTarget.focus(); setActions(movie); }}><Ellipsis/></button>
                    <LibraryCard
                      movie={movie}
                      onClick={() => { handleSaveScroll(); setSelectedItem({ id: movie.tmdb_id, type: movie.type }); }}
                    />
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </div>

      <Modal anchored sheet maxWidth="max-w-xs" title={actions?.movie_name ?? "Title actions"} isOpen={!!actions} onClose={() => setActions(null)}>
        {actions && <div className="grid gap-3">
          <Link className="ct-action" onClick={handleSaveScroll} href={`/movies/edit/${actions.id}`}>Edit library entry</Link>
          <button className="ct-action ct-outline" onClick={() => {
            setActions(null);
            handleSaveScroll();
            setSelectedItem({id:actions.tmdb_id,type:actions.type});
          }}>View details</button>
        </div>}
      </Modal>
      <MovieDetailsModal
        isOpen={!!selectedItem}
        onClose={() => setSelectedItem(null)}
        tmdbId={selectedItem?.id || 0}
        type={selectedItem?.type || "movie"}
        onRemoved={id => {
          removeWithMotion(() => {
            dispatch({type:"REMOVE_LIBRARY_ITEM",payload:id});
            setMovies(prev => prev.filter(movie => movie.id!==id));
          });
          void refresh();
        }}
        onUpdated={refresh}
        onRankChanged={handleRankChanged}
        onNavigate={(id, type) => setSelectedItem({ id, type: type || "movie" })}
      />
    </AppShell>
  );
}

function LibraryCard({ movie, onClick }: { movie: MovieRow; onClick: () => void }) {
  const statusConfig = {
    completed: { label: "Completed", className: "bg-emerald-500/20 text-emerald-400 border-emerald-500/30" },
    watching: { label: "Watching", className: "bg-blue-500/20 text-blue-400 border-blue-500/30" },
    on_hold: { label: "On Hold", className: "bg-amber-500/20 text-amber-400 border-amber-500/30" },
    pending: { label: "Pending", className: "bg-violet-500/20 text-violet-400 border-violet-500/30" },
    dropped: { label: "Dropped", className: "bg-rose-500/20 text-rose-400 border-rose-500/30" },
  } as const;

  const statusInfo = statusConfig[movie.status as keyof typeof statusConfig] ?? statusConfig.pending;

  let parsedGenres: string[] = [];
  if (movie.genres) {
    try {
      const g = JSON.parse(movie.genres);
      parsedGenres = Array.isArray(g) ? g : String(movie.genres).split(",").map((s) => s.trim());
    } catch {
      parsedGenres = String(movie.genres).split(",").map((s) => s.trim());
    }
  }
  const animeMatch = isAnime({
    title: movie.movie_name,
    genres: parsedGenres,
    original_language: movie.language,
  });
  const mediaBadge = animeMatch
    ? { label: "ANIME", className: "bg-cyan-500/20 text-cyan-300 border border-cyan-500/30" }
    : movie.type === "series"
      ? { label: "SERIES", className: "bg-purple-500/20 text-purple-400 border border-purple-500/30" }
      : { label: "MOVIE", className: "bg-emerald-500/15 text-emerald-400 border border-emerald-500/30" };

  const numericRating = Number(movie.rating);
  const hasRating = Number.isFinite(numericRating) && numericRating > 0;

  return (
    <div
      className="ct-library-card glass-panel rounded-2xl overflow-hidden group relative cursor-pointer"
      data-title={movie.movie_name}
    >
      <button
        type="button"
        aria-label={movie.movie_name}
        aria-haspopup="dialog"
        className="absolute inset-0 z-1 rounded-2xl focus-visible:-outline-offset-4"
        onClick={e => { markPoster(e.currentTarget); onClick(); }}
      />
      <div className="relative aspect-[2/3] overflow-hidden bg-secondary">
        <Poster url={movie.poster_url} title={movie.movie_name}/>
      </div>

      {/* Dark Info Panel */}
      <div className="p-3.5 space-y-2">
        <h3
          className="font-heading font-bold text-sm text-[#F5F7F6] ct-card-title group-hover:text-emerald-300 transition-colors"
          title={movie.movie_name}
        >
          {movie.movie_name}
        </h3>
        <div className="flex gap-2 items-center flex-wrap">
          <span className={`text-[10px] font-bold uppercase px-2 py-0.5 rounded-full ${mediaBadge.className}`}>
            {mediaBadge.label}
          </span>
          {movie.release_year ? (
            <span className="text-[11px] text-[#A1AAA6]">{movie.release_year}</span>
          ) : null}
        </div>
        <div className="flex gap-1 flex-wrap justify-between items-center text-xs pt-1 border-t border-white/[0.06]">
          <span className={`capitalize text-[11px] font-semibold px-2 py-0.5 rounded-full border ${statusInfo.className}`}>
            {statusInfo.label}
          </span>
          {hasRating ? (
            <span className="flex items-center gap-1 text-amber-400 font-semibold text-xs">
              ★ {numericRating.toFixed(1)}
            </span>
          ) : (
            <span className="text-[#A1AAA6]/60 text-[11px]">Unrated</span>
          )}
        </div>
      </div>
    </div>
  );
}
