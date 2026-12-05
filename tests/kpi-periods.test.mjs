import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

function load(file, modules = {}, extraSource = '') {
  const options = {compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX},fileName:file};
  const context = {exports:{},require:id => modules[id]};
  vm.runInNewContext(ts.transpileModule(readFileSync(new URL(file,import.meta.url),'utf8') + extraSource,options).outputText,context);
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
  assert.equal(period.end,'2027-01-03');
  assert.equal(calendar.kpiPeriod('2026-12-28').label,'P13 · 2026');
  assert.equal(calendar.kpiPeriod('2027-01-04').label,'P1 · 2027');
  assert.equal(calendar.kpiPeriod('2026-11-02').label,'P12 · 2026');
  assert.equal(calendar.kpiPeriod('2027-03-01').label,'P3 · 2027');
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
  assert.equal(model.periodProgress(adt,rows.slice(0,1),undefined,24,1,4).needed,23);
  const progress = model.periodProgress(adt,rows,undefined,24,2,4);
  assert.ok(Math.abs(progress.needed-21.77027027)<1e-8);
  assert.equal(model.periodProgress(adt,rows,undefined,24,3,4).needed,null);
  assert.equal(model.periodProgress(adt,rows,undefined,24,3,4).complete,false);
  assert.equal(model.periodProgress(adt,rows,{avg_adt:23.95},24,4,4).actual,23.95);
  assert.equal(model.periodProgress(metric('sales'),[],{royalty_sales:120000},30000,4,4).actual,30000);
});

test('kickoff uses the official prior closeout and new commitment when available', () => {
  const result = model.kickoffComparison(metric('adt'),{avg_adt:25},{avg_adt:22},23,26,4);
  assert.equal(result.actual,25);
  assert.equal(result.target,23);
  assert.equal(result.source,'Prior period closeout');
  assert.equal(result.targetLabel,'New commitment');
  assert.equal(model.periodStatus(metric('adt'),result.actual,result.target).className,'miss');
  assert.equal(model.kickoffComparison(metric('sales'),{royalty_sales:120000},undefined,31000,29000,4).actual,30000);
});

test('kickoff can use the final week and prior commitments without inventing missing values', () => {
  const result = model.kickoffComparison(metric('extreme'),{extreme_order_percent:null},{extreme_order_percent:.053},null,5,4);
  assert.equal(result.actual,5.3);
  assert.equal(result.target,5);
  assert.equal(result.source,'Prior period final week');
  assert.equal(result.targetLabel,'Prior commitment');
  assert.equal(model.kickoffComparison(metric('adt'),undefined,undefined,null,null,4).actual,null);
});

test('the Area Focus baseline stays out of reported results and gives way to the first import', () => {
  const {scorecard} = load('../src/components/KPIPeriodCommitments.tsx',{
    '../lib/kpiPeriods':model,
    '../../supabase/functions/kpi-dashboard/goals':goals,
  },'\nexport {scorecard};');
  const period = calendar.kpiPeriod('2026-11-30');
  const stores = [{id:'s',name:'Example'}];
  const commitment = {store_id:'s',confirmed_at:'2026-11-30',goals:{adt:23}};
  const data = {
    weekly:[],official:[],suggestions:[],goals:[commitment],
    prior:{goals:[],weekly:[],official:[{store_id:'s',metrics:{avg_adt:27}}]},
  };
  const adt = score => score.rows[0].metrics.find(item => item.metric.key === 'adt');
  const kickoff = scorecard(data,stores,period,'latest',true);
  assert.equal(kickoff.kickoff,true);
  assert.equal(kickoff.through,'2026-11-29');
  assert.equal(adt(kickoff).actual,27);
  assert.equal(adt(scorecard(data,stores,period,'latest')).actual,null);
  data.weekly = [{store_id:'s',week_end:'2026-12-06',metrics:{avg_adt:22,order_count:900}}];
  const inPeriod = scorecard(data,stores,period,'latest',true);
  assert.equal(inPeriod.kickoff,false);
  assert.equal(adt(inPeriod).actual,22);
});

test('five-week periods include week five in the scorecard and fiscal rally without spilling into P1', () => {
  const p13 = calendar.kpiPeriod('2026-11-30');
  const p1 = calendar.kpiPeriod('2027-01-04');
  assert.equal(p13.weeks.join(','),'2026-12-06,2026-12-13,2026-12-20,2026-12-27,2027-01-03');
  assert.equal(calendar.findFiscalPeriod([p13,p1],'2027-01-03'),p13);
  assert.equal(calendar.findFiscalPeriod([p13,p1],'2027-01-04'),p1);
  const frames = calendar.fiscalPeriodFrames([p13,p1],[...p13.weeks,p1.weeks[0]]);
  assert.equal(frames[0].weeks.length,5);
  assert.equal(frames[1].weeks.length,1);
  const rows = Array.from({length:4},()=>({metrics:{royalty_sales:29000}}));
  assert.equal(model.periodProgress(metric('sales'),rows,undefined,30000,4,5).needed,34000);
  assert.equal(model.periodProgress(metric('sales'),[...rows,{metrics:{royalty_sales:34000}}],undefined,30000,5,5).actual,30000);
  assert.equal(model.periodProgress(metric('sales'),[],{royalty_sales:150000},30000,5,5).actual,30000);
  assert.equal(model.kickoffComparison(metric('sales'),{royalty_sales:150000},undefined,31000,29000,5).actual,30000);
});

test('official closeout requires the full five-week date range and opens on January 4', () => {
  const p13 = { fiscal_year: 2026, period_number: 13, period_start: '2026-11-30', period_end: '2027-01-03' };
  assert.match(calendar.validateFiscalReportRange(p13,'2026-11-30','2026-12-27','2027-01-04'),/through 2027-01-03/);
  assert.match(calendar.validateFiscalReportRange(p13,'2026-11-30','2027-01-03','2027-01-03'),/after the period has ended/);
  assert.equal(calendar.validateFiscalReportRange(p13,'2026-11-30','2027-01-03','2027-01-04'),null);
});
