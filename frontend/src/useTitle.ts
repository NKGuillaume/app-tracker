import { useEffect } from "react";

const SITE = "Application Tracker";

/* Names the browser tab after the page, so two open tabs can be told apart. */
export function useTitle(page: string): void {
  useEffect(() => {
    document.title = `${page} · ${SITE}`;
    return () => {
      document.title = SITE;
    };
  }, [page]);
}
