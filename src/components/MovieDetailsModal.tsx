"use client";

import { useEffect, useRef, useState } from "react";
import { getWatchLinks, type WatchSite } from "@/lib/watchLinks";
import { Modal } from "./ui/Modal";
import { ErrorState } from "./ui/ErrorState";
import { Button } from "./ui/Button";
import { Input } from "./ui/Input";
import { Skeleton } from "./ui/Skeleton";
import { Poster } from "./ui/Poster";
import { toast } from "@/components/ui/Notifications";
import { Star, Clock, Calendar, Globe, ExternalLink, Plus, Edit, Play, Trash2, ChevronUp, ChevronDown } from "lucide-react";
import type { getMovieDetailsWithLibraryContext } from "@/features/movies/movieService";
import type { MovieRow } from "@/features/movies/movieRepository";
import { useAppStore } from "@/lib/appStore";
import { useScreenContext } from "@/lib/screenContext";
import { useIdempotentMutation, withIdempotencyKey, isIdempotencyError, getIdempotencyErrorCode } from "@/lib/idempotencyClient";

// Shared TMDB detail cache (module-level, persists across navigations)
type MovieDetails = Awaited<ReturnType<typeof getMovieDetailsWithLibraryContext>>;
const detailsCache = new Map<string, MovieDetails>();

interface MovieDetailsModalProps {
  isOpen: boolean;
  onClose: () => void;
  tmdbId: number;
  type?: "movie" | "series";
  onUpdated?: () => void;
  onRemoved?: (id:number) => void;
  onRankChanged?: (movedId: number, movedNewRank: number | null, swappedId: number, swappedNewRank: number | null) => void;
  onNavigate?: (tmdbId: number, type?: "movie" | "series") => void;
}

