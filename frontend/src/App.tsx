import { Navigate, Route, Routes } from "react-router-dom";
import { useCurrentUser } from "./api/useCurrentUser";
import { AuthCallback } from "./pages/AuthCallback";
import { Dashboard } from "./pages/Dashboard";
import { Interviews } from "./pages/Interviews";
import { Login } from "./pages/Login";

function Root() {
  const { user, loading, slow, returning, unreachable, refetch } = useCurrentUser();

  // Someone new gets the page at once instead of waiting for a sleeping server.
  if (loading && !returning) {
    return <Login waking={slow} />;
  }

  if (loading) {
    return (
      <div className="center-screen">
        <div className="notice" role="status">
          <p className="status-text">Loading…</p>
          {slow && (
            <p>
              The server sleeps when nobody is using it. Waking it can take up to a minute, and
              then everything is quick again.
            </p>
          )}
        </div>
      </div>
    );
  }

  if (unreachable) {
    return (
      <div className="center-screen">
        <div className="notice" role="alert">
          <h1>Can&apos;t reach the server</h1>
          <p>Your applications are safe. Check your connection, then try again in a minute.</p>
          <button type="button" className="btn btn--primary" onClick={refetch}>
            Try again
          </button>
        </div>
      </div>
    );
  }

  if (!user) {
    return <Login />;
  }

  // Signed-in routes live under Root so the session is checked once, not on
  // every page change.
  return (
    <Routes>
      <Route path="/" element={<Dashboard user={user} onLoggedOut={refetch} />} />
      <Route path="/interviews" element={<Interviews user={user} onLoggedOut={refetch} />} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}

export function App() {
  return (
    <Routes>
      <Route path="/auth/callback" element={<AuthCallback />} />
      <Route path="*" element={<Root />} />
    </Routes>
  );
}
