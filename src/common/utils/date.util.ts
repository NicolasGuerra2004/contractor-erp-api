const chileDateFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Santiago',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

export function getChileTodayString(): string {
  return chileDateFormatter.format(new Date());
}

export function toDateOnlyString(date: Date | string): string {
  return (date instanceof Date ? date.toISOString() : date).slice(0, 10);
}

export function calculateDaysOverdue(
  dueDate: Date | string,
  today = getChileTodayString(),
): number {
  const due = Date.parse(toDateOnlyString(dueDate));
  return Math.max(0, (Date.parse(today) - due) / 86400000);
}
