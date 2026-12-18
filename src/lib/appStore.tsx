"use client";

/**
 * Global client-side store.
 * Lives at the root layout level — never unmounts.
 * All pages read from here instead of re-fetching on every mount.
 */

import {
  createContext,
  useContext,
  useReducer,
  useCallback,
  useRef,
  useEffect,
  ReactNode,
} from "react";

// ─── Types ────────────────────────────────────────────────────────────────────

export interface AppUser {
  username: string;
  role: "admin" | "user";
}

export interface CachedEntry<T> {
  data: T;
  fetchedAt: number; // Date.now()
}

interface AppState {
  user: AppUser | null;
  userFetched: boolean;

  library: CachedEntry<any[]> | null;
  discoverData: CachedEntry<any> | null;
  dashboardData: CachedEntry<any> | null;
  profile: CachedEntry<any> | null;
  pirateSites: CachedEntry<any[]> | null;

  // TMDB detail cache: key = `${type}_${tmdbId}`
  tmdbDetails: Record<string, any>;
  // TMDB search cache: key = query string
  tmdbSearch: Record<string, any[]>;

  sidebarCollapsed: boolean;
}

type Action =
  | { type: "SET_USER"; payload: AppUser | null }
  | { type: "SET_USER_FETCHED" }
  | { type: "SET_LIBRARY"; payload: any[] }
  | { type: "INVALIDATE_LIBRARY" }
  | { type: "UPDATE_LIBRARY_ITEM"; payload: { id: number; updates: any } }
  | { type: "REMOVE_LIBRARY_ITEM"; payload: number }
  | { type: "SET_DISCOVER"; payload: any }
  | { type: "INVALIDATE_DISCOVER" }
  | { type: "SET_DASHBOARD"; payload: any }
  | { type: "INVALIDATE_DASHBOARD" }
  | { type: "SET_PROFILE"; payload: any }
  | { type: "INVALIDATE_PROFILE" }
  | { type: "SET_PIRATE_SITES"; payload: any[] }
  | { type: "SET_TMDB_DETAIL"; key: string; payload: any }
  | { type: "SET_TMDB_SEARCH"; key: string; payload: any[] }
  | { type: "SET_SIDEBAR_COLLAPSED"; payload: boolean };

// ─── Reducer ──────────────────────────────────────────────────────────────────

const initialState: AppState = {
  user: null,
  userFetched: false,
  library: null,
  discoverData: null,
  dashboardData: null,
  profile: null,
  pirateSites: null,
  tmdbDetails: {},
  tmdbSearch: {},
  sidebarCollapsed: false,
};

function reducer(state: AppState, action: Action): AppState {
  switch (action.type) {
    case "SET_USER":
      return { ...state, user: action.payload, userFetched: true };
    case "SET_USER_FETCHED":
      return { ...state, userFetched: true };
    case "SET_LIBRARY":
      return { ...state, library: { data: action.payload, fetchedAt: Date.now() } };
    case "INVALIDATE_LIBRARY":
      return { ...state, library: null };
    case "UPDATE_LIBRARY_ITEM":
      if (!state.library) return state;
      return {
        ...state,
        library: {
          ...state.library,
          data: state.library.data.map(m =>
            m.id === action.payload.id ? { ...m, ...action.payload.updates } : m
          ),
        },
      };
    case "REMOVE_LIBRARY_ITEM":
      if (!state.library) return state;
      return {
        ...state,
        library: {
          ...state.library,
          data: state.library.data.filter(m => m.id !== action.payload),
        },
      };
    case "SET_DISCOVER":
      return { ...state, discoverData: { data: action.payload, fetchedAt: Date.now() } };
    case "INVALIDATE_DISCOVER":
      return { ...state, discoverData: null };
    case "SET_DASHBOARD":
      return { ...state, dashboardData: { data: action.payload, fetchedAt: Date.now() } };
    case "INVALIDATE_DASHBOARD":
      return { ...state, dashboardData: null };
    case "SET_PROFILE":
      return { ...state, profile: { data: action.payload, fetchedAt: Date.now() } };
    case "INVALIDATE_PROFILE":
      return { ...state, profile: null };
    case "SET_PIRATE_SITES":
      return { ...state, pirateSites: { data: action.payload, fetchedAt: Date.now() } };
    case "SET_TMDB_DETAIL":
      return { ...state, tmdbDetails: { ...state.tmdbDetails, [action.key]: action.payload } };
    case "SET_TMDB_SEARCH":
      return { ...state, tmdbSearch: { ...state.tmdbSearch, [action.key]: action.payload } };
    case "SET_SIDEBAR_COLLAPSED":
      return { ...state, sidebarCollapsed: action.payload };
    default:
      return state;
  }
}

