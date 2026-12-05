import { addDays } from './goals.ts';

export type FiscalPeriodRow = {
  fiscal_year: number;
  period_number: number;
  period_start: string;
  period_end: string;
  week_count: number;
};

export function toFiscalPeriod(row: FiscalPeriodRow) {
  return {
    year: row.fiscal_year,
    number: row.period_number,
    start: row.period_start,
    end: row.period_end,
    label: `P${row.period_number} · ${row.fiscal_year}`,
    weeks: Array.from({ length: row.week_count }, (_, index) => addDays(row.period_start, 6 + 7 * index)),
  };
}

export type FiscalPeriod = ReturnType<typeof toFiscalPeriod>;

export function companyToday(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(now);
}

export function findFiscalPeriod(periods: readonly FiscalPeriod[], date: string) {
  return periods.find(period => date >= period.start && date <= period.end);
}

export function fiscalPeriodFrames(periods: readonly FiscalPeriod[], reportedWeeks: string[]) {
  const reported = new Set(reportedWeeks);
  return periods.flatMap(period => {
    const weeks = period.weeks.filter(week => reported.has(week));
    return weeks.length ? [{ start: period.start, end: weeks.at(-1)!, weeks }] : [];
  });
}

export function validateFiscalReportRange(
  period: Omit<FiscalPeriodRow, 'week_count'>, begin: string, end: string, today = companyToday(),
) {
  if (begin !== period.period_start || end !== period.period_end) {
    return `Upload the full P${period.period_number} · ${period.fiscal_year} report covering ${period.period_start} through ${period.period_end}.`;
  }
  return end >= today ? 'Upload the official report after the period has ended.' : null;
}

// The demo follows the shipped calendar. The signed-in app reads Company Settings.
const anchor = '2026-11-30';
const extraWeekEnds = '2027-01-04';
const dayLength = 86_400_000;
export function kpiPeriod(date: string) {
  const shifted = date >= extraWeekEnds;
  const offset = date >= anchor && !shifted ? 0 :
    Math.floor((Date.parse(date) - Date.parse(anchor) - (shifted ? 7 * dayLength : 0)) / (28 * dayLength));
  const index = 12 + offset;
  const start = addDays(anchor, offset * 28 + (shifted ? 7 : 0));
  const weeks = offset === 0 ? 5 : 4;
  return toFiscalPeriod({
    fiscal_year: 2026 + Math.floor(index / 13),
    period_number: ((index % 13) + 13) % 13 + 1,
    period_start: start,
    period_end: addDays(start, 7 * weeks - 1),
    week_count: weeks,
  });
}
