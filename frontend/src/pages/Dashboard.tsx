import { useCallback, useEffect, useRef, useState } from "react";
import type { Application, ApplicationStatus, User } from "../api/client";
import { api } from "../api/client";
import { AppHeader } from "../components/AppHeader";
import { ApplicationDetailDrawer } from "../components/ApplicationDetailDrawer";
import { ApplicationsTable } from "../components/ApplicationsTable";
import { SyncButton } from "../components/SyncButton";
import { capitalize } from "../format";

const STATUS_FILTER_OPTIONS: ApplicationStatus[] = [
  "applied",
  "interview",
  "offer",
  "rejected",
  "withdrawn",
  "unknown",
];
// Always shown; the rest appear only when they have entries, to keep the row short.
const CORE_STATUSES: ApplicationStatus[] = ["applied", "interview", "offer", "rejected"];

const PAGE_SIZE = 25;
const SEARCH_DEBOUNCE_MS = 300;

interface DashboardProps {
  user: User;
  onLoggedOut: () => void;
}

export function Dashboard({ user, onLoggedOut }: DashboardProps) {
  const [applications, setApplications] = useState<Application[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<ApplicationStatus | "">("");
  const [sort, setSort] = useState("-application_date");
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<Application | null>(null);
  const requestId = useRef(0);

  // Debounce typing so each keystroke doesn't hit the API.
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setSearch(searchInput.trim());
      setPage(1);
    }, SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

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
        // Deleting the last row on the final page would otherwise strand the
        // user on an empty page.
        const lastPage = Math.max(1, Math.ceil(result.total / PAGE_SIZE));
        if (page > lastPage) {
          setPage(lastPage);
          return;
        }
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

  useEffect(() => {
    fetchApplications();
  }, [fetchApplications]);

  const [stats, setStats] = useState<Partial<Record<ApplicationStatus, number>>>({});
  const fetchStats = useCallback(() => {
    api.applicationStats().then(setStats).catch(() => undefined);
  }, []);
  useEffect(fetchStats, [fetchStats]);

  // After a sync, save or delete, both the list and the per-status counts change.
  const refreshAll = () => {
    fetchApplications();
    fetchStats();
  };
  const totalCount = Object.values(stats).reduce((sum, n) => sum + (n ?? 0), 0);
  const visibleStatuses = STATUS_FILTER_OPTIONS.filter(
    (s) => CORE_STATUSES.includes(s) || (stats[s] ?? 0) > 0 || s === statusFilter,
  );
  const selectStatus = (value: ApplicationStatus | "") => {
    setPage(1);
    setStatusFilter(value);
  };

  const hasFilters = search !== "" || statusFilter !== "";

  const clearFilters = () => {
    setSearchInput("");
    setSearch("");
    setStatusFilter("");
    setPage(1);
  };

  return (
    <div className="page">
      <AppHeader user={user} onLoggedOut={onLoggedOut} />

      <div className="toolbar">
        <div className="toolbar__filters">
          <input
            type="search"
            className="input"
            placeholder="Search company or job title"
            aria-label="Search company or job title"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
          />
        </div>
        <SyncButton onSyncComplete={refreshAll} />
      </div>

      <div className="status-tabs" role="group" aria-label="Filter by status">
        {(["", ...visibleStatuses] as const).map((option) => (
          <button
            key={option || "all"}
            type="button"
            className={`status-tab${option ? ` status-tab--${option}` : ""}`}
            aria-pressed={statusFilter === option}
            onClick={() => selectStatus(option)}
          >
            {option === "" ? "All" : capitalize(option)}
            <span className="status-tab__count">
              {option === "" ? totalCount : (stats[option] ?? 0)}
            </span>
          </button>
        ))}
      </div>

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
          loading={loading}
          hasFilters={hasFilters}
          onClearFilters={clearFilters}
          onSortChange={(newSort) => {
            setPage(1);
            setSort(newSort);
          }}
          onPageChange={setPage}
          onRowClick={setSelected}
        />
      )}

      {selected && (
        <ApplicationDetailDrawer
          application={selected}
          onClose={() => setSelected(null)}
          onSaved={() => {
            setSelected(null);
            refreshAll();
          }}
          onDeleted={() => {
            setSelected(null);
            refreshAll();
          }}
        />
      )}
    </div>
  );
}