// ─── Context ──────────────────────────────────────────────────────────────────

interface AppStoreContextValue {
  state: AppState;
  dispatch: React.Dispatch<Action>;
  // Convenience helpers
  getUser: () => Promise<AppUser | null>;
  getLibrary: (force?: boolean) => Promise<any[]>;
  getDashboard: (force?: boolean) => Promise<{ data: any; isStale: boolean } | null>;
  getPirateSites: () => Promise<any[]>;
  invalidateLibrary: () => void;
  invalidateDashboard: () => void;
  invalidateDiscover: () => void;
  invalidateProfile: () => void;
  syncAgentMutations: (invalidate: string[], toolExecutions?: Array<{ toolName: string; status: string; entityId?: number; updatedMovie?: any }>) => void;
}

const AppStoreContext = createContext<AppStoreContextValue | null>(null);

// ─── Provider ─────────────────────────────────────────────────────────────────

// Cache TTL in ms
const LIBRARY_TTL   = 60_000;    // 1 min
const DASHBOARD_TTL = 60_000;    // 1 min
const DISCOVER_TTL  = 5 * 60_000; // 5 min
const PROFILE_TTL   = 5 * 60_000;
const SITES_TTL     = 10 * 60_000;

export function AppStoreProvider({ children }: { children: ReactNode }) {
  const [state, dispatch] = useReducer(reducer, initialState);

  // Inflight request dedup refs
  const userInflight   = useRef<Promise<AppUser | null> | null>(null);
  const libraryInflight = useRef<Promise<any[]> | null>(null);
  const dashboardInflight = useRef<Promise<any> | null>(null);
  const sitesInflight   = useRef<Promise<any[]> | null>(null);

  // Initialize sidebar state from localStorage on mount
  useEffect(() => {
    if (typeof window !== "undefined") {
      const saved = localStorage.getItem("ct_sidebar_collapsed");
      if (saved === "true") {
        dispatch({ type: "SET_SIDEBAR_COLLAPSED", payload: true });
      }
    }
  }, []);

  const getUser = useCallback(async (): Promise<AppUser | null> => {
    if (state.userFetched) return state.user;
    if (userInflight.current) return userInflight.current;

    userInflight.current = fetch("/api/auth/session")
      .then(res => res.ok ? res.json() : null)
      .then(json => {
        const user = json?.data ? { username: json.data.username, role: json.data.role } : null;
        dispatch({ type: "SET_USER", payload: user });
        userInflight.current = null;
        return user;
      })
      .catch(() => {
        dispatch({ type: "SET_USER_FETCHED" });
        userInflight.current = null;
        return null;
      });

    return userInflight.current;
  }, [state.userFetched, state.user]);

  const getLibrary = useCallback(async (force = false): Promise<any[]> => {
    const cached = state.library;
    const fresh = cached && Date.now() - cached.fetchedAt < LIBRARY_TTL;
    if (!force && fresh) return cached.data;

    if (libraryInflight.current) return libraryInflight.current;

    libraryInflight.current = fetch("/api/movies")
      .then(res => {
        if (!res.ok) throw new Error("Library request failed");
        return res.json();
      })
      .then(json => {
        const data = json.data ?? [];
        dispatch({ type: "SET_LIBRARY", payload: data });
        libraryInflight.current = null;
        return data;
      })
      .catch(error => {
        libraryInflight.current = null;
        if (cached) return cached.data;
        throw error;
      });

    return libraryInflight.current;
  }, [state.library]);

  const getDashboard = useCallback(
    async (force = false): Promise<{ data: any; isStale: boolean } | null> => {
      const cached = state.dashboardData;
      const isStale = !cached || Date.now() - cached.fetchedAt >= DASHBOARD_TTL;

      // Non-blocking background revalidation if stale or force
      if (force || isStale) {
        if (!dashboardInflight.current) {
          dashboardInflight.current = fetch("/api/dashboard")
            .then((res) => (res.ok ? res.json() : null))
            .then((json) => {
              if (json?.data) {
                dispatch({ type: "SET_DASHBOARD", payload: json.data });
              }
              dashboardInflight.current = null;
              return json?.data ?? null;
            })
            .catch(() => {
              dashboardInflight.current = null;
              return null;
            });
        }
      }

      if (cached) {
        return { data: cached.data, isStale };
      }

      // If no cache yet, await the inflight request
      if (dashboardInflight.current) {
        const freshData = await dashboardInflight.current;
        return freshData ? { data: freshData, isStale: false } : null;
      }

      return null;
    },
    [state.dashboardData]
  );

  const getPirateSites = useCallback(async (): Promise<any[]> => {
    const cached = state.pirateSites;
    if (cached && Date.now() - cached.fetchedAt < SITES_TTL) return cached.data;

    if (sitesInflight.current) return sitesInflight.current;

    sitesInflight.current = fetch("/api/pirate-sites")
      .then(res => res.ok ? res.json() : { data: [] })
      .then(json => {
        const data = json.data ?? [];
        dispatch({ type: "SET_PIRATE_SITES", payload: data });
        sitesInflight.current = null;
        return data;
      })
      .catch(() => {
        sitesInflight.current = null;
        return cached?.data ?? [];
      });

    return sitesInflight.current;
  }, [state.pirateSites]);

  const invalidateLibrary = useCallback(() => {
    dispatch({ type: "INVALIDATE_LIBRARY" });
  }, []);

  const invalidateDashboard = useCallback(() => {
    dispatch({ type: "INVALIDATE_DASHBOARD" });
  }, []);

  const invalidateDiscover = useCallback(() => {
    dispatch({ type: "INVALIDATE_DISCOVER" });
  }, []);

  const invalidateProfile = useCallback(() => {
    dispatch({ type: "INVALIDATE_PROFILE" });
  }, []);

  const syncAgentMutations = useCallback(
    (
      invalidate: string[] = [],
      toolExecutions: Array<{ toolName: string; status: string; entityId?: number; updatedMovie?: any }> = []
    ) => {
      for (const exec of toolExecutions) {
        if (exec.status !== "executed" && exec.status !== "replayed") continue;
        if (exec.toolName === "remove_from_library" && exec.entityId) {
          dispatch({ type: "REMOVE_LIBRARY_ITEM", payload: exec.entityId });
        } else if (exec.updatedMovie && exec.updatedMovie.id) {
          dispatch({
            type: "UPDATE_LIBRARY_ITEM",
            payload: { id: exec.updatedMovie.id, updates: exec.updatedMovie },
          });
        }
      }

      const targets = new Set(invalidate);
      if (targets.has("library") || targets.has("queue")) invalidateLibrary();
      if (targets.has("dashboard")) invalidateDashboard();
      if (targets.has("discover")) invalidateDiscover();
      if (targets.has("profile")) invalidateProfile();

      if (typeof window !== "undefined" && (targets.size > 0 || toolExecutions.length > 0)) {
        window.dispatchEvent(
          new CustomEvent("cinetaste:agent-mutated", {
            detail: { invalidate: Array.from(targets), toolExecutions },
          })
        );
      }
    },
    [invalidateLibrary, invalidateDashboard, invalidateDiscover, invalidateProfile]
  );

  return (
    <AppStoreContext.Provider
      value={{
        state,
        dispatch,
        getUser,
        getLibrary,
        getDashboard,
        getPirateSites,
        invalidateLibrary,
        invalidateDashboard,
        invalidateDiscover,
        invalidateProfile,
        syncAgentMutations,
      }}
    >
      {children}
    </AppStoreContext.Provider>
  );
}

export function useAppStore() {
  const ctx = useContext(AppStoreContext);
  if (!ctx) throw new Error("useAppStore must be used inside AppStoreProvider");
  return ctx;
}
