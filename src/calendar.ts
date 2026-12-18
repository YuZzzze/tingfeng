const closures: Record<string, readonly [string, string][]> = {
  '2026': [
    ['01-01', '01-03'], ['02-15', '02-23'], ['04-04', '04-06'], ['05-01', '05-05'],
    ['06-19', '06-21'], ['09-25', '09-27'], ['10-01', '10-07'],
  ],
};

export function tradingDay(day: string): boolean | undefined {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return undefined;
  const date = new Date(`${day}T00:00:00Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== day) return undefined;
  const holidays = closures[day.slice(0, 4)];
  if (!holidays) return undefined;
  const weekday = date.getUTCDay();
  const monthDay = day.slice(5);
  return weekday !== 0 && weekday !== 6 && !holidays.some(([from, to]) => from <= monthDay && monthDay <= to);
}
