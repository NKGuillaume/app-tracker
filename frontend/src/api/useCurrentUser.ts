import { useCallback, useEffect, useState } from "react";
import { ApiError, SESSION_EXPIRED_EVENT, api, type User } from "./client";

/* Remembers, in this browser only, that someone was signed in last time. The
   free server sleeps and needs up to a minute to wake, so this decides what to
   show while the real check runs. It never grants access to anything. */
const SIGNED_IN_HINT = "app-tracker:signed-in";
const SLOW_AFTER_MS = 4000;

function readHint(): boolean {
  try {
    return localStorage.getItem(SIGNED_IN_HINT) === "1";
  } catch {
    return false;
  }
}

export function rememberSignedIn(signedIn: boolean): void {
  try {
    if (signedIn) localStorage.setItem(SIGNED_IN_HINT, "1");
    else localStorage.removeItem(SIGNED_IN_HINT);
  } catch {
    /* private mode: the page just waits for the server instead */
  }
}

interface CurrentUserState {
  user: User | null;
  loading: boolean;
  /* True when the check has run long enough that the server is likely waking up. */
  slow: boolean;
  /* True when this browser was signed in on its last visit. */
  returning: boolean;
  /* True when the backend could not be reached or answered with a non-auth
     error. Distinct from "not signed in" so the UI doesn't show the login
     screen for an outage. */
  unreachable: boolean;
  refetch: () => void;
}

export function useCurrentUser(): CurrentUserState {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [unreachable, setUnreachable] = useState(false);
  const [slow, setSlow] = useState(false);
  const [returning, setReturning] = useState(readHint);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setUnreachable(false);
    setSlow(false);
    const slowTimer = window.setTimeout(() => setSlow(true), SLOW_AFTER_MS);
    const remember = (signedIn: boolean) => {
      rememberSignedIn(signedIn);
      setReturning(signedIn);
    };

    api
      .me()
      .then((u) => {
        if (cancelled) return;
        setUser(u);
        remember(true);
      })
      .catch((err) => {
        if (cancelled) return;
        setUser(null);
        if (err instanceof ApiError && err.status === 401) remember(false);
        else setUnreachable(true);
      })
      .finally(() => {
        window.clearTimeout(slowTimer);
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
      window.clearTimeout(slowTimer);
    };
  }, [version]);

  const refetch = useCallback(() => setVersion((v) => v + 1), []);

  useEffect(() => {
    window.addEventListener(SESSION_EXPIRED_EVENT, refetch);
    return () => window.removeEventListener(SESSION_EXPIRED_EVENT, refetch);
  }, [refetch]);

  return { user, loading, slow, returning, unreachable, refetch };
}
