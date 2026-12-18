"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { ArrowDown, ArrowUp, GripVertical, Link as LinkIcon, Pencil, Trash } from "lucide-react";
import { HoldToConfirm } from "@/components/ui/HoldToConfirm";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { useAppStore } from "@/lib/appStore";
import { useIdempotentMutation, withIdempotencyKey } from "@/lib/idempotencyClient";
import type { WatchSite } from "@/lib/watchLinks";

type SiteFields = Omit<WatchSite, "id">;
const sitesUrl = "/api/admin/pirate-sites";
const inputClass = "bg-[#08090C] border-white/[0.1]";
const labelClass = "block text-xs font-medium text-[#A1AAA6] mb-1.5";

async function readResponse<T>(response: Response): Promise<T> {
  const payload = await response.json().catch(() => null);
  if (!response.ok || !payload) throw new Error(payload?.message || "The server could not complete the request.");
  return payload.data as T;
}

function jsonRequest(method: string, data: unknown): RequestInit {
  return { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) };
}

function errorMessage(error: unknown, fallback: string) {
  return error instanceof Error && !(error instanceof TypeError) ? error.message : fallback;
}

function SiteFieldsForm({ draft, onChange, prefix }: {
  draft: SiteFields;
  onChange: (draft: SiteFields) => void;
  prefix: string;
}) {
  return (
    <>
      <div>
        <label htmlFor={prefix + "-name"} className={labelClass}>Source Name</label>
        <Input id={prefix + "-name"} value={draft.name} onChange={(e) => onChange({ ...draft, name: e.target.value })}
          placeholder="Source name" required maxLength={200} className={inputClass} />
      </div>
      <div>
        <label htmlFor={prefix + "-url"} className={labelClass}>Search URL Template</label>
        <Input id={prefix + "-url"} value={draft.search_url} onChange={(e) => onChange({ ...draft, search_url: e.target.value })}
          placeholder="https://example.com/search?q={q}" required maxLength={4096} className={inputClass}
          aria-describedby={prefix + "-help"} inputMode="url" autoCapitalize="none" spellCheck={false} />
        <p id={prefix + "-help"} className="text-xs text-[#A1AAA6] mt-1">
          Use <code className="text-emerald-400">{"{q}"}</code> or <code className="text-emerald-400">{"{query}"}</code> for the movie title.
        </p>
      </div>
    </>
  );
}

