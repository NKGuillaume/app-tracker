import { useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import type { Application, ApplicationStatus, User } from "../api/client";
import { APPLICATION_STATUSES, api } from "../api/client";
import { AppHeader } from "../components/AppHeader";
import { ApplicationDetailDrawer } from "../components/ApplicationDetailDrawer";
import { ApplicationsTable } from "../components/ApplicationsTable";
import { SyncButton } from "../components/SyncButton";
import { capitalize } from "../format";
import { useTitle } from "../useTitle";

// Always shown; the rest appear only when they have entries, to keep the row short.
const CORE_STATUSES: ApplicationStatus[] = ["applied", "interview", "offer", "rejected"];

const PAGE_SIZE = 25;
const SEARCH_DEBOUNCE_MS = 300;
const DEFAULT_SORT = "-application_date";

interface DashboardProps {
  user: User;
  onLoggedOut: () => void;
}

/* Search, filter, sort and page live in the URL, so a reload, a bookmark or the
   back button returns to the same view. */
function useListParams() {
  const [params, setParams] = useSearchParams();

  const update = (changes: Record<string, string>) => {
    // Read the live URL: a debounced search may run after another filter changed.
    const next = new URLSearchParams(window.location.search);
    next.delete("page"); // any other change starts again from page 1
    for (const [key, value] of Object.entries(changes)) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    setParams(next, { replace: true });
  };

  return {
    search: params.get("q") ?? "",
    status: APPLICATION_STATUSES.find((s) => s === params.get("status")) ?? ("" as const),
    sort: params.get("sort") ?? DEFAULT_SORT,
    page: Math.max(1, Math.floor(Number(params.get("page"))) || 1),
    update,
  };
}

export function Dashboard({ user, onLoggedOut }: DashboardProps) {
  useTitle("Applications");
  const { search, status: statusFilter, sort, page, update } = useListParams();
  const [searchInput, setSearchInput] = useState(search);
  const searchTimer = useRef<number>();
  const [applications, setApplications] = useState<Application[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [stats, setStats] = useState<Partial<Record<ApplicationStatus, number>>>({});
  const [selected, setSelected] = useState<Application | null>(null);
  const requestId = useRef(0);

  // Follow the URL when something other than typing changes the search.
  useEffect(() => {
    setSearchInput((current) => (current.trim() === search ? current : search));
  }, [search]);
  useEffect(() => () => window.clearTimeout(searchTimer.current), []);

  const handleSearchInput = (value: string) => {
    setSearchInput(value);
    // Debounce typing so each keystroke doesn't hit the API.
    window.clearTimeout(searchTimer.current);
    searchTimer.current = window.setTimeout(() => update({ q: value.trim() }), SEARCH_DEBOUNCE_MS);
  };

  const clearFilters = () => {
    window.clearTimeout(searchTimer.current);
    setSearchInput("");
    update({ q: "", status: "" });
  };

  const fetchApplications = useCallback(() => {
    // Only the latest request may write state, so a slow earlier response
    // can't overwrite newer results.
    const id = ++requestId.current;
    setLoading(true);
    setLoadError(false);
    api
      .listApplications({ search, status: statusFilter, sort, page, page_size: PAGE_SIZE })
      .then((result) => {
        if (id !== requestId.current) return;
        setApplications(result.items);
        setTotal(result.total);
      })
      .catch(() => {
        if (id === requestId.current) setLoadError(true);
      })
      .finally(() => {
        if (id === requestId.current) setLoading(false);
      });
  }, [search, statusFilter, sort, page]);
  useEffect(fetchApplications, [fetchApplications]);

  // Deleting the last row on the final page, or an old bookmark, would otherwise
  // strand the user on an empty page.
  const lastPage = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const pastTheEnd = !loading && !loadError && page > lastPage;
  useEffect(() => {
    if (pastTheEnd) update({ page: String(lastPage) });
  });

  const fetchStats = useCallback(() => {
    api.applicationStats().then(setStats).catch(() => undefined);
  }, []);
  useEffect(fetchStats, [fetchStats]);

  // After a sync, save or delete, both the list and the per-status counts change.
  const refreshAll = () => {
    fetchApplications();
    fetchStats();
  };
  const closeAndRefresh = () => {
    setSelected(null);
    refreshAll();
  };

  const totalCount = Object.values(stats).reduce((sum, n) => sum + n, 0);
  const visibleStatuses = APPLICATION_STATUSES.filter(
    (s) => CORE_STATUSES.includes(s) || (stats[s] ?? 0) > 0 || s === statusFilter,
  );

  return (
    <div className="page">
      <AppHeader user={user} onLoggedOut={onLoggedOut} />

      <main>
        <div className="page-intro">
          <h1>Applications</h1>
          <SyncButton onSyncComplete={refreshAll} />
        </div>

        <div className="toolbar">
          <div className="status-tabs" role="group" aria-label="Filter by status">
            {(["", ...visibleStatuses] as const).map((option) => (
              <button
                key={option || "all"}
                type="button"
                className={`status-tab${option ? ` status-tab--${option}` : ""}`}
                aria-pressed={statusFilter === option}
                onClick={() => update({ status: option })}
              >
                {option === "" ? "All" : capitalize(option)}
                <span className="status-tab__count">
                  {option === "" ? totalCount : (stats[option] ?? 0)}
                </span>
              </button>
            ))}
          </div>
          <input
            type="search"
            name="q"
            autoComplete="off"
            className="input toolbar__search"
            placeholder="Search company or job title…"
            aria-label="Search company or job title"
            value={searchInput}
            onChange={(e) => handleSearchInput(e.target.value)}
          />
        </div>

        <p className="visually-hidden" role="status">
          {loading || loadError ? "" : `${total} ${total === 1 ? "application" : "applications"} found`}
        </p>

        {loadError ? (
          <div className="table-card">
            <div className="empty-state" role="alert">
              <h2>Couldn&apos;t load applications</h2>
              <p>Something went wrong talking to the server.</p>
              <button type="button" className="btn btn--ghost" onClick={fetchApplications}>
                Try again
              </button>
            </div>
          </div>
        ) : (
          <ApplicationsTable
            applications={applications}
            total={total}
            page={page}
            pageSize={PAGE_SIZE}
            sort={sort}
            loading={loading || pastTheEnd}
            hasFilters={search !== "" || statusFilter !== ""}
            onClearFilters={clearFilters}
            onSortChange={(next) => update({ sort: next === DEFAULT_SORT ? "" : next })}
            onPageChange={(next) => update({ page: next > 1 ? String(next) : "" })}
            onRowClick={setSelected}
          />
        )}
      </main>

      {selected && (
        <ApplicationDetailDrawer
          key={selected.id}
          application={selected}
          userEmail={user.email}
          onClose={() => setSelected(null)}
          onSaved={closeAndRefresh}
          onDeleted={closeAndRefresh}
        />
      )}
    </div>
  );
}
