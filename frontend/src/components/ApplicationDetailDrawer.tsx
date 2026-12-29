import { type FormEvent, useLayoutEffect, useRef, useState } from "react";
import type { Application, ApplicationStatus, InterviewType } from "../api/client";
import { APPLICATION_STATUSES, api, errorMessage } from "../api/client";
import { capitalize } from "../format";
import { gmailThreadUrl } from "../gmail";
import { INTERVIEW_TYPE_LABELS, INTERVIEW_TYPES } from "../interviews";

interface ApplicationDetailDrawerProps {
  application: Application;
  userEmail: string;
  onClose: () => void;
  onSaved: () => void;
  onDeleted: () => void;
}

export function ApplicationDetailDrawer({
  application,
  userEmail,
  onClose,
  onSaved,
  onDeleted,
}: ApplicationDetailDrawerProps) {
  const [company, setCompany] = useState(application.company);
  const [jobTitle, setJobTitle] = useState(application.job_title ?? "");
  const [status, setStatus] = useState<ApplicationStatus>(application.status);
  const [interviewType, setInterviewType] = useState<InterviewType | "">(
    application.interview_type ?? "",
  );
  const [platform, setPlatform] = useState(application.assessment_platform ?? "");
  const [deadline, setDeadline] = useState(application.interview_deadline ?? "");
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [closing, setClosing] = useState(false);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const firstFieldRef = useRef<HTMLInputElement>(null);
  const afterClose = useRef(onClose);

  const companyMissing = company.trim() === "";
  const busy = saving || deleting || closing;

  // showModal traps focus and makes the page behind inert; close() hands focus
  // back to the row. A layout effect, so close() runs before the node is removed.
  useLayoutEffect(() => {
    const dialog = dialogRef.current!;
    dialog.showModal();
    firstFieldRef.current?.focus();
    return () => dialog.close();
  }, []);

  // Play the exit animation, then hand off to the parent (which unmounts us).
  const closeThen = (after: () => void) => {
    // Reduced motion disables the animation, so animationend would never fire.
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return after();
    afterClose.current = after;
    setClosing(true);
  };

  const changed =
    company !== application.company ||
    jobTitle !== (application.job_title ?? "") ||
    status !== application.status ||
    interviewType !== (application.interview_type ?? "") ||
    platform !== (application.assessment_platform ?? "") ||
    deadline !== (application.interview_deadline ?? "");

  // Ignored mid-request, or the parent would never hear that the save finished.
  // A stray tap outside the drawer must not throw away what was typed.
  const dismiss = () => {
    if (busy) return;
    if (changed && !window.confirm("Close without saving your changes?")) return;
    closeThen(onClose);
  };

  const handleSave = async (event: FormEvent) => {
    event.preventDefault();
    if (companyMissing || busy) return;
    setSaving(true);
    setError(null);
    try {
      await api.updateApplication(application.id, {
        company: company.trim(),
        job_title: jobTitle.trim() || null,
        status,
        ...(status === "interview" && {
          interview_type: interviewType || null,
          assessment_platform: platform.trim() || null,
          interview_deadline: deadline || null,
        }),
      });
      closeThen(onSaved);
    } catch (err) {
      setError(errorMessage(err, "Couldn't save changes. Try again."));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!confirmingDelete) {
      setConfirmingDelete(true);
      return;
    }
    setDeleting(true);
    setError(null);
    try {
      await api.deleteApplication(application.id);
      closeThen(onDeleted);
    } catch (err) {
      setError(errorMessage(err, "Couldn't delete this application. Try again."));
      setConfirmingDelete(false);
    } finally {
      setDeleting(false);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      className={`drawer${closing ? " is-closing" : ""}`}
      aria-labelledby="drawer-title"
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        e.preventDefault(); // the native close would skip the exit animation
        dismiss();
      }}
      onCancel={(e) => {
        e.preventDefault(); // Android back gesture
        dismiss();
      }}
      onClose={() => {
        // The browser may force a close regardless; don't leave a hidden dialog mounted.
        if (!dialogRef.current?.open) onClose();
      }}
      // The form fills the dialog, so a click on the dialog itself is on the backdrop.
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) dismiss();
      }}
      onAnimationEnd={(e) => {
        if (closing && e.target === e.currentTarget) afterClose.current();
      }}
    >
      <form className="drawer__form" onSubmit={handleSave}>
        <div className="drawer__header">
          <h2 id="drawer-title">Edit application</h2>
          <button type="button" className="btn btn--ghost" onClick={dismiss}>
            Close
          </button>
        </div>

        <label className="field">
          <span>Company</span>
          <input
            ref={firstFieldRef}
            type="text"
            autoComplete="off"
            className="input"
            value={company}
            required
            aria-invalid={companyMissing}
            aria-describedby={companyMissing ? "company-error" : undefined}
            onChange={(e) => setCompany(e.target.value)}
          />
          {companyMissing && (
            <small id="company-error" className="field__error">
              Company is required.
            </small>
          )}
        </label>

        <label className="field">
          <span>Job title</span>
          <input
            type="text"
            autoComplete="off"
            className="input"
            value={jobTitle}
            onChange={(e) => setJobTitle(e.target.value)}
          />
        </label>

        <label className="field">
          <span>Status</span>
          <select
            className="select"
            value={status}
            onChange={(e) => setStatus(e.target.value as ApplicationStatus)}
          >
            {APPLICATION_STATUSES.map((option) => (
              <option key={option} value={option}>
                {capitalize(option)}
              </option>
            ))}
          </select>
        </label>

        {status === "interview" && (
          <>
            <label className="field">
              <span>Interview type</span>
              <select
                className="select"
                value={interviewType}
                onChange={(e) => setInterviewType(e.target.value as InterviewType | "")}
              >
                <option value="">Not set</option>
                {INTERVIEW_TYPES.map((type) => (
                  <option key={type} value={type}>
                    {INTERVIEW_TYPE_LABELS[type]}
                  </option>
                ))}
              </select>
            </label>

            <label className="field">
              <span>Platform</span>
              <input
                type="text"
                autoComplete="off"
                className="input"
                value={platform}
                aria-describedby="platform-help"
                onChange={(e) => setPlatform(e.target.value)}
              />
              <small id="platform-help" className="field__help">
                For example HackerRank, CodeSignal or HireVue
              </small>
            </label>

            <label className="field">
              <span>Due or scheduled date</span>
              <input
                type="date"
                className="input"
                value={deadline}
                onChange={(e) => setDeadline(e.target.value)}
              />
            </label>
          </>
        )}

        {application.raw_snippet && (
          <div className="drawer__snippet">
            <strong>Email snippet</strong>
            <p>{application.raw_snippet}</p>
          </div>
        )}

        <a
          href={gmailThreadUrl(userEmail, application.gmail_thread_id)}
          target="_blank"
          rel="noreferrer"
          className="drawer__link"
        >
          Open email thread in Gmail
          <span className="visually-hidden"> (opens in a new tab)</span>
        </a>

        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}

        <div className="drawer__actions">
          <button
            type="submit"
            className="btn btn--primary"
            disabled={busy || companyMissing}
          >
            {saving ? "Saving…" : "Save"}
          </button>
          <button
            type="button"
            className={`btn ${confirmingDelete ? "btn--danger-confirm" : "btn--danger"}`}
            onClick={handleDelete}
            onBlur={() => setConfirmingDelete(false)}
            disabled={busy}
          >
            {deleting ? "Deleting…" : confirmingDelete ? "Confirm delete" : "Delete"}
          </button>
        </div>
      </form>
    </dialog>
  );
}
