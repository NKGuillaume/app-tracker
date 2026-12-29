import type { Application, InterviewType } from "./api/client";
import { daysFromToday } from "./format";

export const INTERVIEW_TYPE_LABELS: Record<InterviewType, string> = {
  online_assessment: "Online assessment",
  video_interview: "Recorded video interview",
  phone_screen: "Phone screen",
  technical_interview: "Technical interview",
  behavioral_interview: "Behavioral interview",
  final_round: "Final round",
  other: "Other",
};

export const INTERVIEW_TYPES = Object.keys(INTERVIEW_TYPE_LABELS) as InterviewType[];

/* Section order follows a typical hiring funnel. Rows with no type yet (synced
   before interview extraction) land in the last section and get classified
   when their prep tips are generated. */
const SECTIONS: { type: InterviewType; title: string }[] = [
  { type: "online_assessment", title: "Online assessments" },
  { type: "video_interview", title: "Recorded video interviews" },
  { type: "phone_screen", title: "Phone screens" },
  { type: "technical_interview", title: "Technical interviews" },
  { type: "behavioral_interview", title: "Behavioral interviews" },
  { type: "final_round", title: "Final rounds" },
  { type: "other", title: "Other" },
];

export function relativeDay(value: string): { text: string; past: boolean } {
  const days = daysFromToday(value);
  if (days === 0) return { text: "Today", past: false };
  if (days === 1) return { text: "Tomorrow", past: false };
  if (days > 1) return { text: `In ${days} days`, past: false };
  if (days === -1) return { text: "Yesterday", past: true };
  return { text: `${-days} days ago`, past: true };
}

/* What needs attention first: upcoming deadlines (soonest first), then undated
   items (most recently updated first), then deadlines that have passed (most
   recent first), which are usually already done. */
function compareInterviews(a: Application, b: Application): number {
  const rank = (app: Application) => {
    if (!app.interview_deadline) return 1;
    return daysFromToday(app.interview_deadline) < 0 ? 2 : 0;
  };
  const ra = rank(a);
  const rb = rank(b);
  if (ra !== rb) return ra - rb;
  if (ra === 0) return a.interview_deadline!.localeCompare(b.interview_deadline!);
  if (ra === 2) return b.interview_deadline!.localeCompare(a.interview_deadline!);
  return b.updated_at.localeCompare(a.updated_at);
}

/* Dated and still ahead: these come first whatever their type, because the next
   deadline is what the page is opened for. The rest stay grouped by type. */
export function groupInterviews(apps: Application[]) {
  const ahead = (app: Application) =>
    Boolean(app.interview_deadline) && daysFromToday(app.interview_deadline!) >= 0;
  return [
    { title: "Coming up", upcoming: true, items: apps.filter(ahead).sort(compareInterviews) },
    ...SECTIONS.map((section) => ({
      title: section.title,
      upcoming: false,
      items: apps
        .filter((app) => !ahead(app) && (app.interview_type ?? "other") === section.type)
        .sort(compareInterviews),
    })),
  ].filter((section) => section.items.length > 0);
}
