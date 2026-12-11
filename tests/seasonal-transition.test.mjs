import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import vm from 'node:vm';

const source = readFileSync(new URL('../supabase/functions/forecast-engine/index.ts', import.meta.url), 'utf8');
const context = {
  exports: {}, Intl, Date, console,
  require: () => ({ createClient: () => { throw new Error('Unexpected database access'); } }),
  Deno: { serve: () => {} },
};
vm.runInNewContext(ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, context);

const { applyHourlySalesTarget, historicalDemandWeight, seasonalTransitionWeight, shiftedSeasonalInterval, unusableDemandDates } = context.exports;

test('promotional data keeps partial weight on the recorded dates only', () => {
  const events = [{ start_date: '2026-11-30', end_date: '2026-12-09', historical_demand_weight: 0.25 }];
  assert.deepEqual(
    ['2026-11-29', '2026-11-30', '2026-12-09', '2026-12-10'].map((date) => historicalDemandWeight(date, events)),
    [1, 0.25, 0.25, 1],
  );
});

test('imported hourly sales preserve quarter-hour proportions and exact cents', () => {
  const rows = [10, 20, 30, 40].map((sales) => ({
    projected_sales: sales, projected_orders: sales / 10,
    projected_oven_items: sales / 5, projected_deliveries: sales / 20,
  }));
  applyHourlySalesTarget(rows, 12.31, { orders: 0, oven: 0, deliveries: 0 });
  assert.deepEqual(rows.map((row) => row.projected_sales), [1.23, 2.46, 3.7, 4.92]);
  assert.ok(Math.abs(rows[2].projected_oven_items - 0.74) < 0.000001);
  applyHourlySalesTarget(rows, 0, { orders: 0, oven: 0, deliveries: 0 });
  assert.ok(rows.every((row) => Object.values(row).every((value) => value === 0)));
});

test('imported hours with no history split evenly and use fallback demand rates', () => {
  const rows = Array.from({ length: 4 }, () => ({
    projected_sales: 0, projected_orders: 0, projected_oven_items: 0, projected_deliveries: 0,
  }));
  applyHourlySalesTarget(rows, 100, { orders: 0.1, oven: 0.2, deliveries: 0.04 });
  assert.ok(rows.every((row) => row.projected_sales === 25 && row.projected_oven_items === 5 && row.projected_deliveries === 1));
});

test('non-daylight fallback shifts demand 45 minutes earlier', () => {
  assert.equal(shiftedSeasonalInterval('18:00', 'non_daylight'), '17:15');
  assert.equal(shiftedSeasonalInterval('18:00', 'daylight'), '18:45');
});

test('first post-clock-change weeks receive extra weight', () => {
  assert.equal(seasonalTransitionWeight('2026-11-02'), 4);
  assert.equal(seasonalTransitionWeight('2026-11-09'), 3.25);
  assert.equal(seasonalTransitionWeight('2026-11-16'), 2.5);
  assert.equal(seasonalTransitionWeight('2026-11-23'), 1.75);
  assert.equal(seasonalTransitionWeight('2026-12-07'), 1);
});

test('a zero or omitted Thanksgiving excludes only Thursday from daily history and skips the holiday week total', () => {
  const sales = (date, value) => ({ business_date: date, royalty_sales: value, sales_source_batch_id: 'sales-upload' });
  const openDays = new Set([0, 1, 2, 3, 4, 5, 6]);
  const otherDays = ['23', '24', '25', '27', '28', '29'].map(day => sales(`2026-11-${day}`, 1000));
  const priorWeek = ['16', '17', '18', '19', '20', '21', '22'].map(day => sales(`2026-11-${day}`, 900));
  priorWeek.push(sales('2026-11-19', 0)); // Keep genuine zero quarter-hours on open days.
  for (const holidayRows of [[], [sales('2026-11-26', 0)]]) {
    const result = unusableDemandDates([...priorWeek, ...otherDays, ...holidayRows], ['2026-11-16', '2026-11-23'], openDays, []);
    assert.deepEqual([...result.excludedDates], ['2026-11-26']);
    assert.deepEqual([...result.excludedWeekEnds], ['2026-11-29']);
  }
});

test('weeks with no sales file remain available unless a full-day closure is recorded', () => {
  const events = [
    { start_date: '2026-11-26', end_date: '2026-11-26', all_day: true, impact_mode: 'manual', sales_lift_percent: -100 },
    { start_date: '2026-11-27', end_date: '2026-11-27', all_day: false, start_time: '20:00', end_time: '23:00', impact_mode: 'manual', sales_lift_percent: -100 },
  ];
  const result = unusableDemandDates([], ['2026-11-16', '2026-11-23'], new Set([3, 4]), events);
  assert.deepEqual([...result.excludedDates], ['2026-11-26']);
  assert.deepEqual([...result.excludedWeekEnds], ['2026-11-29']);
});
