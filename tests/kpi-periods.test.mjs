import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

function load(file, modules = {}) {
  const options = {compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}};
  const context = {exports:{},require:id => modules[id]};
  vm.runInNewContext(ts.transpileModule(readFileSync(new URL(file,import.meta.url),'utf8'),options).outputText,context);
  return context.exports;
}

const analytics = load('../supabase/functions/kpi-dashboard/analytics.ts');
const goals = load('../supabase/functions/kpi-dashboard/goals.ts',{'./analytics.ts':analytics});
const calendar = load('../supabase/functions/kpi-dashboard/period-calendar.ts',{'./goals.ts':goals});
const model = load('../src/lib/kpiPeriods.ts',{
  '../../supabase/functions/kpi-dashboard/analytics':analytics,
  '../../supabase/functions/kpi-dashboard/period-calendar':calendar,
});
const metric = key => model.periodMetrics.find(item => item.key === key);

test('period boundaries use the P13 anchor across years and daylight changes', () => {
  const period = calendar.kpiPeriod('2026-11-30');
  assert.equal(period.label,'P13 · 2026');
  assert.equal(period.end,'2026-12-27');
  assert.equal(calendar.kpiPeriod('2026-12-28').label,'P1 · 2027');
  assert.equal(calendar.kpiPeriod('2026-11-02').label,'P12 · 2026');
  assert.equal(calendar.kpiPeriod('2027-02-22').label,'P3 · 2027');
});

test('period comparison respects metric direction and percentage point boundaries', () => {
  for (const key of ['sales','splh']) assert.equal(model.periodStatus(metric(key),90,85).className,'hit');
  for (const key of ['labor','food','load','adt','extreme']) assert.equal(model.periodStatus(metric(key),10,11).className,'hit');
  assert.equal(model.periodStatus(metric('extreme'),5.3,5).className,'close');
  assert.equal(model.periodStatus(metric('extreme'),5.31,5).className,'miss');
  assert.equal(model.valueOf(metric('extreme'),{extreme_order_percent:.053}),5.3);
  assert.equal(model.valueOf(metric('extreme'),{extreme_order_percent:'5.3%'}),5.3);
});

test('needed result changes with weekly volume and stays unavailable for missing weeks', () => {
  const adt = metric('adt');
  const rows = [{metrics:{avg_adt:27,order_count:900}},{metrics:{avg_adt:25.5,order_count:950}}];
  assert.equal(model.periodProgress(adt,rows.slice(0,1),undefined,24,1).needed,23);
  const progress = model.periodProgress(adt,rows,undefined,24,2);
  assert.ok(Math.abs(progress.needed-21.77027027)<1e-8);
  assert.equal(model.periodProgress(adt,rows,undefined,24,3).needed,null);
  assert.equal(model.periodProgress(adt,rows,undefined,24,3).complete,false);
  assert.equal(model.periodProgress(adt,rows,{avg_adt:23.95},24,4).actual,23.95);
  assert.equal(model.periodProgress(metric('sales'),[],{royalty_sales:120000},30000,4).actual,30000);
});
