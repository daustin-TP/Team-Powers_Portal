import { addDays, planningWeek } from './goals.ts';

const anchor = '2026-11-30';
const dayLength = 86_400_000;

export function kpiPeriod(date: string) {
  const offset = Math.floor((Date.parse(date) - Date.parse(anchor)) / (28 * dayLength));
  const index = 12 + offset;
  const start = addDays(anchor, offset * 28);
  const year = 2026 + Math.floor(index / 13);
  const number = ((index % 13) + 13) % 13 + 1;
  return { start, end: addDays(start, 27), label: `P${number} · ${year}`, weeks: [6, 13, 20, 27].map(days => addDays(start, days)) };
}

export const currentKpiPeriod = () => kpiPeriod(planningWeek());