function EditSiteDialog({ site, onClose, onSave }: {
  site: WatchSite;
  onClose: () => void;
  onSave: (id: number, data: Partial<SiteFields>) => Promise<void>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [draft, setDraft] = useState<SiteFields>({ name: site.name ?? "", search_url: site.search_url ?? "", enabled: site.enabled });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const patch: Partial<SiteFields> = {};
  if (draft.name !== (site.name ?? "")) patch.name = draft.name;
  if (draft.search_url !== (site.search_url ?? "")) patch.search_url = draft.search_url;
  if (draft.enabled !== site.enabled) patch.enabled = draft.enabled;
  const dirty = Object.keys(patch).length > 0;

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const close = () => {
    if (!saving && (!dirty || window.confirm("Discard unsaved source changes?"))) onClose();
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (saving || !dirty) return;
    setSaving(true);
    setError("");
    try {
      await onSave(site.id, patch);
      onClose();
    } catch (error) {
      setError(errorMessage(error, "Could not save the source. Check your connection and try again."));
    } finally {
      setSaving(false);
    }
  };

  return (
    <dialog ref={dialog} aria-labelledby="edit-source-title"
      onCancel={(event) => { event.preventDefault(); close(); }}
      className="fixed inset-0 m-auto w-[calc(100%-2rem)] max-w-md rounded-2xl border border-white/15 bg-[#121418] p-6 text-white shadow-2xl backdrop:bg-black/65">
      <h3 id="edit-source-title" className="font-heading text-lg font-semibold">Edit Source</h3>
      <form onSubmit={save} className="mt-4">
        <fieldset disabled={saving} className="space-y-4">
          <SiteFieldsForm draft={draft} onChange={setDraft} prefix="edit-source" />
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" role="switch" checked={draft.enabled} className="ct-switch"
              onChange={(event) => setDraft({ ...draft, enabled: event.target.checked })} />
            Enabled
          </label>
        </fieldset>
        {error && <p role="alert" className="mt-3 text-sm text-rose-300">{error}</p>}
        <div className="mt-6 flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={close} disabled={saving}>Cancel</Button>
          <Button type="submit" disabled={saving || !dirty}>{saving ? "Saving…" : "Save Changes"}</Button>
        </div>
      </form>
    </dialog>
  );
}

const emptySite = { name: "", search_url: "", enabled: true };

export function PirateSitesPanel() {
  const { dispatch } = useAppStore();
  const mutation = useIdempotentMutation();
  const [sites, setSites] = useState<WatchSite[] | null>(null);
  const [draft, setDraft] = useState<SiteFields>(emptySite);
  const [editing, setEditing] = useState<WatchSite | null>(null);
  const [busy, setBusy] = useState("");
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [needsReload, setNeedsReload] = useState(false);
  const [dragging, setDragging] = useState<number | null>(null);
  const [dropTarget, setDropTarget] = useState<number | null>(null);

  const applySites = useCallback((rows: WatchSite[]) => {
    setSites(rows);
    dispatch({ type: "SET_PIRATE_SITES", payload: rows.filter((site) => site.enabled) });
  }, [dispatch]);

  const readSites = useCallback(async (signal?: AbortSignal) =>
    readResponse<WatchSite[]>(await fetch(sitesUrl, { cache: "no-store", signal })), []);

  useEffect(() => {
    const controller = new AbortController();
    void readSites(controller.signal).then(applySites).catch((error) => {
      if (!controller.signal.aborted) setError(errorMessage(error, "Could not load the saved sources."));
    });
    return () => controller.abort();
  }, [applySites, readSites]);

  const reload = async () => {
    setBusy("Loading saved sources…");
    setStatus("");
    setError("");
    try {
      applySites(await readSites());
      setNeedsReload(false);
    } catch (error) {
      setError(errorMessage(error, "Could not reload the saved sources."));
    } finally {
      setBusy("");
    }
  };

  const saveSite = async (id: number, patch: Partial<SiteFields>) => {
    if (!sites) throw new Error("Reload the sources before saving.");
    const updated = await readResponse<WatchSite>(await fetch(`${sitesUrl}/${id}`, jsonRequest("PATCH", patch)));
    applySites(sites.map((site) => site.id === id ? updated : site));
    setStatus("Source updated.");
  };

  const mutateSite = async (
    action: string, entity: string | number, payload: unknown, url: string, options: RequestInit,
    pending: string, success: string, apply: (data: WatchSite) => void
  ) => {
    if (busy || needsReload) return;
    setBusy(pending);
    setStatus("");
    setError("");
    try {
      const result = await mutation.run(action, entity, payload, (key) => fetch(url, withIdempotencyKey(options, key)));
      if (result.blocked) throw new Error("A previous request is unresolved. Retry the original action or reload.");
      apply(await readResponse<WatchSite>(result.response));
      setStatus(success);
    } catch (error) {
      setError(errorMessage(error, "Could not update the sources. Please try again."));
    } finally {
      setBusy("");
    }
  };

  const add = (event: FormEvent) => {
    event.preventDefault();
    if (!sites) return;
    void mutateSite("add_site", draft.name, draft, sitesUrl, jsonRequest("POST", draft), "Adding source…", "Source added.", (added) => {
      applySites([...sites, added]);
      setDraft(emptySite);
    });
  };

  const toggle = (site: WatchSite) => {
    if (!sites) return;
    const payload = { enabled: !site.enabled };
    void mutateSite("toggle_site_enabled", site.id, payload, `${sitesUrl}/${site.id}`, jsonRequest("PATCH", payload),
      "Updating source…", payload.enabled ? "Source enabled." : "Source disabled.",
      (updated) => applySites(sites.map((row) => row.id === site.id ? updated : row)));
  };

  const remove = (site: WatchSite) => {
    if (!sites) return;
    void mutateSite("delete_site", site.id, { id: site.id }, `${sitesUrl}/${site.id}`, { method: "DELETE" },
      "Deleting source…", "Source deleted.", () => applySites(sites.filter((row) => row.id !== site.id)));
  };

  const move = async (sourceId: number, targetId: number) => {
    if (!sites || busy || needsReload || sourceId === targetId) return;
    const enabledIds = sites.filter((site) => site.enabled).map(({ id }) => id);
    const from = enabledIds.indexOf(sourceId);
    const to = enabledIds.indexOf(targetId);
    if (from < 0 || to < 0) return;
    enabledIds.splice(from, 1);
    enabledIds.splice(to, 0, sourceId);
    let index = 0;
    const payload = { currentIds: sites.map(({ id }) => id), orderedIds: sites.map((site) => site.enabled ? enabledIds[index++] : site.id) };

    setBusy("Saving source order…");
    setStatus("");
    setError("");
    try {
      applySites(await readResponse<WatchSite[]>(await fetch(sitesUrl + "/order", jsonRequest("PATCH", payload))));
      setStatus("Source order saved.");
    } catch (error) {
      const message = errorMessage(error, "Could not confirm the saved order.");
      try {
        applySites(await readSites());
        setError(message + " The saved order has been reloaded.");
      } catch {
        setNeedsReload(true);
        setError(message + " Reload the saved order before making more changes.");
      }
    } finally {
      setBusy("");
    }
  };

  const resetDrag = () => { setDragging(null); setDropTarget(null); };
  const inactive = Boolean(busy || needsReload);
  const enabled = sites?.filter((site) => site.enabled) ?? [];

  return (
    <section className="space-y-4" aria-labelledby="pirate-sites-title">
      <h2 id="pirate-sites-title" className="text-xl font-heading font-semibold text-white flex items-center gap-2">
        <LinkIcon className="w-5 h-5 text-emerald-400" /> Pirate &amp; Streaming Search Templates
      </h2>
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)] items-start">
        <form onSubmit={add} className="glass-panel p-5 sm:p-6 rounded-2xl border border-white/[0.08] shadow-xl space-y-4">
          <h3 className="font-heading font-semibold text-white">Add Search Template</h3>
          <fieldset disabled={!sites || inactive} className="space-y-4">
            <SiteFieldsForm draft={draft} onChange={setDraft} prefix="add-source" />
            <Button type="submit" className="w-full bg-emerald-500 hover:bg-emerald-400 text-black font-semibold">
              Add Source Template
            </Button>
          </fieldset>
        </form>
        <div className="glass-panel rounded-2xl border border-white/[0.08] overflow-hidden shadow-xl">
          <div className="space-y-1 p-4 border-b border-white/[0.06]">
            <h3 className="font-heading font-semibold text-white">Display Order</h3>
            <p className="text-xs text-[#A1AAA6]">Drag a handle or use the arrows. Disabled sources keep their positions.</p>
            <p role="status" className="text-sm text-emerald-300">{busy || status || (!sites && !error ? "Loading sources…" : "")}</p>
            {error && <p role="alert" className="text-sm text-rose-300">{error}</p>}
            {((!sites && error) || needsReload) && (
              <Button type="button" size="sm" variant="outline" onClick={reload} disabled={Boolean(busy)}>Reload Sources</Button>
            )}
          </div>
          {sites?.length === 0 && <p className="p-4 text-sm text-[#A1AAA6]">No sources added yet.</p>}
          <ol aria-label="Sources in display order" className="divide-y divide-white/[0.06]">
            {sites?.map((site) => {
              const position = enabled.findIndex(({ id }) => id === site.id);
              const previous = enabled[position - 1];
              const next = position >= 0 ? enabled[position + 1] : undefined;
              const canDrag = site.enabled && !inactive && enabled.length > 1;
              return (
                <li key={site.id} data-site-id={site.id} data-lift={dragging === site.id}
                  onDragOver={(event) => {
                    if (canDrag && dragging !== null && dragging !== site.id) {
                      event.preventDefault();
                      event.dataTransfer.dropEffect = "move";
                      setDropTarget(site.id);
                    }
                  }}
                  onDragLeave={(event) => {
                    if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setDropTarget(null);
                  }}
                  onDrop={(event) => {
                    event.preventDefault();
                    if (canDrag && dragging !== null) void move(dragging, site.id);
                    resetDrag();
                  }}
                  className={`flex flex-wrap items-center gap-2 px-3 py-2 transition-colors sm:px-4 ${dropTarget === site.id ? "bg-emerald-500/15" : "hover:bg-white/[0.02]"}`}>
                  <span draggable={canDrag} aria-hidden="true" data-drag-handle title={canDrag ? "Drag to move" : undefined}
                    onDragStart={(event) => {
                      event.dataTransfer.effectAllowed = "move";
                      event.dataTransfer.setData("text/plain", String(site.id));
                      setDragging(site.id);
                    }} onDragEnd={resetDrag}
                    className={canDrag ? "p-2 text-[#A1AAA6] cursor-grab active:cursor-grabbing" : "p-2 text-white/20"}>
                    <GripVertical className="size-4" />
                  </span>
                  <span className="min-w-24 flex-1 break-words text-sm font-medium text-white">{site.name}</span>
                  <div className="flex flex-wrap items-center gap-1">
                    <button type="button" aria-label={`${site.enabled ? "Disable" : "Enable"} ${site.name}`}
                      disabled={inactive} onClick={() => toggle(site)}
                      className={`rounded-full border px-2.5 py-1 text-xs font-medium disabled:opacity-50 ${site.enabled
                        ? "border-emerald-500/30 bg-emerald-500/15 text-emerald-400 hover:bg-emerald-500/25"
                        : "border-white/[0.08] bg-white/[0.05] text-white/60 hover:bg-white/[0.1]"}`}>
                      {site.enabled ? "Enabled" : "Disabled"}
                    </button>
                    <Button type="button" size="icon" variant="ghost" className="size-8" aria-label={`Move ${site.name} up`}
                      title="Move Up" disabled={inactive || !previous} onClick={() => previous && void move(site.id, previous.id)}><ArrowUp className="size-4" /></Button>
                    <Button type="button" size="icon" variant="ghost" className="size-8" aria-label={`Move ${site.name} down`}
                      title="Move Down" disabled={inactive || !next} onClick={() => next && void move(site.id, next.id)}><ArrowDown className="size-4" /></Button>
                    <Button type="button" size="icon" variant="ghost" className="size-8" aria-label={`Edit ${site.name}`}
                      title="Edit" disabled={inactive} onClick={() => { setEditing(site); setStatus(""); setError(""); }}><Pencil className="size-4" /></Button>
                    <HoldToConfirm label={`Delete ${site.name}`} disabled={inactive} onConfirm={() => remove(site)}>
                      <Trash className="size-4"/>
                    </HoldToConfirm>
                  </div>
                </li>
              );
            })}
          </ol>
        </div>
      </div>
      {editing && <EditSiteDialog key={editing.id} site={editing} onClose={() => setEditing(null)} onSave={saveSite} />}
    </section>
  );
}
