import type { Application } from "../api/client";
import { formatDate } from "../format";
import { gmailThreadUrl } from "../gmail";
import { INTERVIEW_TYPE_LABELS, relativeDay } from "../interviews";

export interface PrepState {
  loading: boolean;
  error: string | null;
}

interface InterviewCardProps {
  app: Application;
  userEmail: string;
  /* Name the type on the card where the section heading doesn't. */
  showType: boolean;
  open: boolean;
  state: PrepState | undefined;
  onToggle: () => void;
  onRegenerate: () => void;
  onEdit: () => void;
}

export function InterviewCard({
  app,
  userEmail,
  showType,
  open,
  state,
  onToggle,
  onRegenerate,
  onEdit,
}: InterviewCardProps) {
  const deadline = app.interview_deadline ? relativeDay(app.interview_deadline) : null;
  const panelId = `prep-${app.id}`;

  return (
    <li className="interview-card">
      <div className="interview-card__head">
        <div className="interview-card__title">
          <span className="interview-card__company">{app.company}</span>
          {app.assessment_platform && <span className="badge badge--platform">{app.assessment_platform}</span>}
        </div>
        {deadline && app.interview_deadline && (
          <span className={`interview-card__due${deadline.past ? " is-past" : ""}`}>
            {deadline.text}
            <span className="interview-card__date"> ({formatDate(app.interview_deadline)})</span>
          </span>
        )}
      </div>
      <p className="interview-card__role">
        {app.job_title ?? "Role not set"}
        {app.team && <span> &middot; {app.team}</span>}
        {showType && app.interview_type && app.interview_type !== "other" && (
          <span> &middot; {INTERVIEW_TYPE_LABELS[app.interview_type]}</span>
        )}
      </p>

      <div className="interview-card__actions">
        <button
          type="button"
          className="btn btn--ghost"
          aria-expanded={open}
          aria-controls={panelId}
          onClick={onToggle}
        >
          {open ? "Hide prep tips" : "Show prep tips"}
        </button>
        <button type="button" className="btn btn--ghost" onClick={onEdit}>
          Edit
        </button>
        <a
          href={gmailThreadUrl(userEmail, app.gmail_thread_id)}
          target="_blank"
          rel="noreferrer"
          className="interview-card__link"
        >
          Open email<span className="visually-hidden"> (opens in a new tab)</span>
        </a>
      </div>

      {open && (
        <div id={panelId} className="prep">
          <PrepBody app={app} state={state} onRegenerate={onRegenerate} />
        </div>
      )}
    </li>
  );
}

function PrepBody({
  app,
  state,
  onRegenerate,
}: {
  app: Application;
  state: PrepState | undefined;
  onRegenerate: () => void;
}) {
  if (state?.loading) {
    return (
      <div aria-busy="true">
        <p className="prep__waiting" role="status">
          Reading the invitation and writing tips. This can take a few seconds.
        </p>
        {[90, 75, 82, 60].map((w, i) => (
          <span key={i} className="skeleton prep__skeleton" style={{ width: `${w}%` }} />
        ))}
      </div>
    );
  }

  const tips = app.interview_prep;
  if (state?.error && !tips) {
    return (
      <div role="alert" className="prep__error">
        <p>{state.error}</p>
        <button type="button" className="btn btn--ghost" onClick={onRegenerate}>
          Try again
        </button>
      </div>
    );
  }
  if (!tips) return null;

  return (
    <>
      {state?.error && (
        <p role="alert" className="form-error">
          {state.error}
        </p>
      )}
      <h3>What to expect</h3>
      <p className="prep__expect">{tips.what_to_expect}</p>

      <h3>How to prepare</h3>
      <ol className="prep__steps">
        {tips.prep_steps.map((step, i) => (
          <li key={i}>
            <strong>{step.title}</strong>
            <span>{step.detail}</span>
          </li>
        ))}
      </ol>

      {tips.practice_topics.length > 0 && (
        <>
          <h3>Practice topics</h3>
          <ul className="prep__topics">
            {tips.practice_topics.map((topic, i) => (
              <li key={i}>{topic}</li>
            ))}
          </ul>
        </>
      )}

      {tips.day_of_tips.length > 0 && (
        <>
          <h3>On the day</h3>
          <ul className="prep__dayof">
            {tips.day_of_tips.map((tip, i) => (
              <li key={i}>{tip}</li>
            ))}
          </ul>
        </>
      )}

      <div className="prep__footer">
        <span>
          AI-generated from the invitation email
          {app.interview_prep_generated_at &&
            ` on ${formatDate(app.interview_prep_generated_at)}`}
          . Check details against the email.
        </span>
        <button type="button" className="btn btn--ghost" onClick={onRegenerate}>
          Write new tips
        </button>
      </div>
    </>
  );
}