export function MovieDetailsModal({ isOpen, onClose, tmdbId, type = "movie", onUpdated, onRemoved, onRankChanged, onNavigate }: MovieDetailsModalProps) {
  const { getPirateSites, syncAgentMutations } = useAppStore();
  const { setCurrentMovie } = useScreenContext();
  const [data, setData] = useState<MovieDetails | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [pirateSites, setPirateSites] = useState<WatchSite[]>([]);
  const detailsRevision = useRef(0);
  const visibleTitle = useRef("");

  // Form State
  const [isAdding, setIsAdding] = useState(false);
  const [isEditing, setIsEditing] = useState(false);
  const [confirmation, setConfirmation] = useState({key:"", count:0});
  const [saving, setSaving] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [movingRank, setMovingRank] = useState(false);
  const [status, setStatus] = useState<"completed" | "pending" | "dropped" | "watching" | "on_hold">("pending");
  const [rating, setRating] = useState(0);
  const [personalReview, setPersonalReview] = useState("");
  const [watchLink, setWatchLink] = useState("");
  const [editError, setEditError] = useState("");

  // Centralized idempotent mutation lifecycle
  const mutation = useIdempotentMutation();

  const closeForm = () => {
    setIsAdding(false);
    setIsEditing(false);
    setEditError("");
    setStatus("pending");
    setRating(0);
    setPersonalReview("");
    setWatchLink("");
  };

  useEffect(() => {
    if (!isOpen) {
      // The parent can dismiss the modal while the form is active.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      closeForm();
      detailsRevision.current++;
      setCurrentMovie(null);
    }
  }, [isOpen, setCurrentMovie]);

  // Keep open modal in sync with AI chatbot mutations
  useEffect(() => {
    if (!isOpen) return;
    const onAgentMutated = (e: Event) => {
      const detail = (e as CustomEvent).detail as {
        invalidate?: string[];
        toolExecutions?: Array<{ toolName: string; status: string; entityId?: number; updatedMovie?: MovieRow }>;
      } | undefined;
      const currentLibId = data?.libraryData?.id;
      const execs = detail?.toolExecutions || [];
      for (const exec of [...execs].reverse()) {
        if (exec.status !== "executed" && exec.status !== "replayed") continue;
        if (exec.toolName === "remove_from_library" && currentLibId && exec.entityId === currentLibId) {
          detailsRevision.current++;
          setLoading(false);
          detailsCache.delete(`${type}_${tmdbId}`);
          setData((prev) => (prev ? { ...prev, inLibrary: false, libraryData: null } : prev));
          return;
        }
        const updatedMovie = exec.updatedMovie;
        if (updatedMovie && (updatedMovie.id === currentLibId || (Number(updatedMovie.tmdb_id) === tmdbId && updatedMovie.type === type))) {
          detailsRevision.current++;
          setLoading(false);
          const cacheKey = `${type}_${tmdbId}`;
          setData((prev) => {
            if (!prev) return prev;
            const updated = { ...prev, inLibrary: true, libraryData: updatedMovie };
            detailsCache.set(cacheKey, updated);
            return updated;
          });
          return;
        }
      }
    };
    window.addEventListener("cinetaste:agent-mutated", onAgentMutated);
    return () => window.removeEventListener("cinetaste:agent-mutated", onAgentMutated);
  }, [isOpen, data?.libraryData?.id, type, tmdbId]);

  // Keep screen context in sync with the currently viewed movie/show details
  useEffect(() => {
    if (isOpen && data) {
      setCurrentMovie({
        title: data.title || "",
        year: data.release_year,
        genres: data.genres ? data.genres.split(", ").map((g: string) => g.trim()) : [],
        overview: data.overview,
        rating: data.libraryData?.rating || undefined,
        personalReview: data.libraryData?.personal_review || undefined,
        status: data.libraryData?.status || undefined,
      });
    }
  }, [isOpen, data, setCurrentMovie]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!data) return;
    setSaving(true);
    try {
      const payload = {
        movie_name: data.title || "",
        type: data.type,
        status,
        rating: status === "completed" || status === "dropped" || status === "watching" || status === "on_hold" ? rating : 0,
        personal_review: status === "completed" || status === "dropped" || status === "watching" || status === "on_hold" ? personalReview : "",
        watch_link: watchLink || null,
        tmdb_id: data.tmdb_id,
        genres: JSON.stringify(data.genres ? data.genres.split(", ").map((g: string) => g.trim()) : []),
        release_year: data.release_year,
        runtime: data.runtime,
        language: data.original_language,
        poster_url: data.poster_url || "",
        overview: data.overview,
      };

      const outcome = await mutation.run("add_movie", tmdbId, payload, (key) =>
        fetch("/api/movies", withIdempotencyKey({
          method: "POST",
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
      } else {
        const result = await res.json();
        if (res.ok) {
          setConfirmation(prev => ({key:`${type}_${tmdbId}`, count:prev.count+1}));
      toast.success("Added to library", {icon:null});
          closeForm();
          detailsCache.delete(`${type}_${tmdbId}`);
          fetchDetails(`${type}_${tmdbId}`);
          if (onUpdated) onUpdated();
        } else {
          toast.error(result.message || "Failed to add movie");
        }
      }
    } catch {
      toast.error("Error adding movie");
    } finally {
      setSaving(false);
    }
  };

  const startEditing = () => {
    if (!data?.libraryData) return;
    const lib = data.libraryData;
    setStatus(lib.status || "pending");
    setRating(lib.rating || 0);
    setPersonalReview(lib.personal_review || "");
    setWatchLink(lib.watch_link || "");
    setEditError("");
    setIsEditing(true);
  };

  const handleEditSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!data?.libraryData || saving) return;
    setSaving(true);
    setEditError("");
    const movieId = data.libraryData.id;
    const cacheKey = `${type}_${tmdbId}`;
    const payload = {
      status,
      rating: status === "pending" ? 0 : rating,
      personal_review: status === "pending" ? "" : personalReview,
      watch_link: watchLink || null,
    };

    const applySaved = (updatedMovie: MovieRow) => {
      if (visibleTitle.current === cacheKey) detailsRevision.current++;
      const updated = { ...data, libraryData: updatedMovie };
      detailsCache.set(cacheKey, updated);
      if (visibleTitle.current === cacheKey) {
        setData(updated);
        setLoading(false);
        closeForm();
      }
      syncAgentMutations(["library", "queue", "dashboard", "discover"], [
        { toolName: "update_library_entry", status: "executed", entityId: movieId, updatedMovie },
      ]);
      onUpdated?.();
      setConfirmation(prev => ({key:`${type}_${tmdbId}`, count:prev.count+1}));
      toast.success("Movie updated", {icon:null});
    };

    const reconcile = async () => {
      try {
        const response = await fetch(`/api/movies/tmdb/${tmdbId}?type=${type}`, { cache: "no-store" });
        const stored = response.ok ? (await response.json()).data?.libraryData as MovieRow | undefined : undefined;
        if (stored?.id === movieId && stored.status === payload.status && Number(stored.rating) === payload.rating &&
            (stored.personal_review || "") === payload.personal_review && (stored.watch_link || null) === payload.watch_link) {
          mutation.settle("update_movie", movieId, payload);
          applySaved(stored);
          return true;
        }
      } catch {
        // Keep the draft and idempotency identity until a subsequent retry can verify the result.
      }
      return false;
    };

    try {
      const outcome = await mutation.run("update_movie", movieId, payload, (key) =>
        fetch(`/api/movies/${movieId}`, withIdempotencyKey({
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        }, key))
      );
      if (outcome.blocked) {
        setEditError("A previous update is unresolved. Retry the original values or reload the details to check what was saved.");
        return;
      }
      const result = await outcome.response.json();
      if (outcome.response.ok && result.data?.id === movieId) {
        applySaved(result.data);
        return;
      }
      if (outcome.response.status >= 500 || result.error_code === "IDEMPOTENCY_IN_PROGRESS") {
        if (await reconcile()) return;
        setEditError("The update could not be verified. Retry with the same values to check its outcome safely.");
        return;
      }
      setEditError(result.message || "Failed to update this title.");
    } catch {
      if (!await reconcile()) {
        setEditError("The update could not be verified. Retry with the same values to check its outcome safely.");
      }
    } finally {
      setSaving(false);
    }
  };

  const handleMoveRank = async (direction: "up" | "down") => {
    if (!data?.libraryData || movingRank) return;
    setMovingRank(true);
    try {
      const movieId = data.libraryData.id;
      const outcome = await mutation.run(`move_movie_${direction}`, movieId, { movieId, direction }, (key) =>
        fetch(`/api/queue/${movieId}`, withIdempotencyKey({
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ direction }),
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
      } else if (res.ok) {
        const json = await res.json();
        const { moved, swapped } = json.data as { moved: MovieRow; swapped: MovieRow };

        // Patch modal state directly — no full refetch needed
        setData(prev => prev?.libraryData?.id === moved.id ? { ...prev, libraryData: moved } : prev);

        // Keep the detail cache in sync too
        const cacheKey = `${type}_${tmdbId}`;
        const cached = detailsCache.get(cacheKey);
        if (cached?.libraryData?.id === moved.id) detailsCache.set(cacheKey, { ...cached, libraryData: moved });

        toast.success(direction === "up" ? "Moved up in queue" : "Moved down in queue");

        // Notify parent to do a targeted 2-row update (no full reload)
        if (onRankChanged) {
          onRankChanged(moved.id, moved.watch_order_rank, swapped.id, swapped.watch_order_rank);
        }
      } else {
        const result = await res.json();
        toast.error(result.message || "Failed to move movie");
      }
    } catch {
      toast.error("Error moving movie in queue");
    } finally {
      setMovingRank(false);
    }
  };

  const handleRemove = async () => {
    if (!data?.libraryData || removing) return;
    if (!confirm("Remove this title from your library?")) return;

    setRemoving(true);
    try {
      const movieId = data.libraryData.id;
      const outcome = await mutation.run("delete_movie", movieId, { movieId }, (key) =>
        fetch(`/api/movies/${movieId}`, withIdempotencyKey({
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
      } else if (res.ok) {
        toast.success("Removed from library");
        detailsCache.delete(`${type}_${tmdbId}`);
        onClose();
        if (onRemoved) onRemoved(movieId);
        else onUpdated?.();
      } else {
        toast.error("Failed to remove movie");
      }
    } catch {
      toast.error("Error removing movie");
    } finally {
      setRemoving(false);
    }
  };

  // Use shared store for pirate sites — no redundant fetch on every open
  useEffect(() => {
    getPirateSites().then(sites => setPirateSites(sites)).catch(() => {});
  }, [getPirateSites]);

  const fetchDetails = async (cacheKey: string) => {
    setLoading(true);
    setError(false);
    return revalidateDetails(cacheKey, false);
  };

  const revalidateDetails = async (cacheKey: string, skipLoadingSpinner: boolean) => {
    if (!skipLoadingSpinner) {
      setLoading(true);
      setError(false);
    }
    const revision = ++detailsRevision.current;
    try {
      const res = await fetch(`/api/movies/tmdb/${tmdbId}?type=${type}`);
      if (!res.ok) throw new Error("Failed");
      const json = await res.json();
      if (revision !== detailsRevision.current) return;
      detailsCache.set(cacheKey, json.data);
      setData(json.data);
      setError(false);
    } catch {
      // Only show error if we have no cached data at all
      if (revision === detailsRevision.current && !skipLoadingSpinner) setError(true);
    } finally {
      if (revision === detailsRevision.current) setLoading(false);
    }
  };


  useEffect(() => {
    if (isOpen && tmdbId) {
      // Changing the selected title invalidates the previous title’s draft.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      closeForm();
      const cacheKey = `${type}_${tmdbId}`;
      visibleTitle.current = cacheKey;
      const hasCached = detailsCache.has(cacheKey);
      // Show cached data instantly so the user sees content immediately
      if (hasCached) {
        setData(detailsCache.get(cacheKey) ?? null);
        setLoading(false);
        setError(false);
      }
      // Always revalidate from API so inLibrary / libraryData are never stale.
      // If cache was available, skip the loading spinner (stale-while-revalidate).
      revalidateDetails(cacheKey, hasCached);
    } else {
      visibleTitle.current = "";
      setData(null);
      setConfirmation({key:"",count:0});
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, tmdbId, type]);


  if (!isOpen && !data) return null;
  const watchLinks = getWatchLinks(pirateSites, data?.title || "", data?.libraryData?.watch_link);

  return (
    <Modal details isOpen={isOpen} onClose={onClose} title={data?.title || "Movie Details"} maxWidth="max-w-5xl">
      {loading ? (
        /* ── Modal skeleton ── */
        <div className="flex flex-col gap-8 pb-8">
          {/* Hero skeleton */}
          <div className="rounded-xl overflow-hidden bg-secondary/30 p-6 md:p-8">
            <div className="flex flex-col md:flex-row gap-8 items-center md:items-start">
              <div data-detail-art className="ct-detail-poster ct-shimmer"/>
              <div className="flex-1 w-full space-y-4">
                <Skeleton className="h-9 w-3/4" />
                <Skeleton className="h-4 w-1/2" />
                <div className="flex gap-2 flex-wrap">
                  {Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-7 w-24 rounded-full" />)}
                </div>
                <Skeleton className="h-4 w-2/5" />
                <div className="flex gap-3 pt-2">
                  <Skeleton className="h-9 w-32 rounded-md" />
                  <Skeleton className="h-9 w-28 rounded-md" />
                </div>
              </div>
            </div>
          </div>
          {/* Body skeleton */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-8 px-4 md:px-0">
            <div className="lg:col-span-2 space-y-6">
              <div className="space-y-2">
                <Skeleton className="h-5 w-24" />
                <Skeleton className="h-3 w-full" />
                <Skeleton className="h-3 w-full" />
                <Skeleton className="h-3 w-4/5" />
              </div>
              <div className="space-y-2">
                <Skeleton className="h-5 w-24" />
                <div className="flex gap-3">
                  {Array.from({ length: 5 }).map((_, i) => (
                    <div key={i} className="w-32 shrink-0 space-y-1.5">
                      <Skeleton className="w-full aspect-[2/3] rounded-lg" />
                      <Skeleton className="h-3 w-3/4" />
                    </div>
                  ))}
                </div>
              </div>
            </div>
            <div className="space-y-4">
              <Skeleton className="h-28 w-full rounded-xl" />
              <Skeleton className="h-24 w-full rounded-xl" />
            </div>
          </div>
        </div>
      ) : error || !data ? (
        <ErrorState title="Failed to load" message="Could not fetch movie details." onRetry={() => fetchDetails(`${type}_${tmdbId}`)} />
      ) : (
        <div className="flex flex-col gap-8 pb-8">

          {/* Hero Section */}
          <div className="relative rounded-t-xl md:rounded-xl overflow-hidden bg-black/90">
            {data.backdrop_url && (
              <div
                className="ct-reveal absolute inset-0 opacity-30 bg-cover bg-center"
                style={{ backgroundImage: `url(${data.backdrop_url})` }}
              />
            )}
            <div className="relative z-10 p-6 md:p-8 flex flex-col md:flex-row gap-8 items-center md:items-start">
              <div data-detail-art className="ct-detail-poster">
                <Poster key={data.poster_url} url={data.poster_url} title={data.title ?? "Poster"} eager/>
              </div>

              <div className="min-w-0 flex-1 w-full text-center md:text-left text-white drop-shadow-md">
                <h2 className="text-2xl md:text-4xl font-bold mb-2">{data.title}</h2>
                {data.original_title && data.original_title !== data.title && (
                  <p className="text-white/70 italic mb-4">{data.original_title}</p>
                )}

                {data.tagline && <p className="text-lg italic text-white/90 mb-6">&ldquo;{data.tagline}&rdquo;</p>}

                <div className="flex flex-wrap items-center justify-center md:justify-start gap-4 text-sm font-medium mb-6">
                  <a
                    href={`https://www.themoviedb.org/${data.type === "series" ? "tv" : "movie"}/${data.tmdb_id}`}
                    target="_blank"
                    rel="noreferrer"
                    className="flex items-center gap-1 bg-white/20 px-3 py-1 rounded-full hover:bg-white/30 transition text-white"
                    title="View on TMDB"
                  >
                    <Star className="w-4 h-4 text-yellow-400 fill-yellow-400" /> {data.vote_average} ({data.vote_count})
                  </a>
                  <div className="flex items-center gap-1 bg-white/20 px-3 py-1 rounded-full"><Calendar className="w-4 h-4" /> {data.release_year}</div>
                  <div className="flex items-center gap-1 bg-white/20 px-3 py-1 rounded-full"><Clock className="w-4 h-4" /> {data.runtime} min</div>
                  <div className="flex items-center gap-1 bg-white/20 px-3 py-1 rounded-full"><Globe className="w-4 h-4" /> {data.film_industry}</div>
                </div>

                <p className="text-white/80 mb-6">{data.genres}</p>

                {isAdding || isEditing ? (
                  <form
                    key={isEditing ? "edit" : "add"}
                    onSubmit={isEditing ? handleEditSave : handleSave}
                    className="space-y-4 md:space-y-5 w-full max-w-md mx-auto md:mx-0"
                  >
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div>
                        <label htmlFor="details-watch-status" className="text-sm font-medium mb-1 block">Status</label>
                        <select
                          id="details-watch-status"
                          className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                          value={status}
                          onChange={e => setStatus(e.target.value as typeof status)}
                        >
                          <option value="pending">Pending</option>
                          <option value="watching">Watching</option>
                          <option value="on_hold">On Hold</option>
                          <option value="completed">Completed</option>
                          <option value="dropped">Dropped</option>
                        </select>
                      </div>
                      {(status === "completed" || status === "dropped" || status === "watching" || status === "on_hold") && (
                        <div>
                          <label htmlFor="details-personal-rating" className="text-sm font-medium mb-1 block">Rating (0-10)</label>
                          <Input
                            id="details-personal-rating"
                            type="number"
                            min="0"
                            max="10"
                            step="0.5"
                            value={rating}
                            onChange={e => setRating(parseFloat(e.target.value) || 0)}
                          />
                        </div>
                      )}
                    </div>

                    {(status === "completed" || status === "dropped" || status === "watching" || status === "on_hold") && (
                      <div>
                        <label htmlFor="details-personal-review" className="text-sm font-medium mb-1 block">Personal Review (Optional)</label>
                        <textarea
                          id="details-personal-review"
                          rows={4}
                          placeholder="Your thoughts on this title..."
                          value={personalReview}
                          onChange={e => setPersonalReview(e.target.value)}
                          className="flex w-full rounded-md border border-input bg-background px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring resize-none"
                        />
                      </div>
                    )}

                    {(status === "pending" || status === "watching" || status === "on_hold") && (
                      <div>
                        <label htmlFor="watch-link" className="text-sm font-medium mb-1 block">Personal Watch Link (Optional)</label>
                        <Input id="watch-link" type="url" placeholder="https://..." value={watchLink} onChange={e => setWatchLink(e.target.value)} />
                      </div>
                    )}

                    {editError && <p role="alert" className="text-sm text-red-400">{editError}</p>}
                    <div className="flex flex-wrap gap-4 pt-4">
                      <Button type="button" variant="outline" onClick={closeForm} disabled={saving} className="flex-1">
                        Cancel
                      </Button>
                      <Button type="submit" className="flex-1" aria-busy={saving} disabled={saving}>
                        {saving ? "Saving..." : isEditing ? "Update" : "Add to Library"}
                      </Button>
                    </div>
                  </form>
                ) : data.libraryData ? (
                  <div className="space-y-4">
                    <div className="flex flex-wrap items-center justify-center md:justify-start gap-4">
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-medium">Status:</span>
                        <span key={confirmation.count} data-confirmed={confirmation.key === `${type}_${tmdbId}`} className="px-3 py-1 rounded-full bg-primary/20 text-primary text-sm font-medium capitalize">
                          {data.libraryData.status}
                        </span>
                      </div>
                      {(data.libraryData.status === "completed" || data.libraryData.status === "dropped" || data.libraryData.status === "watching" || data.libraryData.status === "on_hold") && Number(data.libraryData.rating) > 0 && (
                        <div className="flex items-center gap-2">
                          <Star className="w-4 h-4 text-yellow-400 fill-yellow-400" />
                          <span className="text-sm font-medium">{Number(data.libraryData.rating).toFixed(1)}/10</span>
                        </div>
                      )}
                      {data.libraryData.status === "pending" && data.libraryData.watch_order_rank && (
                        <div className="flex items-center gap-2">
                          <span className="text-sm font-medium">Queue:</span>
                          <span className="px-3 py-1 rounded-full bg-primary/20 text-primary text-sm font-medium">
                            #{data.libraryData.watch_order_rank}
                          </span>
                          <Button variant="ghost" size="icon" onClick={() => handleMoveRank("up")} disabled={movingRank} title="Move up">
                            <ChevronUp className="w-4 h-4" />
                          </Button>
                          <Button variant="ghost" size="icon" onClick={() => handleMoveRank("down")} disabled={movingRank} title="Move down">
                            <ChevronDown className="w-4 h-4" />
                          </Button>
                        </div>
                      )}
                      <Button variant="outline" disabled={removing || movingRank} onClick={startEditing} className="ml-2">
                        <Edit className="w-4 h-4 mr-2" /> Edit
                      </Button>
                      <Button variant="destructive" onClick={handleRemove} aria-busy={removing} disabled={removing || movingRank} className="ml-2">
                        <Trash2 className="w-4 h-4 mr-2" /> Remove
                      </Button>
                    </div>
                    {typeof data.libraryData.personal_review === "string" && data.libraryData.personal_review.trim() !== "" && (
                      <div className="pt-3 border-t border-white/10 text-left max-w-2xl mx-auto md:mx-0">
                        <span className="text-white/60 text-xs uppercase tracking-wider font-semibold block mb-1">
                          Your Review
                        </span>
                        <p className="text-sm text-white/90 leading-relaxed whitespace-pre-line break-words max-h-48 overflow-y-auto pr-1 italic">
                          &ldquo;{data.libraryData.personal_review}&rdquo;
                        </p>
                      </div>
                    )}
                  </div>
                ) : (
                  <Button onClick={() => setIsAdding(true)} className="w-full md:w-auto" size="lg">
                    <Plus className="w-5 h-5 mr-2" /> Add to Library
                  </Button>
                )}
                {!isEditing && !isAdding && (
                  <div className="mt-5 pt-4 border-t border-white/10">
                    <h3 className="text-base font-semibold mb-3 flex items-center justify-center md:justify-start gap-2">
                      <Play className="w-5 h-5" /> Where to Watch
                    </h3>
                    {watchLinks.length > 0 ? (
                      <div className="flex flex-wrap justify-center md:justify-start gap-3">
                        {watchLinks.map((site) => (
                          <a
                            key={site.id}
                            href={site.href}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="flex items-center gap-2 px-4 py-2 bg-[#081b15]/90 border border-primary/30 rounded-lg text-emerald-300 hover:bg-emerald-900 focus-visible:ring-2 focus-visible:ring-primary focus-visible:outline-none transition"
                          >
                            <ExternalLink className="w-4 h-4" />
                            <span className="font-medium">{site.name}</span>
                          </a>
                        ))}
                      </div>
                    ) : (
                      <p className="text-white/70">No streaming sources configured.</p>
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Body Content */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-8 px-4 md:px-0">

            {/* Left Column: Details & Similar */}
            <div className="lg:col-span-2 space-y-8">

              {/* Overview */}
              <div className="bg-card border border-border rounded-xl p-6 md:p-8">
                <h3 className="text-xl font-semibold mb-4">Overview</h3>
                <p className="text-muted-foreground leading-relaxed whitespace-pre-line">{data.overview || "No overview available."}</p>

                {data.director && (
                  <p className="mt-4 text-sm"><strong>Director:</strong> {data.director}</p>
                )}
                {data.writers && data.writers.length > 0 && (
                  <p className="mt-2 text-sm"><strong>Writers:</strong> {data.writers.join(", ")}</p>
                )}
                {data.cast && data.cast.length > 0 && (
                  <div className="mt-4">
                    <p className="text-sm font-medium mb-2">Top Cast</p>
                    <div className="flex flex-wrap gap-2">
                      {data.cast.slice(0, 10).map((actor, i) => (
                        <div key={i} className="flex flex-col items-center w-20 shrink-0">
                          {actor.profile_url ? (
                            <img loading="lazy" decoding="async" src={actor.profile_url} alt={actor.name} className="w-20 h-28 object-cover rounded-lg" />
                          ) : (
                            <div className="w-20 h-28 bg-secondary rounded-lg flex items-center justify-center text-xs text-muted-foreground">No Image</div>
                          )}
                          <span className="mt-1 text-xs text-center line-clamp-2">{actor.name}</span>
                          {actor.character && <span className="text-xs text-muted-foreground text-center">{actor.character}</span>}
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {data.production_companies && data.production_companies.length > 0 && (
                  <p className="mt-4 text-sm"><strong>Production Companies:</strong> {data.production_companies.join(", ")}</p>
                )}
                {data.production_countries && data.production_countries.length > 0 && (
                  <p className="mt-2 text-sm"><strong>Production Countries:</strong> {data.production_countries.join(", ")}</p>
                )}
              </div>

              {/* Trailer */}
              {data.trailer_key && (
                <div className="bg-card border border-border rounded-xl p-6 md:p-8">
                  <h3 className="text-xl font-semibold mb-4">Trailer</h3>
                  <div className="relative aspect-video rounded-lg overflow-hidden bg-black">
                    <iframe
                      src={`https://www.youtube.com/embed/${data.trailer_key}`}
                      title="Trailer"
                      className="absolute inset-0 w-full h-full"
                      frameBorder="0"
                      allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                      allowFullScreen
                    />
                  </div>
                </div>
              )}

              {/* Similar Movies */}
              {data.similar_movies && data.similar_movies.length > 0 && (
                <div className="bg-card border border-border rounded-xl p-6 md:p-8">
                  <h3 className="text-xl font-semibold mb-4">Similar Titles</h3>
                  <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-4">
                    {data.similar_movies.map((movie) => (
                      <div key={movie.tmdb_id} className="group relative">
                        <div className="relative aspect-[2/3] rounded-lg overflow-hidden bg-secondary">
                          {movie.poster_url ? (
                            <img loading="lazy" decoding="async" src={movie.poster_url} alt={movie.title} className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-105" />
                          ) : (
                            <div className="w-full h-full flex items-center justify-center text-muted-foreground">No Poster</div>
                          )}
                        </div>
                        <button className="mt-2 text-left text-sm font-medium after:absolute after:inset-0" onClick={e => {
                          e.currentTarget.closest(".ct-dialog-body")?.scrollTo(0,0);
                          onNavigate?.(movie.tmdb_id, type);
                        }}>{movie.title}</button>
                        <p className="text-xs text-muted-foreground">{movie.release_year}</p>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* Right Column: Poster & Actions */}
            <div className="space-y-6">
              {/* Quick Info */}
              <div className="bg-card border border-border rounded-xl p-6">
                <h3 className="text-lg font-semibold mb-4">Details</h3>
                <dl className="space-y-3 text-sm">
                  <div className="flex justify-between"><dt className="text-muted-foreground">Type</dt><dd className="font-medium capitalize">{data.type}</dd></div>
                  <div className="flex justify-between"><dt className="text-muted-foreground">Release Year</dt><dd className="font-medium">{data.release_year}</dd></div>
                  <div className="flex justify-between"><dt className="text-muted-foreground">Runtime</dt><dd className="font-medium">{data.runtime} min</dd></div>
                  <div className="flex justify-between"><dt className="text-muted-foreground">Language</dt><dd className="font-medium capitalize">{data.original_language}</dd></div>
                  <div className="flex justify-between"><dt className="text-muted-foreground">Film Industry</dt><dd className="font-medium">{data.film_industry}</dd></div>
                  <div className="flex justify-between"><dt className="text-muted-foreground">TMDB Score</dt><dd className="font-medium">{data.vote_average} ({data.vote_count})</dd></div>
                </dl>
              </div>

            </div>
          </div>
        </div>
      )}
    </Modal>
  );
}