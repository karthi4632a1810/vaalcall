import { useState, type FormEvent } from "react";
import { PhoneCall } from "lucide-react";
import { apiRequest, ApiError, setAccessToken } from "../lib/api";
import type { AuthUser } from "../types";

interface AuthScreenProps {
  onAuthenticated: (user: AuthUser) => void;
}

interface AuthResponse {
  accessToken: string;
  user: AuthUser;
}

export function AuthScreen({ onAuthenticated }: AuthScreenProps) {
  const [mode, setMode] = useState<"login" | "register">("login");
  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [password, setPassword] = useState("");
  const [email, setEmail] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      if (mode === "register") {
        const cleanUser = username.trim().toLowerCase().replace(/@vaal$/, "");
        const res = await apiRequest<AuthResponse>("/auth/register", {
          method: "POST",
          skipAuth: true,
          body: {
            username: cleanUser,
            displayName: displayName.trim(),
            password,
            ...(email.trim() ? { email: email.trim() } : {}),
          },
        });
        setAccessToken(res.accessToken);
        onAuthenticated(res.user);
      } else {
        const raw = username.trim().toLowerCase();
        const loginId = raw.includes("@") ? raw : `${raw}@vaal`;
        const res = await apiRequest<AuthResponse>("/auth/login", {
          method: "POST",
          skipAuth: true,
          body: { loginId, password },
        });
        setAccessToken(res.accessToken);
        onAuthenticated(res.user);
      }
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError("Could not reach the server. Check that the backend is running.");
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="auth-shell">
      <section className="auth-brand">
        <div className="brand-mark">
          <span className="brand-badge">
            <PhoneCall size={18} />
          </span>
          <span>VAAL CALL</span>
        </div>

        <div className="auth-pitch">
          <h1>Private voice and video calling on your own network.</h1>
          <p>
            Reach teammates by short @vaal handle with real-time presence, group
            rooms, screen sharing, and call history powered by LiveKit.
          </p>
        </div>

        <div className="auth-notes">
          <span>First account gets admin access</span>
          <span>Audio, video, and screen share</span>
          <span>No third-party call relay required</span>
        </div>
      </section>

      <section className="auth-form-pane">
        <div className="auth-card">
          <div className="auth-tabs" role="tablist" aria-label="Authentication mode">
            <button
              type="button"
              role="tab"
              aria-selected={mode === "login"}
              className={`auth-tab${mode === "login" ? " active" : ""}`}
              onClick={() => {
                setMode("login");
                setError(null);
              }}
            >
              Sign in
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === "register"}
              className={`auth-tab${mode === "register" ? " active" : ""}`}
              onClick={() => {
                setMode("register");
                setError(null);
              }}
            >
              Create account
            </button>
          </div>

          <h2>{mode === "login" ? "Sign in" : "Create your handle"}</h2>
          <p className="auth-subtitle">
            {mode === "login"
              ? "Enter your username (with or without @vaal)."
              : "Pick a 3–24 character username starting with a letter."}
          </p>

          <form className="auth-form" onSubmit={handleSubmit}>
            <div className="field">
              <label htmlFor="auth-username">Username</label>
              <div className="input-suffix-wrap">
                <input
                  id="auth-username"
                  type="text"
                  autoComplete="username"
                  required
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="alice"
                />
                <span className="input-suffix">@vaal</span>
              </div>
            </div>

            {mode === "register" && (
              <>
                <div className="field">
                  <label htmlFor="auth-display">Display name</label>
                  <input
                    id="auth-display"
                    className="input"
                    type="text"
                    required
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    placeholder="Alice Rao"
                  />
                </div>
                <div className="field">
                  <label htmlFor="auth-email">Email (optional)</label>
                  <input
                    id="auth-email"
                    className="input"
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="alice@example.com"
                  />
                </div>
              </>
            )}

            <div className="field">
              <label htmlFor="auth-password">Password</label>
              <input
                id="auth-password"
                className="input"
                type="password"
                autoComplete={mode === "login" ? "current-password" : "new-password"}
                minLength={mode === "register" ? 8 : 1}
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={mode === "register" ? "At least 8 characters" : "Your password"}
              />
            </div>

            {error && (
              <div className="alert alert-error" role="alert">
                {error}
              </div>
            )}

            <button className="btn btn-primary" type="submit" disabled={busy}>
              {busy
                ? mode === "login"
                  ? "Signing in…"
                  : "Creating account…"
                : mode === "login"
                  ? "Sign in"
                  : "Create account"}
            </button>
          </form>
        </div>
      </section>
    </div>
  );
}
