"use client";

import { useState, useEffect } from "react";
import { useRouter, useParams } from "next/navigation";
import { toast } from "@/components/ui/Notifications";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { AppShell } from "@/components/AppShell";
import { LoadingState } from "@/components/ui/LoadingState";
import { ErrorState } from "@/components/ui/ErrorState";
import { useIdempotentMutation, withIdempotencyKey, isIdempotencyError, getIdempotencyErrorCode } from "@/lib/idempotencyClient";

export default function EditMoviePage() {
  const router = useRouter();
  const params = useParams();
  const id = params.id as string;

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [saving, setSaving] = useState(false);
  const [movie, setMovie] = useState<any>(null);

  // Centralized idempotent mutation lifecycle
  const mutation = useIdempotentMutation();

  // Form State
  const [status, setStatus] = useState<"completed" | "pending" | "dropped" | "watching" | "on_hold">("pending");
  const [rating, setRating] = useState(0);
  const [personalReview, setPersonalReview] = useState("");
  const [watchLink, setWatchLink] = useState("");

  useEffect(() => {
    if (id) {
      fetchMovie();
    }
  }, [id]);

  const fetchMovie = async () => {
    setLoading(true);
    setError(false);
    try {
      // Just fetch all movies and find this one.
      const res = await fetch("/api/movies");
      const data = await res.json();
      if (res.ok) {
        const found = data.data.find((m: any) => m.id === parseInt(id, 10));
        if (found) {
          setMovie(found);
          setStatus(found.status);
          setRating(found.rating || 0);
          setPersonalReview(found.personal_review || "");
          setWatchLink(found.watch_link || "");
        } else {
          setError(true);
        }
      } else {
        setError(true);
      }
    } catch {
      setError(true);
    } finally {
      setLoading(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!movie) return;
    setSaving(true);
    try {
      const payload = {
        status,
        rating: status === "completed" || status === "dropped" ? rating : 0,
        personal_review: status === "completed" || status === "dropped" ? personalReview : "",
        watch_link: status === "pending" ? (watchLink || null) : null,
      };

      const outcome = await mutation.run("update_movie", movie.id, payload, (key) =>
        fetch(`/api/movies/${movie.id}`, withIdempotencyKey({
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
      } else {
        const data = await res.json();
        if (res.ok) {
          toast.success("Movie updated");
          router.back();
        } else {
          toast.error(data.message || "Failed to update movie");
        }
      }
    } catch (err) {
      toast.error("Error updating movie");
    } finally {
      setSaving(false);
    }
  };

  return (
    <AppShell>
      <div className="p-4 md:p-8 max-w-4xl mx-auto">
        <h1 className="text-3xl font-bold mb-6">Edit</h1>

        {loading ? (
          <LoadingState message="Loading..." />
        ) : error || !movie ? (
          <ErrorState title="Not Found" message="Could not load the movie details." onRetry={fetchMovie} />
        ) : (
          <div className="bg-card p-6 rounded-lg border border-border flex flex-col md:flex-row gap-8">
            <div className="w-40 mx-auto md:w-1/3 shrink-0">
              {movie.poster_url ? (
                <img src={movie.poster_url} alt="Poster" className="w-full aspect-[2/3] object-cover rounded-lg shadow-lg" />
              ) : (
                <div className="w-full aspect-[2/3] bg-secondary flex items-center justify-center rounded-lg shadow-lg">No Image</div>
              )}
            </div>

            <div className="flex-1">
              <h2 className="text-2xl font-bold mb-2">{movie.movie_name}</h2>
              <div className="flex gap-2 mb-4 flex-wrap">
                {movie.genres && (
                  <span className="text-muted-foreground italic text-sm">{
                    Array.isArray(movie.genres)
                      ? movie.genres.join(", ")
                      : (movie.genres.startsWith("[") ? JSON.parse(movie.genres).join(", ") : movie.genres)
                  }</span>
                )}
              </div>
              <p className="text-muted-foreground mb-6 text-sm line-clamp-3">{movie.overview}</p>

              <form onSubmit={handleSave} className="space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label htmlFor="edit-status" className="text-sm font-medium mb-1 block">Status</label>
                    <select id="edit-status"
                      className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      value={status}
                      onChange={e => setStatus(e.target.value as any)}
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
                      <label htmlFor="edit-rating" className="text-sm font-medium mb-1 block">Rating (0-10)</label>
                      <Input id="edit-rating" type="number" min="0" max="10" value={rating} onChange={e => setRating(parseFloat(e.target.value) || 0)} />
                    </div>
                  )}
                </div>

                {(status === "completed" || status === "dropped" || status === "watching" || status === "on_hold") && (
                  <div>
                    <label htmlFor="edit-review" className="text-sm font-medium mb-1 block">Personal Review (Optional)</label>
                    <textarea id="edit-review"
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
                    <label htmlFor="edit-url" className="text-sm font-medium mb-1 block">Personal Watch Link (Optional)</label>
                    <Input id="edit-url" type="url" placeholder="https://..." value={watchLink} onChange={e => setWatchLink(e.target.value)} />
                  </div>
                )}

                <div className="flex gap-4 pt-4">
                  <Button type="button" variant="outline" onClick={() => router.back()} className="flex-1">Cancel</Button>
                  <Button type="submit" className="flex-1" aria-busy={saving} disabled={saving}>
                    {saving ? "Saving..." : "Update"}
                  </Button>
                </div>
              </form>
            </div>
          </div>
        )}
      </div>
    </AppShell>
  );
}