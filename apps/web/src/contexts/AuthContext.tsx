"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState, ReactNode } from "react";
import type { User } from "@csyfinproj/shared";
import { getUser, setUser, removeUser } from "@/lib/auth";
import { ApiError, apiFetch } from "@/lib/api";

// ─── Permission types ──────────────────────────────────────────────────────────

export type PermissionPage =
  | "dashboard"
  | "inventory"
  | "receiving"
  | "sales"
  | "customers"
  | "contracts"
  | "finance"
  | "payments"
  | "settings"
  | "cash_drawer";

export interface PagePermission {
  canView: boolean;
  canCreate: boolean;
  canEdit: boolean;
  canDelete: boolean;
}

export type PermissionsMap = Record<PermissionPage, PagePermission>;

// ─── Auth state ────────────────────────────────────────────────────────────────

export type ActionsMap = Record<string, boolean>;

interface AuthState {
  user: User | null;
  isLoading: boolean;
  /** Still loading because the API doesn't answer. It is asked again by itself */
  isUnreachable: boolean;
  permissions: PermissionsMap | null;
  actions: ActionsMap | null;
}

interface AuthContextValue extends AuthState {
  login: (user: User) => void;
  logout: () => void;
  hasPermission: (page: PermissionPage, action: keyof PagePermission) => boolean;
  hasAction: (page: PermissionPage, action: string) => boolean;
}

const SIGNED_OUT: AuthState = { user: null, isLoading: false, isUnreachable: false, permissions: null, actions: null };

/** How long to wait before asking an API again that didn't answer */
const RETRY_MS = 3000;

const AuthContext = createContext<AuthContextValue | null>(null);

// ─── Helpers ───────────────────────────────────────────────────────────────────

interface MeResponse {
  data: {
    role: User["role"];
    permissions: Array<{ page: PermissionPage } & PagePermission>;
    actions: ActionsMap;
  };
}

/** What the user may do; null when their session has ended. Throws when the API doesn't answer. */
async function loadPermissions(): Promise<{
  role: User["role"];
  permissions: PermissionsMap;
  actions: ActionsMap;
} | null> {
  try {
    const res = await apiFetch<MeResponse>("/me");
    const map = {} as PermissionsMap;
    for (const entry of res.data.permissions) {
      map[entry.page] = {
        canView: entry.canView,
        canCreate: entry.canCreate,
        canEdit: entry.canEdit,
        canDelete: entry.canDelete,
      };
    }
    return { role: res.data.role, permissions: map, actions: res.data.actions ?? {} };
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) return null;
    throw err;
  }
}

/**
 * The user with today's role: the stored copy keeps the role from sign-in, and
 * someone who is no longer admin must not see admin buttons.
 */
function withRole(user: User, role: User["role"]): User {
  if (user.role === role) return user;
  const fresh = { ...user, role };
  setUser(fresh);
  return fresh;
}

/** Pages cache figures here; the next user on this computer must not see them. */
function clearPageCaches() {
  try {
    sessionStorage.clear();
  } catch {
    // storage unavailable (private mode): nothing was cached either
  }
}

// ─── Provider ──────────────────────────────────────────────────────────────────

export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AuthState>({ ...SIGNED_OUT, isLoading: true });
  // Goes up with each sign-in and sign-out, so that an answer for the one before is dropped
  const session = useRef(0);

  /**
   * Ask the API who this is and what they may do. Only its own "signed out" ends
   * the session: while it doesn't answer, as when it starts again after an
   * update, the page waits and asks again.
   */
  const openSession = useCallback((user: User) => {
    const mine = ++session.current;
    // Nothing is shown before the permissions are known, to avoid a flash of what isn't allowed
    setState({ ...SIGNED_OUT, user, isLoading: true });
    const ask = async () => {
      try {
        const result = await loadPermissions();
        if (mine !== session.current) return;
        if (!result) {
          removeUser();
          setState(SIGNED_OUT);
          return;
        }
        const { role, permissions, actions } = result;
        setState({ user: withRole(user, role), isLoading: false, isUnreachable: false, permissions, actions });
      } catch {
        if (mine !== session.current) return;
        setState((s) => (s.isUnreachable ? s : { ...s, isUnreachable: true }));
        setTimeout(() => mine === session.current && ask(), RETRY_MS);
      }
    };
    ask();
  }, []);

  // Restore session: user object from localStorage, validate via cookie-based /me call
  useEffect(() => {
    const user = getUser();
    if (user) openSession(user);
    else setState(SIGNED_OUT);
    return () => {
      // The newest one is the one to drop
      // eslint-disable-next-line react-hooks/exhaustive-deps
      session.current++;
    };
  }, [openSession]);

  function login(user: User) {
    clearPageCaches();
    setUser(user);
    openSession(user);
  }

  function logout() {
    // Clear the HttpOnly cookie server-side
    apiFetch("/auth/logout", { method: "POST" }).catch(() => {});
    session.current++;
    removeUser();
    clearPageCaches();
    setState(SIGNED_OUT);
  }

  function hasPermission(page: PermissionPage, action: keyof PagePermission): boolean {
    if (!state.user) return false;
    if (state.user.role === "admin") return true;
    if (!state.permissions) return false;
    return state.permissions[page]?.[action] ?? false;
  }

  function hasAction(page: PermissionPage, action: string): boolean {
    if (!state.user) return false;
    if (state.user.role === "admin") return true;
    if (!state.actions) return false;
    return state.actions[`${page}.${action}`] ?? false;
  }

  return (
    <AuthContext.Provider value={{ ...state, login, logout, hasPermission, hasAction }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used within AuthProvider");
  return ctx;
}
