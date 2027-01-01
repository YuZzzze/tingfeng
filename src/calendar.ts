const closures: Record<string, readonly [string, string][]> = {
  '2026': [
    ['01-01', '01-03'], ['02-15', '02-23'], ['04-04', '04-06'], ['05-01', '05-05'],
    ['06-19', '06-21'], ['09-25', '09-27'], ['10-01', '10-07'],
  ],
  // 上证函〔2026〕4229号。调休周末仍休市。
  '2027': [
    ['01-01', '01-03'], ['02-05', '02-13'], ['04-03', '04-05'], ['05-01', '05-05'],
    ['06-09', '06-09'], ['09-15', '09-15'], ['10-01', '10-07'],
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

export function tradingWindow(at: number) {
  const day = new Date(at + 8 * 60 * 60_000).toISOString().slice(0, 10);
  const opensAt = Date.parse(day + 'T09:15:00+08:00');
  const closesAt = Date.parse(day + 'T15:00:00+08:00');
  if (at >= opensAt && at < closesAt && tradingDay(day) === true) return { day, opensAt, closesAt };
}

export function calendarWarning(day: string): string | null {
  if (tradingDay(day) === undefined) return null;
  let year = Number(day.slice(0, 4));
  while (closures[year + 1]) year++;
  const lastDay = `${year}-12-31`;
  const daysLeft = (Date.parse(lastDay) - Date.parse(day)) / 86_400_000;
  return daysLeft <= 30 ? lastDay : null;
}
