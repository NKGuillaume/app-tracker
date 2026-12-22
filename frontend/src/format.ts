/* Date-only strings ("2026-08-01") are parsed as local dates on purpose:
   new Date("2026-08-01") reads as UTC midnight and can land on the previous
   day in western timezones. */
export function parseDate(value: string): Date {
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  return dateOnly
    ? new Date(Number(dateOnly[1]), Number(dateOnly[2]) - 1, Number(dateOnly[3]))
    : new Date(value);
}

const dateFormatter = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  year: "numeric",
});

export function formatDate(value: string): string {
  return dateFormatter.format(parseDate(value));
}

const dateTimeFormatter = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

export function formatDateTime(value: string): string {
  return dateTimeFormatter.format(new Date(value));
}

/* Whole calendar days from today: negative in the past, 0 today. */
export function daysFromToday(value: string): number {
  const date = parseDate(value);
  const now = new Date();
  const day = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  return (day - today) / 86_400_000;
}

/* Week bucket for the group separators shown when sorting by a date column. */
export function weekLabel(value: string | null): string {
  if (!value) return "No date";
  const days = -daysFromToday(value);
  if (days < 0) return "Upcoming";
  if (days < 7) return "This week";
  if (days < 14) return "Last week";
  return `${Math.floor(days / 7)} weeks ago`;
}

export function capitalize(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}
