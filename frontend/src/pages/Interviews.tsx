import { useCallback, useEffect, useMemo, useState } from "react";
import type { Application, User } from "../api/client";
import { api, errorMessage } from "../api/client";
import { AppHeader } from "../components/AppHeader";
import { ApplicationDetailDrawer } from "../components/ApplicationDetailDrawer";
import { InterviewCard, type PrepState } from "../components/InterviewCard";
import { groupInterviews } from "../interviews";
import { useTitle } from "../useTitle";

interface InterviewsProps {
  user: User;
  onLoggedOut: () => void;
}

export function Interviews({ user, onLoggedOut }: InterviewsProps) {
  useTitle("Interviews");
  const [apps, setApps] = useState<Application[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  // Expansion and prep progress live here, keyed by id, so a card keeps its
  // state if generating tips classifies it and it moves to another section.
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [prep, setPrep] = useState<Record<string, PrepState>>({});
  const [editing, setEditing] = useState<Application | null>(null);

  const load = useCallback(() => {
    setLoading(true);
    setLoadError(false);
    api
      .listApplications({ status: "interview", page: 1, page_size: 100 })
      .then((result) => setApps(result.items))
      .catch(() => setLoadError(true))
      .finally(() => setLoading(false));
  }, []);

  useEffect(load, [load]);

  const closeAndReload = () => {
    setEditing(null);
    load();
  };

  const sections = useMemo(() => groupInterviews(apps), [apps]);

  const generate = async (app: Application, regenerate: boolean) => {
    setPrep((p) => ({ ...p, [app.id]: { loading: true, error: null } }));
    try {
      const updated = await api.interviewPrep(app.id, regenerate);
      setApps((list) => list.map((a) => (a.id === updated.id ? updated : a)));
      setPrep((p) => ({ ...p, [app.id]: { loading: false, error: null } }));
    } catch (err) {
      setPrep((p) => ({ ...p, [app.id]: { loading: false, error: errorMessage(err, "Couldn't generate prep tips. Try again.") } }));
    }
  };

  const toggle = (app: Application) => {
    const opening = !expanded.has(app.id);
    setExpanded((set) => {
      const next = new Set(set);
      if (opening) next.add(app.id);
      else next.delete(app.id);
      return next;
    });
    if (opening && !app.interview_prep && !prep[app.id]?.loading) {
      void generate(app, false);
    }
  };

  let body: JSX.Element;
  if (loadError) {
    body = (
      <div className="table-card">
        <div className="empty-state" role="alert">
          <h2>Couldn&apos;t load interviews</h2>
          <p>Something went wrong talking to the server.</p>
          <button type="button" className="btn btn--ghost" onClick={load}>
            Try again
          </button>
        </div>
      </div>
    );
  } else if (loading && apps.length === 0) {
    body = (
      <div className="interview-list" aria-busy="true">
        {[0, 1, 2].map((i) => (
          <div key={i} className="interview-card">
            <span className="skeleton" style={{ width: "40%" }} />
            <span className="skeleton" style={{ width: "60%", marginTop: "0.6rem" }} />
          </div>
        ))}
      </div>
    );
  } else if (apps.length === 0) {
    body = (
      <div className="table-card">
        <div className="empty-state">
          <h2>No interviews yet</h2>
          <p>When an email invites you to an assessment or interview, it shows up here.</p>
        </div>
      </div>
    );
  } else {
    body = (
      <>
        {sections.map((section) => (
          <section key={section.title} className="interview-section">
            <h2>
              {section.title}
              <span className="interview-section__count">{section.items.length}</span>
            </h2>
            <ul className="interview-list">
              {section.items.map((app) => (
                <InterviewCard
                  key={app.id}
                  app={app}
                  userEmail={user.email}
                  showType={section.upcoming}
                  open={expanded.has(app.id)}
                  state={prep[app.id]}
                  onToggle={() => toggle(app)}
                  onRegenerate={() => generate(app, true)}
                  onEdit={() => setEditing(app)}
                />
              ))}
            </ul>
          </section>
        ))}
      </>
    );
  }

  return (
    <div className="page">
      <AppHeader user={user} onLoggedOut={onLoggedOut} />
      <main>
        <div className="page-intro">
          <h1>Interviews</h1>
          <p>What is due next comes first. Each one has prep tips drawn from its invitation email.</p>
        </div>
        {body}
      </main>
      {editing && (
        <ApplicationDetailDrawer
          key={editing.id}
          application={editing}
          userEmail={user.email}
          onClose={() => setEditing(null)}
          onSaved={closeAndReload}
          onDeleted={closeAndReload}
        />
      )}
    </div>
  );
}
