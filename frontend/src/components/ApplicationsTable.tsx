import type { ReactNode } from "react";
import type { Application } from "../api/client";
import { formatDate, weekLabel } from "../format";
import { StatusBadge } from "./StatusBadge";

type SortColumn = "company" | "job_title" | "status" | "application_date" | "updated_at";

interface Column {
  id: SortColumn;
  header: string;
  /* First click sorts the useful way round: A to Z for text, newest first for dates. */
  firstSort: "asc" | "desc";
  cell: (application: Application) => ReactNode;
}

const NOT_SET = <span className="cell-empty">Not set</span>;

const COLUMNS: Column[] = [
  { id: "company", header: "Company", firstSort: "asc", cell: (a) => a.company },
  { id: "job_title", header: "Job title", firstSort: "asc", cell: (a) => a.job_title ?? NOT_SET },
  {
    id: "status",
    header: "Status",
    firstSort: "asc",
    cell: (a) => <StatusBadge status={a.status} />,
  },
  {
    id: "application_date",
    header: "Applied",
    firstSort: "desc",
    cell: (a) => (a.application_date ? formatDate(a.application_date) : NOT_SET),
  },
  {
    id: "updated_at",
    header: "Last updated",
    firstSort: "desc",
    cell: (a) => formatDate(a.updated_at),
  },
];

/* Phones show each row as a card without column headings, so the same choices
   are offered as a menu there. */
const SORT_OPTIONS: { value: string; label: string }[] = [
  { value: "-application_date", label: "Newest applied" },
  { value: "application_date", label: "Oldest applied" },
  { value: "-updated_at", label: "Recently updated" },
  { value: "company", label: "Company, A to Z" },
  { value: "job_title", label: "Job title, A to Z" },
  { value: "status", label: "Status" },
];

interface ApplicationsTableProps {
  applications: Application[];
  total: number;
  page: number;
  pageSize: number;
  sort: string;
  loading: boolean;
  hasFilters: boolean;
  onClearFilters: () => void;
  onSortChange: (sort: string) => void;
  onPageChange: (page: number) => void;
  onRowClick: (application: Application) => void;
}

/* Skeleton rows mirror the real column layout so the table doesn't jump
   when data arrives. */
function SkeletonRows() {
  return Array.from({ length: 6 }, (_, i) => (
    <tr key={i}>
      {COLUMNS.map((column) => (
        <td key={column.id} className={`col-${column.id}`}>
          <span className="skeleton" style={{ width: column.id === "company" ? "70%" : "50%" }} />
        </td>
      ))}
    </tr>
  ));
}

export function ApplicationsTable({
  applications,
  total,
  page,
  pageSize,
  sort,
  loading,
  hasFilters,
  onClearFilters,
  onSortChange,
  onPageChange,
  onRowClick,
}: ApplicationsTableProps) {
  const descending = sort.startsWith("-");
  const sortColumn = descending ? sort.slice(1) : sort;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const initialLoad = loading && applications.length === 0;

  if (!loading && applications.length === 0) {
    return (
      <div className="table-card">
        {hasFilters ? (
          <div className="empty-state">
            <h2>No matches</h2>
            <p>No applications match this search or status filter.</p>
            <button type="button" className="btn btn--ghost" onClick={onClearFilters}>
              Clear filters
            </button>
          </div>
        ) : (
          <div className="empty-state">
            <h2>No applications yet</h2>
            <p>Press Sync now to scan the last 90 days of Gmail for job applications.</p>
          </div>
        )}
      </div>
    );
  }

  const handleSort = (column: Column) => {
    const nextDescending =
      column.id === sortColumn ? !descending : column.firstSort === "desc";
    onSortChange(nextDescending ? `-${column.id}` : column.id);
  };

  const groupLabel = (application: Application): string | null =>
    sortColumn === "application_date" || sortColumn === "updated_at"
      ? weekLabel(application[sortColumn])
      : null;

  const rows: ReactNode[] = [];
  let previousLabel: string | null = null;
  for (const application of applications) {
    const label = groupLabel(application);
    if (label && label !== previousLabel) {
      rows.push(
        <tr key={`week-${label}`} className="week-row">
          <th colSpan={COLUMNS.length} scope="colgroup">
            {label}
          </th>
        </tr>,
      );
      previousLabel = label;
    }
    rows.push(
      // The whole row is a mouse target; keyboard and screen readers use the
      // button in the first cell, whose click bubbles up to the row.
      <tr key={application.id} className="data-row" onClick={() => onRowClick(application)}>
        {COLUMNS.map((column) => (
          <td key={column.id} className={`col-${column.id}`}>
            {column.id === "company" ? (
              <button type="button" className="row-button" aria-haspopup="dialog">
                {application.company}
              </button>
            ) : (
              column.cell(application)
            )}
          </td>
        ))}
      </tr>,
    );
  }

  return (
    <div className="table-card">
      <label className="sort-menu">
        <span>Sort by</span>
        <select className="select" value={sort} onChange={(e) => onSortChange(e.target.value)}>
          {/* A sort picked on a wider screen may not be one of the menu's own. */}
          {!SORT_OPTIONS.some((o) => o.value === sort) && <option value={sort}>Current order</option>}
          {SORT_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </label>
      <table className={`app-table${loading && !initialLoad ? " app-table--busy" : ""}`} aria-busy={loading}>
        <thead>
          <tr>
            {COLUMNS.map((column) => {
              const active = sortColumn === column.id;
              return (
                <th
                  key={column.id}
                  scope="col"
                  className={`col-${column.id}`}
                  aria-sort={active ? (descending ? "descending" : "ascending") : undefined}
                >
                  <button type="button" className="th-sort" onClick={() => handleSort(column)}>
                    {column.header}
                    <span className="sort-arrow" aria-hidden="true">
                      {active ? (descending ? "↓" : "↑") : ""}
                    </span>
                  </button>
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>{initialLoad ? <SkeletonRows /> : rows}</tbody>
      </table>

      <div className="table-footer">
        <span>
          {total} application{total === 1 ? "" : "s"}
        </span>
        {totalPages > 1 && (
          <nav className="table-footer__pager" aria-label="Pages">
            <button
              type="button"
              className="btn btn--ghost"
              disabled={page <= 1}
              onClick={() => onPageChange(page - 1)}
            >
              Previous
            </button>
            <span>
              Page {page} of {totalPages}
            </span>
            <button
              type="button"
              className="btn btn--ghost"
              disabled={page >= totalPages}
              onClick={() => onPageChange(page + 1)}
            >
              Next
            </button>
          </nav>
        )}
      </div>
    </div>
  );
}
