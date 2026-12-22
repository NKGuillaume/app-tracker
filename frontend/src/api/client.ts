const API_BASE_URL = import.meta.env.VITE_API_BASE_URL ?? "http://localhost:8000";

export class ApiError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/* Fired when the server rejects the session mid-use, so the app can return to
   the login page instead of showing a generic failure. */
export const SESSION_EXPIRED_EVENT = "session-expired";

/* The backend writes `detail` for people to read, except on 422s (where it is a
   list of validation errors) and 5xxs from a proxy (not JSON at all). */
async function errorDetail(response: Response): Promise<string> {
  const body = await response.json().catch(() => null);
  return typeof body?.detail === "string" ? body.detail : "";
}

/* What to tell the user: the server's own explanation if it gave one. */
export function errorMessage(err: unknown, fallback: string): string {
  return (err instanceof ApiError && err.message) || fallback;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${API_BASE_URL}${path}`, {
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    ...init,
  });

  if (!response.ok) {
    if (response.status === 401 && path !== "/auth/me") {
      window.dispatchEvent(new Event(SESSION_EXPIRED_EVENT));
    }
    throw new ApiError(response.status, await errorDetail(response));
  }

  if (response.status === 204) {
    return undefined as T;
  }

  return (await response.json()) as T;
}

export interface User {
  id: string;
  email: string;
  name: string | null;
  avatar_url: string | null;
}

export const APPLICATION_STATUSES = [
  "applied",
  "interview",
  "offer",
  "rejected",
  "withdrawn",
  "unknown",
] as const;

export type ApplicationStatus = (typeof APPLICATION_STATUSES)[number];

export type InterviewType =
  | "online_assessment"
  | "video_interview"
  | "phone_screen"
  | "technical_interview"
  | "behavioral_interview"
  | "final_round"
  | "other";

export interface InterviewPrep {
  what_to_expect: string;
  prep_steps: { title: string; detail: string }[];
  practice_topics: string[];
  day_of_tips: string[];
}

export interface Application {
  id: string;
  company: string;
  job_title: string | null;
  application_date: string | null;
  status: ApplicationStatus;
  gmail_thread_id: string;
  raw_snippet: string | null;
  confidence: number | null;
  manually_edited: boolean;
  created_at: string;
  updated_at: string;
  interview_type?: InterviewType | null;
  assessment_platform?: string | null;
  interview_deadline?: string | null;
  team?: string | null;
  interview_prep?: InterviewPrep | null;
  interview_prep_generated_at?: string | null;
}

export interface PaginatedApplications {
  items: Application[];
  total: number;
  page: number;
  page_size: number;
}

export interface ListApplicationsParams {
  search?: string;
  status?: ApplicationStatus | "";
  sort?: string;
  page?: number;
  page_size?: number;
}

export interface ApplicationUpdate {
  company?: string;
  job_title?: string | null;
  application_date?: string | null;
  status?: ApplicationStatus;
  interview_type?: InterviewType | null;
  assessment_platform?: string | null;
  interview_deadline?: string | null;
}

export interface SyncResult {
  status: string;
  new_applications: number;
  updated_applications: number;
  rejections: number;
  /* Emails over the per-sync limit; the next sync picks them up. */
  deferred: number;
}

export interface SyncStatus {
  last_manual_sync_at: string | null;
}

function toQueryString(params: ListApplicationsParams): string {
  const query = new URLSearchParams();
  if (params.search) query.set("search", params.search);
  if (params.status) query.set("status", params.status);
  if (params.sort) query.set("sort", params.sort);
  if (params.page) query.set("page", String(params.page));
  if (params.page_size) query.set("page_size", String(params.page_size));
  const str = query.toString();
  return str ? `?${str}` : "";
}

export const api = {
  loginUrl: () => `${API_BASE_URL}/auth/login`,
  me: () => request<User>("/auth/me"),
  logout: () => request<void>("/auth/logout", { method: "POST" }),

  applicationStats: () => request<Partial<Record<ApplicationStatus, number>>>("/applications/stats"),
  listApplications: (params: ListApplicationsParams) =>
    request<PaginatedApplications>(`/applications${toQueryString(params)}`),
  updateApplication: (id: string, patch: ApplicationUpdate) =>
    request<Application>(`/applications/${id}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),
  interviewPrep: (id: string, regenerate = false) =>
    request<Application>(
      `/applications/${id}/interview-prep${regenerate ? "?regenerate=true" : ""}`,
      { method: "POST" },
    ),
  deleteApplication: (id: string) =>
    request<void>(`/applications/${id}`, { method: "DELETE" }),

  syncManual: () => request<SyncResult>("/sync/manual", { method: "POST" }),
  syncStatus: () => request<SyncStatus>("/sync/status"),
};
