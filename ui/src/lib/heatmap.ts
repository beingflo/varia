import type { ActivityDay } from '../db/types';

export type HeatCell = { day: string; count: number; level: number };
export type HeatMonth = { week: number; label: string };
export type HeatCalendar = {
  year: number;
  weeks: (HeatCell | null)[][];
  months: HeatMonth[];
  total: number;
};

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const pad = (n: number) => String(n).padStart(2, '0');

/** A local calendar day key, never UTC: the grid belongs to the user's clock. */
export function dayKey(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

// Fixed bands, shared by every year: one busy day never makes the rest of the calendar fade.
function levelFor(count: number): number {
  if (count <= 0) return 0;
  if (count >= 10) return 4;
  if (count >= 5) return 3;
  if (count >= 2) return 2;
  return 1;
}

function buildYear(year: number, counts: Map<string, number>, today: Date): HeatCalendar {
  const todayDay = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  const jan1 = new Date(year, 0, 1);
  const dec31 = new Date(year, 11, 31);
  // The current year stops at today; past years run to 31 December.
  const end = todayDay < dec31 ? todayDay : dec31;
  const start = new Date(jan1);
  start.setDate(jan1.getDate() - jan1.getDay());

  const raw: (Omit<HeatCell, 'level'> | null)[][] = [];
  let total = 0;
  for (let weekStart = new Date(start); weekStart <= end; weekStart.setDate(weekStart.getDate() + 7)) {
    const week: (Omit<HeatCell, 'level'> | null)[] = [];
    for (let row = 0; row < 7; row += 1) {
      const date = new Date(weekStart);
      date.setDate(weekStart.getDate() + row);
      if (date.getFullYear() !== year || date > end) {
        week.push(null);
        continue;
      }
      const day = dayKey(date);
      const count = counts.get(day) ?? 0;
      total += count;
      week.push({ day, count });
    }
    raw.push(week);
  }

  const weeks = raw.map((week) =>
    week.map((cell) => (cell ? { ...cell, level: levelFor(cell.count) } : null)),
  );
  const months: HeatMonth[] = [];
  let lastMonth = -1;
  for (let col = 0; col < raw.length; col += 1) {
    const first = raw[col].find((cell) => cell !== null);
    if (!first) continue;
    const month = Number(first.day.slice(5, 7)) - 1;
    if (month !== lastMonth) {
      months.push({ week: col, label: MONTHS[month] });
      lastMonth = month;
    }
  }
  return { year, weeks, months, total };
}

/** Every calendar year from the earliest op year through the current year, newest first. */
export function buildCalendars(activity: ActivityDay[], today = new Date()): HeatCalendar[] {
  const counts = new Map(activity.map(({ day, count }) => [day, count]));
  const currentYear = today.getFullYear();
  let earliest = currentYear;
  for (const { day } of activity) {
    const year = Number(day.slice(0, 4));
    if (year <= currentYear && year < earliest) earliest = year;
  }
  const calendars: HeatCalendar[] = [];
  for (let year = currentYear; year >= earliest; year -= 1) {
    calendars.push(buildYear(year, counts, today));
  }
  return calendars;
}
