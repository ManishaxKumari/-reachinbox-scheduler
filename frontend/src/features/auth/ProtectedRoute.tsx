import type { ReactNode } from "react";
import { Navigate } from "react-router";
import { Button, Spinner } from "../../components/ui";
import { useAuth } from "./AuthProvider";

// Renders its children only for a logged-in user; otherwise sends them to /login.
export function ProtectedRoute({ children }: { children: ReactNode }) {
  const { state, refresh } = useAuth();

  if (state.status === "loading") {
    return (
      <div className="grid min-h-screen place-items-center text-ink-400" role="status" aria-label="Loading">
        <Spinner className="size-5" />
      </div>
    );
  }
  if (state.status === "anonymous") return <Navigate to="/login" replace />;
  if (state.status === "error") {
    return (
      <div className="grid min-h-screen place-items-center px-6">
        <div className="max-w-sm text-center">
          <p className="text-md font-semibold text-ink-100">We can't reach the server</p>
          <p className="mt-1 text-sm text-ink-400">{state.message}</p>
          <Button className="mt-5" variant="secondary" onClick={refresh}>Try again</Button>
        </div>
      </div>
    );
  }
  return <>{children}</>;
}
