import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Application } from "./api/client";
import { formatDate, weekLabel } from "./format";
import { groupInterviews, relativeDay } from "./interviews";

// Late evening local time: the hour where UTC parsing would shift the day.
beforeEach(() => vi.useFakeTimers({ now: new Date(2026, 10, 15, 23, 30) }));
afterEach(() => vi.useRealTimers());

describe("dates", () => {
  it("keeps a date-only value on its own calendar day", () => {
    expect(formatDate("2026-08-01")).toMatch(/\b1\b/);
    expect(relativeDay("2026-11-15")).toEqual({ text: "Today", past: false });
  });

  it.each([
    ["2026-11-16", "Tomorrow", false],
    ["2026-11-20", "In 5 days", false],
    ["2026-11-14", "Yesterday", true],
    ["2026-10-31", "15 days ago", true], // spans the end of daylight saving time
  ])("describes %s as %s", (date, text, past) => {
    expect(relativeDay(date)).toEqual({ text, past });
  });

  it.each([
    [null, "No date"],
    ["2026-11-20", "Upcoming"],
    ["2026-11-09", "This week"],
    ["2026-11-08", "Last week"],
    ["2026-11-01", "2 weeks ago"],
  ])("buckets %s under %s", (date, label) => {
    expect(weekLabel(date)).toBe(label);
  });
});

describe("groupInterviews", () => {
  const app = (id: string, fields: Partial<Application>) =>
    ({ id, updated_at: "2026-11-01", ...fields }) as Application;

  it("puts everything still ahead first, soonest first, whatever its type", () => {
    const groups = groupInterviews([
      app("passed", { interview_type: "phone_screen", interview_deadline: "2026-11-10" }),
      app("undated", { interview_type: "phone_screen" }),
      app("later", { interview_type: "phone_screen", interview_deadline: "2026-11-30" }),
      app("soon", { interview_type: "final_round", interview_deadline: "2026-11-16" }),
      app("today", { interview_type: null, interview_deadline: "2026-11-15" }),
    ]);
    expect(groups.map((g) => [g.title, g.items.map((a) => a.id)])).toEqual([
      ["Coming up", ["today", "soon", "later"]],
      ["Phone screens", ["undated", "passed"]],
    ]);
  });

  it("collects unclassified rows under Other and omits empty sections", () => {
    const groups = groupInterviews([app("a", { interview_type: null }), app("b", {})]);
    expect(groups.map((g) => [g.title, g.items.length])).toEqual([["Other", 2]]);
  });
});
