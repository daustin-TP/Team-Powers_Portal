import { numberValue, rankingMetrics } from '../../supabase/functions/kpi-dashboard/analytics';
export { currentKpiPeriod, kpiPeriod } from '../../supabase/functions/kpi-dashboard/period-calendar';

const bands = { sales:500, labor:0.3, food:0.2, splh:1, load:0.5, adt:0.5, extreme:0.3 };
const existing = rankingMetrics.filter(metric => metric.key !== 'pcya');
export const periodMetrics = [...existing, {key:'extreme', label:'Extreme %', source:'extreme_order_percent', lower:true, format:'percent'} as const];
export type PeriodMetric = typeof periodMetrics[number];
export type PeriodKey = PeriodMetric['key'];
export type Values = Partial<Record<PeriodKey, number | null>>;
export type PeriodStore = {id:string; name:string; store_number:string | null};
export type PeriodGroup = {id:string; name:string; store_ids?:string[]};
export type WeeklyRow = {store_id:string; week_end:string; metrics:Record<string, unknown>};
export type PeriodGoal = {store_id:string; goals:Values; original_goals:Values|null; suggested:Values|null; confirmed_at:string|null; version:number; history:{at:string; actor:string; reason:string; before:Values; after:Values}[]};
export type PeriodAction = {id:string; period_start:string; store_id:string; supervisor_id:string; metric:PeriodKey; note:string; outcome:string; schedule_id:string|null; version:number; baseline:number|null; goal:number|null; result_through:string|null};
export const cost = periodMetrics.filter(metric => ['sales','labor','food','splh'].includes(metric.key));
export const service = periodMetrics.filter(metric => !cost.includes(metric));
export const tolerance = (metric:PeriodMetric) => bands[metric.key];
export const miss = (metric:PeriodMetric, result:number, goal:number) => metric.lower ? result-goal : goal-result;

export function valueOf(metric:PeriodMetric, row:Record<string,unknown>) {
  const raw = row[metric.source];
  const number = numberValue(raw);
  if (number === null) return null;
  return metric.format === 'percent' && !(typeof raw === 'string' && raw.includes('%')) ? number * 100 : number;
}

export function formatPeriodValue(metric:PeriodMetric, value:number|null|undefined) {
  if (value == null) return '—';
  if (metric.format === 'percent') return value.toFixed(2) + '%';
  if (metric.format === 'currency') return new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',maximumFractionDigits:metric.key === 'sales' ? 0 : 2, minimumFractionDigits:metric.key === 'sales' ? 0 : 2}).format(value);
  const seconds = Math.round(value * 60);
  return Math.floor(seconds/60) + ':' + String(seconds % 60).padStart(2,'0');
}

export function periodStatus(metric:PeriodMetric, result:number|null, goal:number|null|undefined) {
  if (result === null || goal == null) return {label:result === null ? 'Awaiting data' : 'Goal pending', className:'pending'};
  const distance = miss(metric,result,goal);
  if (distance <= 1e-8) return {label:'On goal', className:'hit'};
  return distance <= tolerance(metric) + 1e-8 ? {label:'Close', className:'close'} : {label:'Off goal', className:'miss'};
}

export function periodProgress(metric:PeriodMetric, rows:WeeklyRow[], final:Record<string,unknown>|undefined, goal:number|null|undefined, elapsed:number) {
  const observations = rows.flatMap(({metrics}) => {
    const actual = valueOf(metric, metrics);
    if (actual === null) return [];
    const sales = numberValue(metrics.royalty_sales) ?? 0;
    let weight = 1;
    if (metric.key === 'labor' || metric.key === 'food') weight = sales;
    if (metric.key === 'splh') weight = actual > 0 ? sales/actual : 0;
    if (['adt','load','extreme'].includes(metric.key)) weight = numberValue(metrics.order_count) ?? 0;
    return [{actual, weight}];
  });
  const usableWeights = observations.every(item => item.weight > 0);
  const numerator = observations.reduce((sum,item) => sum + item.actual * (usableWeights ? item.weight : 1),0);
  const denominator = observations.reduce((sum,item) => sum + (usableWeights ? item.weight : 1),0);
  const current = denominator ? numerator/denominator : null;
  const officialResult = final ? valueOf(metric,final) : null;
  const actual = final ? metric.key === 'sales' && officialResult !== null ? officialResult / 4 : officialResult : current;
  let needed: number|null = null;
  if (!final && elapsed > 0 && elapsed < 4 && observations.length === elapsed && actual !== null && goal != null && miss(metric,actual,goal) > 1e-8) {
    const future = denominator/elapsed * (4-elapsed);
    needed = (goal*(denominator+future)-numerator)/future;
  }
  return {actual,needed,complete:Boolean(final) || (elapsed > 0 && observations.length === elapsed)};
}

export function kickoffComparison(metric:PeriodMetric, closeout:Record<string,unknown>|undefined, finalWeek:Record<string,unknown>|undefined, currentGoal:number|null|undefined, priorGoal:number|null|undefined) {
  const official = closeout ? periodProgress(metric,[],closeout,null,0).actual : null;
  const weekly = finalWeek ? valueOf(metric,finalWeek) : null;
  return {
    actual: official ?? weekly,
    target: currentGoal ?? priorGoal ?? null,
    source: official !== null ? 'Prior period closeout' : weekly !== null ? 'Prior period final week' : null,
    targetLabel: currentGoal != null ? 'New commitment' : priorGoal != null ? 'Prior commitment' : null,
  };
}

export const periodPrompts: Record<PeriodKey,string> = {
  sales:'Review sales drivers and agree on one local action.',
  labor:'Review staffing against demand during shoulder hours.',
  food:'Check portioning and inventory counts on the next visit.',
  splh:'Compare staffing and sales by hour to spot low-productivity intervals.',
  load:'Observe the makeline during rush and identify the longest handoff.',
  adt:'Observe dispatch during rush and record where orders are waiting.',
  extreme:'Review extreme orders for recurring times or handoff delays.',
};
