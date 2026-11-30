import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { ApiError } from "../../api/client";
import { api } from "../../api/endpoints";
import type { Me } from "../../api/types";

// Who is logged in. The session itself is an httpOnly cookie the page can't read, so the only way
// to know is to ask the API (/api/me): 200 = logged in, 401 = not.
export type AuthState =
  | { status: "loading" }
  | { status: "authenticated"; user: Me }
  | { status: "anonymous" }
  | { status: "error"; message: string }; // couldn't ask (API down): different from "logged out"

interface AuthContextValue {
  state: AuthState;
  refresh: () => void;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AuthState>({ status: "loading" });
  const [attempt, setAttempt] = useState(0); // bump to re-check (Retry button)

  useEffect(() => {
    const controller = new AbortController();
    setState({ status: "loading" });
    api.me(controller.signal).then(
      (user) => setState({ status: "authenticated", user }),
      (err: unknown) => {
        if (controller.signal.aborted) return; // component unmounted or re-checked: ignore
        if (err instanceof ApiError && err.isUnauthorized) setState({ status: "anonymous" });
        else setState({ status: "error", message: err instanceof Error ? err.message : "Something went wrong." });
      },
    );
    return () => controller.abort();
  }, [attempt]);

  const refresh = useCallback(() => setAttempt((n) => n + 1), []);

  const logout = useCallback(async () => {
    try {
      await api.logout();
    } finally {
      // Even if the request failed, forget the user locally; the server session expires on its own.
      setState({ status: "anonymous" });
    }
  }, []);

  const value = useMemo(() => ({ state, refresh, logout }), [state, refresh, logout]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (!context) throw new Error("useAuth must be used inside <AuthProvider>");
  return context;
}

// For components that only render behind ProtectedRoute.
export function useCurrentUser(): Me {
  const { state } = useAuth();
  if (state.status !== "authenticated") throw new Error("useCurrentUser used outside a protected route");
  return state.user;
}
