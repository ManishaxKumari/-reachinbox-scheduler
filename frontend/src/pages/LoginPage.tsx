import { Navigate, useSearchParams } from "react-router";
import { authUrls } from "../api/endpoints";
import { Wordmark } from "../components/Wordmark";
import { useAuth } from "../features/auth/AuthProvider";

// Google's "G" mark (brand colours, as Google's sign-in guidelines ask).
function GoogleMark() {
  return (
    <svg viewBox="0 0 48 48" width={18} height={18} aria-hidden="true">
      <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z" />
      <path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
      <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z" />
      <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z" />
    </svg>
  );
}

const ERROR_MESSAGES: Record<string, string> = {
  google: "Google sign-in didn't finish. Please try again. If it keeps happening, check that your account is allowed to use this app.",
};

export function LoginPage() {
  const { state } = useAuth();
  const [params] = useSearchParams();
  const error = ERROR_MESSAGES[params.get("error") ?? ""];

  if (state.status === "authenticated") return <Navigate to="/dashboard" replace />;

  return (
    <main className="grid min-h-screen place-items-center px-6 py-12">
      <div className="w-full max-w-[400px]">
        <Wordmark className="text-[40px]" />
        <h1 className="mt-8 text-2xl font-semibold text-ink-100">Cold email, sent on your schedule.</h1>
        <p className="mt-2 text-md text-ink-400">
          Upload a list, pick a start time, and the emails go out one by one, within your sending limits.
        </p>

        <div className="mt-8 rounded-3xl border border-ink-700 bg-ink-900 p-6 shadow-card">
          {/* A plain link: signing in is a full-page trip to Google and back, not a fetch call. */}
          <a
            href={authUrls.googleLogin}
            className="flex h-11 w-full items-center justify-center gap-3 rounded-full bg-ink-100 text-base font-semibold text-ink-950 transition-colors hover:bg-white"
          >
            <GoogleMark />
            Continue with Google
          </a>
          {error && (
            <p role="alert" className="mt-4 rounded-lg border border-tone-red/30 bg-tone-red/10 px-3.5 py-2.5 text-sm text-[#f39087]">
              {error}
            </p>
          )}
          <p className="mt-4 text-center text-xs text-ink-500">We only read your name, email address and profile picture.</p>
        </div>
      </div>
    </main>
  );
}
