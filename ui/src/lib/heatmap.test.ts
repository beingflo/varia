import { describe, expect, it } from 'vitest';
import { buildCalendars, dayKey } from './heatmap';

describe('activity calendars', () => {
  it('[STAT-003] builds every year newest first, with one square per day and blank future days', () => {
    const today = new Date(2025, 2, 5, 12); // Wednesday 5 March 2025
    const cal = buildCalendars(
      [
        { day: '2025-03-05', count: 8 },
        { day: '2025-03-04', count: 2 },
        { day: '2024-06-01', count: 4 },
      ],
      today,
    );
    expect(cal.map((year) => year.year)).toEqual([2025, 2024]);

    const [y25, y24] = cal;
    // 2025 starts on a Wednesday: the leading Sunday-Wednesday cells have three blanks before Jan 1.
    expect(y25.weeks[0].slice(0, 3)).toEqual([null, null, null]);
    expect(y25.weeks[0][3]?.day).toBe('2025-01-01');
    expect(y25.weeks.flat().find((cell) => cell?.day === '2025-03-05')).toMatchObject({
      count: 8,
      level: 3,
    });
    expect(y25.weeks.flat().find((cell) => cell?.day === '2025-03-04')).toMatchObject({ count: 2 });
    expect(y25.weeks.flat().some((cell) => cell?.day === '2025-03-06')).toBe(false);
    expect(y25.total).toBe(10);
    expect(y25.months.map((month) => month.label).slice(0, 3)).toEqual(['Jan', 'Feb', 'Mar']);

    expect(y24.weeks.flat().filter(Boolean)).toHaveLength(366); // leap year
    expect(y24.weeks.flat().find((cell) => cell?.day === '2024-06-01')).toMatchObject({
      count: 4,
      level: 2,
    });
    expect(y24.total).toBe(4);
  });

  it('[STAT-003] shows the current year alone when the log is empty, with zeros at level 0', () => {
    const today = new Date(2025, 2, 5, 12);
    const cal = buildCalendars([], today);
    expect(cal.map((year) => year.year)).toEqual([2025]);
    const cells = cal[0].weeks.flat().filter((cell) => cell !== null);
    expect(cells).toHaveLength(31 + 28 + 5);
    expect(cells.every((cell) => cell.count === 0 && cell.level === 0)).toBe(true);
  });

  it('[STAT-003] keeps empty years in the range between the earliest op and today', () => {
    const today = new Date(2025, 2, 5, 12);
    const cal = buildCalendars(
      [
        { day: '2023-01-01', count: 3 },
        { day: '2025-03-05', count: 1 },
      ],
      today,
    );
    expect(cal.map((year) => year.year)).toEqual([2025, 2024, 2023]);
    expect(cal[1].total).toBe(0);
    expect(cal[2].total).toBe(3);
  });

  it('[STAT-003] shades by fixed bands across all years, not by each year\'s maximum', () => {
    const today = new Date(2025, 2, 5, 12);
    const cal = buildCalendars(
      [
        { day: '2024-06-01', count: 100 },
        { day: '2024-06-02', count: 1 },
        { day: '2025-01-01', count: 2 },
        { day: '2025-01-02', count: 10 },
      ],
      today,
    );
    expect(cal[1].weeks.flat().find((cell) => cell?.day === '2024-06-01')?.level).toBe(4);
    expect(cal[1].weeks.flat().find((cell) => cell?.day === '2024-06-02')?.level).toBe(1);
    expect(cal[0].weeks.flat().find((cell) => cell?.day === '2025-01-01')?.level).toBe(2);
    expect(cal[0].weeks.flat().find((cell) => cell?.day === '2025-01-02')?.level).toBe(4);
  });

  it('[STAT-002] keys days by local calendar date, not UTC', () => {
    expect(dayKey(new Date(2024, 0, 5, 23, 30))).toBe('2024-01-05');
    expect(dayKey(new Date(2024, 11, 31, 0, 30))).toBe('2024-12-31');
  });
});
