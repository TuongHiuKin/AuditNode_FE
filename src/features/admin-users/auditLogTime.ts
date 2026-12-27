/**
 * The time shown for an audit log entry: the local time of the browser, with the date and the
 * seconds. The Audit log page and the recent changes of the Overview page both read it here, so
 * the format is written once.
 */
export function formatLocalTime(value: string): string {
  const at = new Date(value);
  if (Number.isNaN(at.getTime())) return value;
  return at.toLocaleString(undefined, {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}
