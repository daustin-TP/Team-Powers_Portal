import { Fragment, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { supabase } from '../lib/supabase';
import type { Profile } from '../types';
import { addDays } from '../../supabase/functions/kpi-dashboard/goals';
import { companyToday, findFiscalPeriod, type FiscalPeriod } from '../../supabase/functions/kpi-dashboard/period-calendar';
import { FiscalCalendarStatus, useFiscalCalendar } from '../lib/fiscalCalendar';
import { cost, formatPeriodValue as format, kickoffComparison, miss, periodMetrics, periodProgress, periodPrompts, periodStatus, service, tolerance, valueOf } from '../lib/kpiPeriods';
import type { PeriodAction, PeriodGoal, PeriodGroup, PeriodKey, PeriodMetric, PeriodStore, Values, WeeklyRow } from '../lib/kpiPeriods';
import './kpi-period.css';

type Suggestion = {store_id:string; metric:PeriodKey; suggested:number; baseline:number; trend:number};
type Official = {store_id:string; metrics:Record<string,unknown>};
type Visit = {id:string; store_id:string|null; visit_date:string; start_time:string; purpose:string};
type PeriodResults = {goals:PeriodGoal[]; weekly:WeeklyRow[]; official:Official[]};
type PeriodData = PeriodResults & {suggestions:Suggestion[]; actions:PeriodAction[]; prior:PeriodResults};
const emptyResults:PeriodResults = {goals:[],weekly:[],official:[]};
const emptyData:PeriodData = {...emptyResults,suggestions:[],actions:[],prior:emptyResults};
const shortDate = (value:string) => new Date(value+'T12:00:00Z').toLocaleDateString('en-US',{month:'short',day:'numeric',timeZone:'UTC'});
const storeName = (store:PeriodStore) => store.store_number ? `${store.name} · ${store.store_number}` : store.name;
const metricByKey = (key:PeriodKey) => periodMetrics.find(metric => metric.key === key)!;

function usePeriodData(period:FiscalPeriod, prior:FiscalPeriod | undefined, ids:string, supervisor?:string, carryOpen = false) {
  const {start,end} = period;
  const priorStart = prior?.start ?? '';
  const priorEnd = prior?.end ?? addDays(start,-1);
  const [state,setState] = useState({data:emptyData,loading:true,error:''});
  const [revision,refresh] = useState(0);
  const key = [start,end,priorStart,ids,supervisor].join('|');
  const [loadedKey,setLoadedKey] = useState('');
  useEffect(() => {
    let active = true;
    const client = supabase;
    if (!client || !ids) {
      setState({data:emptyData,loading:false,error:''});
      setLoadedKey(key);
      return;
    }
    const storeIds = ids.split(',');
    const periods = supervisor && priorStart ? [start,priorStart] : [start];
    setState({data:emptyData,loading:true,error:''});
    const actionQuery = supervisor ? client.from('kpi_period_actions')
      .select('id,period_start,store_id,supervisor_id,metric,note,outcome,schedule_id,version,baseline,goal,result_through')
      .eq('supervisor_id',supervisor).in('store_id',storeIds).order('created_at') : null;
    const actions = actionQuery ? carryOpen ? actionQuery.or(`period_start.eq.${start},and(period_start.lt.${start},outcome.eq.)`) : actionQuery.eq('period_start',start) : Promise.resolve({data:[],error:null});
    void Promise.all([
      client.from('kpi_period_goals').select('period_start,store_id,goals,original_goals,suggested,confirmed_at,version,history').in('period_start',periods).in('store_id',storeIds),
      client.from('kpi_weekly_results').select('store_id,week_end,metrics').gte('week_end',supervisor ? priorEnd : start).lte('week_end',end).in('store_id',storeIds).order('week_end'),
      client.from('kpi_period_results').select('period_start,store_id,metrics').in('period_start',periods).in('store_id',storeIds),
      client.rpc('kpi_period_suggestions',{period:start,store_ids:storeIds}),
      actions,
    ]).then(([goals,weekly,official,suggestions,fieldActions]) => {
      if (!active) return;
      const error = [goals,weekly,official,suggestions,fieldActions].find(result => result.error)?.error;
      setState(error ? {data:emptyData,loading:false,error:error.message} : {
        loading:false,error:'',data:{
          goals:goals.data?.filter(row => row.period_start === start) ?? [],
          weekly:weekly.data?.filter(row => row.week_end >= start) ?? [],
          official:official.data?.filter(row => row.period_start === start) ?? [],
          suggestions:suggestions.data ?? [],actions:fieldActions.data ?? [],
          prior:{
            goals:goals.data?.filter(row => row.period_start === priorStart) ?? [],
            weekly:weekly.data?.filter(row => row.week_end === priorEnd) ?? [],
            official:official.data?.filter(row => row.period_start === priorStart) ?? [],
          },
        },
      });
      setLoadedKey(key);
    }).catch((error:Error) => { if (active) { setState({data:emptyData,loading:false,error:error.message}); setLoadedKey(key); } });
    return () => { active = false; };
  },[carryOpen,end,ids,key,priorEnd,priorStart,revision,start,supervisor]);
  return {...(key === loadedKey ? state : {data:emptyData,loading:true,error:''}),reload:() => refresh(value => value+1)};
}

function scorecard(data:PeriodData, stores:PeriodStore[], period:FiscalPeriod, view:string, allowKickoff = false, priorWeeks = 4) {
  const latest = data.weekly.reduce((through,row) => row.week_end > through ? row.week_end : through,'');
  const through = view === 'latest' || view === 'official' ? latest : view;
  const kickoff = allowKickoff && view !== 'official' && !data.official.length &&
    !data.weekly.some(row => row.week_end <= through && periodMetrics.some(metric => valueOf(metric,row.metrics) !== null)) &&
    (data.prior.official.length > 0 || data.prior.weekly.length > 0);
  const elapsed = period.weeks.filter(date => date <= through).length;
  const rows = stores.map(store => {
    const commitment = data.goals.find(row => row.store_id === store.id);
    const weekly = data.weekly.filter(row => row.store_id === store.id && row.week_end <= through);
    const officialView = view === 'official' || view === 'latest' && data.official.length > 0;
    const official = officialView ? data.official.find(row => row.store_id === store.id)?.metrics : undefined;
    const priorGoal = kickoff ? data.prior.goals.find(row => row.store_id === store.id && row.confirmed_at)?.goals : undefined;
    const priorOfficial = kickoff ? data.prior.official.find(row => row.store_id === store.id)?.metrics : undefined;
    const priorWeek = kickoff ? data.prior.weekly.find(row => row.store_id === store.id)?.metrics : undefined;
    const metrics = periodMetrics.map(metric => {
      const currentGoal = commitment?.confirmed_at ? commitment.goals[metric.key] : null;
      const baseline = kickoff ? kickoffComparison(metric,priorOfficial,priorWeek,currentGoal,priorGoal?.[metric.key],priorWeeks) : null;
      const target = baseline ? baseline.target : currentGoal;
      const suggestion = data.suggestions.find(row => row.store_id === store.id && row.metric === metric.key);
      const suggested = commitment?.suggested ? commitment.suggested[metric.key] : suggestion?.suggested;
      const progress = baseline ? {actual:baseline.actual,needed:null,complete:baseline.actual !== null} :
        periodProgress(metric,officialView && !official ? [] : weekly,official,target,elapsed,period.weeks.length);
      const last = weekly.find(row => row.week_end === through);
      const prior = weekly.find(row => row.week_end === addDays(through || period.weeks[0],-7));
      const latestActual = last ? valueOf(metric,last.metrics) : null;
      const previous = prior ? valueOf(metric,prior.metrics) : null;
      const distance = progress.actual != null && target != null && progress.complete ? Math.max(0,miss(metric,progress.actual,target)/tolerance(metric)) : null;
      return {metric,target,suggested,suggestion,latestActual,previous,distance,baseline,...progress,status:periodStatus(metric,progress.actual,target)};
    });
    const opportunities = [cost,service].map(group => metrics.filter(row => group.includes(row.metric)).sort((a,b) => (b.distance ?? -1)-(a.distance ?? -1)));
    const average = (group:typeof metrics) => group.reduce((sum,row) => sum+(row.distance ?? 0),0)/group.length;
    const score = metrics.every(row => row.distance !== null) ? (average(opportunities[0])+average(opportunities[1]))/2 : null;
    return {store,commitment,weekly,official,metrics,opportunities,score};
  });
  return {rows,through:kickoff ? addDays(period.start,-1) : through,kickoff};
}
type Scorecard = ReturnType<typeof scorecard>;
type ScoreRow = Scorecard['rows'][number];

function AreaSummary({rows,kickoff = false}: {rows: ScoreRow[];kickoff?:boolean}) {
  const ranked = rows.filter(row => row.score !== null).sort((a,b) => a.score!-b.score!);
  const edge = (score:number|undefined) => ranked.length >= 2 && score !== undefined
    ? ranked.filter(row => Math.abs(row.score!-score) < 1e-8).map(row => row.store.name).join(', ')
    : 'Awaiting comparable results';
  const lowerCommitments = ranked[0]?.metrics.filter(row => row.target != null && row.suggested != null && (!kickoff || row.baseline?.targetLabel === 'New commitment') && miss(row.metric,row.target,row.suggested) > tolerance(row.metric)).length;
  return <div className="period-callouts"><div><small>{kickoff ? 'Kickoff priority store' : 'Priority store'}</small><strong>{ranked.length >= 2 && ranked.at(-1)?.score === 0 ? 'All scored stores on goal' : edge(ranked.at(-1)?.score ?? undefined)}</strong></div><div><small>{kickoff ? 'Closest to goals at kickoff' : 'Top performer'}</small><strong>{edge(ranked[0]?.score ?? undefined)}</strong>{ranked.length >= 2 && Boolean(lowerCommitments) && <small>{lowerCommitments} of its commitments are less demanding than DASH suggested.</small>}</div></div>;
}

function KickoffNote({start}: {start:string}) {
  const {periods} = useFiscalCalendar();
  return <p><strong>Kickoff baseline · {findFiscalPeriod(periods,addDays(start,-1))?.label}</strong><small>Uses the prior closeout or final-week result. Prior goals are used until new commitments are confirmed.</small></p>;
}

function Opportunities({rows,onAssign}: {rows:ScoreRow[]; onAssign?:(row:ScoreRow,key:PeriodKey)=>void}) {
  return <div className="responsive-table"><table><thead><tr><th>Store</th><th>Cost opportunity</th><th>Service opportunity</th></tr></thead><tbody>
    {rows.map(row => <tr key={row.store.id}><th scope="row">{storeName(row.store)}</th>{row.opportunities.map((group,index) => {
      const first = group[0];
      return <td key={index}>{first.distance !== null && first.distance > 1e-8 ? <>
        <strong>{first.metric.label}</strong><small>{format(first.metric,first.actual)} against {format(first.metric,first.target)} {first.baseline?.targetLabel?.toLowerCase() ?? 'commitment'}</small>
        {first.baseline?.source && <small>{first.baseline.source}</small>}
        {onAssign && <button className="button secondary" onClick={() => onAssign(row,first.metric.key)}>Add note</button>}
      </> : <small>{group.every(item => item.distance !== null) ? 'On goal' : 'Awaiting results or commitments'}</small>}</td>;
    })}</tr>)}
  </tbody></table></div>;
}

const blank = (goals:Values) => Object.fromEntries(periodMetrics.map(metric => [metric.key,goals[metric.key]?.toString() ?? '']));
function GoalEditor({row,start,end,role,onSave}: {row:ScoreRow;start:string;end:string;role:Profile['role'];onSave:()=>void}) {
  const previous = row.commitment;
  const [draft,setDraft] = useState(() => blank(previous?.goals ?? Object.fromEntries(row.metrics.map(item => [item.metric.key,item.suggested]))));
  const [reason,setReason] = useState('');
  const [busy,setBusy] = useState(false);
  const [message,setMessage] = useState('');
  const leader = role === 'admin' || role === 'supervisor';
  const canEdit = !row.official && end >= companyToday() && (leader || !previous?.confirmed_at);
  const submit = async (event:FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!supabase || busy || !canEdit) return;
    const confirm = leader && (event.nativeEvent as SubmitEvent).submitter?.getAttribute('value') === 'confirm';
    const goals = Object.fromEntries(Object.entries(draft).filter(([,value]) => value.trim()).map(([key,value]) => [key,Number(value)]));
    if (!Object.keys(goals).length || (previous?.confirmed_at && !reason.trim())) {setMessage('Enter at least one goal and a reason for any revision.'); return;}
    setBusy(true); setMessage('');
    const payload = {goals, ...(confirm ? {confirmed_at:new Date().toISOString()} : {})};
    const table = supabase.from('kpi_period_goals');
    const {data,error} = previous
      ? await table.update({...payload,reason}).eq('period_start',start).eq('store_id',row.store.id).eq('version',previous.version).select('version').maybeSingle()
      : await table.insert({...payload,period_start:start,store_id:row.store.id}).select('version').single();
    setBusy(false);
    if (error || !data) setMessage(error?.message || 'This commitment changed in another session. Refresh before saving again.');
    else onSave();
  };
  return <details className="period-goal-editor"><summary>{previous?.confirmed_at ? canEdit ? 'Revise confirmed goals' : 'Confirmed goals' : canEdit ? 'Set period goals' : 'Period goals'}</summary>
    {canEdit ? <form onSubmit={submit} className="period-form">
      <div className="period-goal-fields">{periodMetrics.map(metric => <label key={metric.key}>{metric.label} {metric.format === 'minutes' ? '(decimal minutes)' : metric.key === 'sales' ? 'per week' : ''}<input type="number" step="any" min={metric.key === 'food' ? -100 : 0} value={draft[metric.key]} onChange={e => setDraft({...draft,[metric.key]:e.target.value})}/></label>)}</div>
      {previous?.confirmed_at && <label>Reason for revision<input value={reason} required maxLength={1200} onChange={e => setReason(e.target.value)}/></label>}
      <div className="button-row"><button className="button secondary" disabled={busy}>{previous?.confirmed_at ? 'Save revision' : 'Save draft'}</button>{leader && !previous?.confirmed_at && <button type="submit" value="confirm" className="button primary" disabled={busy}>Confirm commitments</button>}</div>
      {message && <p role="alert">{message}</p>}
    </form> : <p>{previous?.confirmed_at ? 'Confirmed commitments are locked for this view.' : 'No confirmed commitments.'}</p>}
    {!!previous?.history.length && <div className="period-form"><h4>Goal revision history</h4>{previous.history.map((revision,index) => <div key={index}><strong>{revision.actor} · {new Date(revision.at).toLocaleString('en-US',{timeZone:'America/Chicago'})} CT</strong><p>{revision.reason}</p>{periodMetrics.filter(metric => revision.before[metric.key] !== revision.after[metric.key]).map(metric => <small key={metric.key}>{metric.label} {format(metric,revision.before[metric.key])} → {format(metric,revision.after[metric.key])}</small>)}</div>)}</div>}
  </details>;
}

function MetricDetail({row,index,period}: {row:ScoreRow;index:number;period:FiscalPeriod}) {
  const item = row.metrics[index];
  const {metric,status,actual,target,suggested,suggestion,needed} = item;
  const original = row.commitment?.original_goals?.[metric.key];
  const loose = target != null && suggested != null && miss(metric,target,suggested) > tolerance(metric)+1e-8;
  return <section className="period-detail"><div className="period-heading"><h3>{storeName(row.store)} · {metric.label}{metric.key === 'sales' ? ' per week' : ''}</h3><span className={`kpi-status ${status.className}`}>{status.label}</span></div>
    <div className="period-detail-grid">
      <div><small>Commitment</small><b>{format(metric,target)}</b>{original != null && original !== target && <small>Original {format(metric,original)} · {periodStatus(metric,actual,original).label}</small>}</div>
      <div><small>DASH suggested goal</small><b>{format(metric,suggested)}</b>{loose && <small className="period-flag">Less demanding than DASH suggested</small>}{suggestion && <small>{row.commitment?.confirmed_at ? 'Pre-period' : 'Recent'} baseline {format(metric,suggestion.baseline)} · {suggestion.trend > 0 ? 'Rising' : suggestion.trend < 0 ? 'Falling' : 'Steady'}</small>}</div>
      <div><small>{row.official ? 'Official result' : 'Period to date · estimated'}</small><b>{format(metric,actual)}</b>{!item.complete && actual !== null && <small>Some results are missing</small>}</div>
      <div><small>Needed over remaining weeks</small><b>{needed === null ? '—' : needed < 0 && metric.lower && metric.key !== 'food' ? 'Out of reach at this volume' : `${format(metric,metric.lower ? needed : Math.max(0,needed))} or ${metric.lower ? 'lower' : 'higher'}`}</b>{needed !== null && <small>Estimated at similar volume</small>}</div>
    </div>
    <div className="period-week-values">{period.weeks.map((week,index) => { const entry = row.weekly.find(item => item.week_end === week); return <div key={week}><small>W{index+1} · {shortDate(week)}</small><b>{format(metric,entry ? valueOf(metric,entry.metrics) : null)}</b></div>;})}</div>
  </section>;
}

type CommitmentProps = {profile:Profile;stores:PeriodStore[];groups:PeriodGroup[];assignedStores:string[]};

export default function KPIPeriodCommitments(props: CommitmentProps) {
  const {periods} = useFiscalCalendar();
  const current = findFiscalPeriod(periods,companyToday());
  if (!current) return <FiscalCalendarStatus />;
  return <PeriodCommitments {...props} periods={periods} current={current} />;
}

function PeriodCommitments({profile,stores,groups,assignedStores,periods,current}: CommitmentProps & {periods:readonly FiscalPeriod[];current:FiscalPeriod}) {
  const [selectedStart,setStart] = useState(current.start);
  const [view,setView] = useState('latest');
  const [groupId,setGroup] = useState('');
  const [selection,setSelection] = useState({id:'',index:0});
  const [assignment,setAssignment] = useState<{store:string;metric:PeriodKey;note:string}|null>(null);
  const [notice,setNotice] = useState('');
  const [assigning,setAssigning] = useState(false);
  const period = periods.find(item => item.start === selectedStart) ?? current;
  const start = period.start;
  const periodIndex = periods.indexOf(period);
  const prior = periods[periodIndex - 1];
  const selectedWeek = period.weeks.indexOf(view) + 1;
  const canSendNotes = profile.role === 'admin';
  const area = profile.role === 'supervisor' ? groups.find(group => group.id === profile.id) : groups.find(group => group.id === groupId);
  const scoped = stores.filter(store => profile.role === 'admin' ? !area || area.store_ids?.includes(store.id) : assignedStores.some(id => id === store.id || id === store.store_number));
  const state = usePeriodData(period,prior,scoped.map(store => store.id).join(','),area?.id);
  const {rows} = scorecard(state.data,scoped,period,view);
  const focus = area ? scorecard(state.data,scoped,period,view,true,prior?.weeks.length) : null;
  const selected = rows.find(row => row.store.id === selection.id) ?? rows[0];
  const changePeriod = (direction:number) => { setStart(periods[periodIndex + direction].start);setView('latest');setAssignment(null);setNotice(''); };
  const sendAction = async (event:FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!supabase || !area || !focus || !assignment || !assignment.note.trim() || assigning) return;
    setAssigning(true); setNotice('');
    const item = focus.rows.find(row => row.store.id === assignment.store)?.metrics.find(row => row.metric.key === assignment.metric);
    const {error} = await supabase.from('kpi_period_actions').insert({period_start:start,supervisor_id:area.id,store_id:assignment.store,metric:assignment.metric,note:assignment.note.trim(),baseline:item?.actual,goal:item?.target,result_through:focus.through || null});
    setAssigning(false);
    if (error) setNotice(error.code === '23505' ? 'This store already has a note for that metric this period.' : error.message);
    else {setAssignment(null);setNotice('Note sent to Area Focus.');state.reload();window.dispatchEvent(new Event('dashos:kpi-followup-changed'));}
  };
  return <section className="panel kpi-period">
    <div className="period-heading"><div><h2>Period Commitments</h2><p>{period.label} · {shortDate(start)}–{shortDate(period.end)} · {period.weeks.length} weeks</p></div>
      <div className="period-controls"><button className="button secondary" disabled={!prior} onClick={() => changePeriod(-1)} aria-label="Previous period">‹</button><button className="button secondary" disabled={periodIndex >= periods.length - 1} onClick={() => changePeriod(1)} aria-label="Next period">›</button>
      {profile.role === 'admin' && groups.length > 0 && <label>Area<select value={groupId} onChange={e => {setGroup(e.target.value);setAssignment(null);setNotice('');}}><option value="">Whole company</option>{groups.map(group => <option key={group.id} value={group.id}>{group.name}</option>)}</select></label>}
      <label>Results through<select value={view} onChange={e => {setView(e.target.value);setAssignment(null);}}><option value="latest">Latest available</option>{period.weeks.map((week,index) => <option key={week} value={week}>Week {index+1} · {shortDate(week)}</option>)}{state.data.official.length > 0 && <option value="official">Official period report</option>}</select></label>
      {(canSendNotes || area) && <a className="button secondary" href="#kpi-period-area-focus">Area Focus ↓</a>}</div>
    </div>
    {state.loading ? <p>Loading period results…</p> : state.error ? <p role="alert">{state.error}</p> : !selected ? <p>No assigned stores are available for this view.</p> : <>
      <div className="period-heading"><small>{selectedWeek ? `Week ${selectedWeek} actuals against period commitments` : 'Period result against commitment'} · Change from the prior week</small><div className="period-controls"><span className="kpi-status hit">On goal</span><span className="kpi-status close">Close</span><span className="kpi-status miss">Off goal</span></div></div>
      <div className="responsive-table period-matrix"><table><thead><tr><th rowSpan={2}>Store</th><th colSpan={cost.length}>Cost</th><th colSpan={service.length}>Service</th></tr><tr>{periodMetrics.map(metric => <th key={metric.key}>{metric.label}</th>)}</tr></thead><tbody>
      {rows.map(row => {
        const expanded = selection.id === row.store.id;
        const detailId = `period-detail-${row.store.id}`;
        return <Fragment key={row.store.id}>
          <tr><th scope="row">{storeName(row.store)}<small>{row.official ? 'Official report' : row.commitment?.confirmed_at ? 'Confirmed' : row.commitment ? 'Draft goals' : 'Goals pending'}</small></th>{row.metrics.map((item,index) => {
            const {metric,latestActual,previous} = item;
            const displayed = selectedWeek ? latestActual : item.actual;
            const status = selectedWeek ? periodStatus(metric,displayed,item.target) : item.status;
            const estimate = selectedWeek && item.actual !== null ? format(metric,item.actual) : null;
            const delta = latestActual !== null && previous !== null ? latestActual - previous : null;
            const active = expanded && selection.index === index;
            let movement = status.label;
            if (!row.official && delta !== null) {
              const magnitude = metric.format === 'percent' ? `${Math.abs(delta).toFixed(2)} pp` : format(metric,Math.abs(delta));
              const better = metric.lower ? delta < 0 : delta > 0;
              movement = Math.abs(delta) < 1e-8 ? 'Steady' : `${delta > 0 ? '↑' : '↓'} ${magnitude} ${better ? 'better' : 'worse'}`;
            }
            return <td key={metric.key}><button type="button" className={`period-cell ${status.className}`} aria-expanded={active} aria-controls={active ? detailId : undefined} aria-label={`${row.store.name} ${metric.label}, ${format(metric,displayed)}, goal ${format(metric,item.target)}, ${status.label}${movement !== status.label ? `, ${movement}` : ''}${estimate ? `, period estimate ${estimate}` : ''}`} onClick={() => setSelection({id:active ? '' : row.store.id,index})}>
              <strong>{format(metric,displayed)}</strong><small>Goal {format(metric,item.target)}</small><small>{movement}</small>{estimate && <small>Period est. {estimate}</small>}
            </button></td>;
          })}</tr>
          {expanded && <tr><td colSpan={periodMetrics.length+1}><div className="period-inline-details" id={detailId}>
            <MetricDetail row={row} index={selection.index} period={period}/>
            <GoalEditor key={`${start}:${row.commitment?.version ?? 0}`} row={row} role={profile.role} start={start} end={period.end} onSave={() => {setNotice('Period commitments saved.');state.reload();}}/>
          </div></td></tr>}
        </Fragment>;
      })}</tbody></table></div>
    </>}
    {(canSendNotes || area) && <section className="period-area-section" id="kpi-period-area-focus">
      <div className="period-heading"><h3>Area Focus{area ? ` · ${area.name}` : ''}</h3>
        {canSendNotes && !area && <label>Area Supervisor<select value="" onChange={e => {setGroup(e.target.value);setNotice('');}}><option value="">Choose a supervisor</option>{groups.map(group => <option key={group.id} value={group.id}>{group.name}</option>)}</select></label>}
      </div>
      {!area ? <p>Choose an Area Supervisor to see store opportunities and add notes.</p> : state.loading ? <small>Loading area focus…</small> : !state.error && focus && selected && <>
        {focus.kickoff && <KickoffNote start={start}/>}
        <AreaSummary rows={focus.rows} kickoff={focus.kickoff}/>
        <Opportunities rows={focus.rows} onAssign={canSendNotes ? (row,metric) => setAssignment({store:row.store.id,metric,note:periodPrompts[metric]}) : undefined}/>
        {canSendNotes && !assignment && <div><button className="button secondary" onClick={() => setAssignment({store:selected.store.id,metric:selected.metrics[selection.index].metric.key,note:''})}>Add note for {selected.store.name} · {selected.metrics[selection.index].metric.label}</button></div>}
        {assignment && <form className="period-form" onSubmit={sendAction}><label>Note for {rows.find(row => row.store.id === assignment.store)?.store.name} · {metricByKey(assignment.metric).label}<textarea autoFocus value={assignment.note} onChange={e => setAssignment({...assignment,note:e.target.value})} maxLength={1200} required /></label><div className="button-row"><button className="button primary" disabled={assigning}>Send note to Area Focus</button><button className="button secondary" type="button" onClick={() => setAssignment(null)}>Cancel</button></div></form>}
        {!!state.data.actions.length && <div className="period-area-section">
          <h4>Notes for this area</h4>
          {state.data.actions.map(action => <div className="period-field-action" key={action.id}>
            <div><strong>{stores.find(store => store.id === action.store_id)?.name ?? 'Assigned store'} · {metricByKey(action.metric).label}</strong> · {action.outcome.trim() ? 'Action taken' : 'Awaiting action'}</div>
            <p>{action.note}</p>
            {action.outcome.trim() && <p><strong>What was done</strong> {action.outcome}</p>}
          </div>)}
        </div>}
      </>}
    </section>}
    {notice && <p role="status">{notice}</p>}
  </section>;
}

function ActionFollowup({action,visits,metric,store,latest,reload}: {action:PeriodAction;visits:Visit[];metric:PeriodMetric;store:string;latest:WeeklyRow|undefined;reload:()=>void}) {
  const {periods} = useFiscalCalendar();
  const completed = Boolean(action.outcome.trim());
  const [taken,setTaken] = useState(completed);
  const [outcome,setOutcome] = useState(action.outcome);
  const [visit,setVisit] = useState(action.schedule_id ?? '');
  const [message,setMessage] = useState('');
  const [busy,setBusy] = useState(false);
  const visitChanged = visit !== (action.schedule_id ?? '');
  return <div className="period-field-action"><div><strong>{store} · {metric.label}</strong> · {completed ? 'Action taken' : 'Awaiting action'} · {findFiscalPeriod(periods,action.period_start)?.label}</div>
    <p>{action.note}</p>
    {latest && <small>At assignment {format(metric,action.baseline)} · Week ending {shortDate(latest.week_end)} {format(metric,valueOf(metric,latest.metrics))}</small>}
    <form className="period-form" onSubmit={async event => {
      event.preventDefault();
      if (!supabase || busy) return;
      if (taken && !outcome.trim()) {setMessage('Add a brief note about what you did.');return;}
      if (!taken && !visitChanged) return;
      setBusy(true);setMessage('');
      const result = await supabase.from('kpi_period_actions').update({outcome:taken ? outcome.trim() : action.outcome,schedule_id:visit || null}).eq('id',action.id).eq('version',action.version).select('version').maybeSingle();
      setBusy(false);
      if (result.error || !result.data) setMessage(result.error?.message || 'This action changed. Refresh before saving.');
      else {reload();window.dispatchEvent(new Event('dashos:kpi-followup-changed'));}
    }}>
      <label className="period-action-check"><input type="checkbox" checked={taken} disabled={busy || completed} onChange={e => setTaken(e.target.checked)}/> Action taken</label>
      {taken && <label>What did you do?<textarea rows={2} value={outcome} maxLength={1200} onChange={e => setOutcome(e.target.value)} required /></label>}
      {(visits.length > 0 || action.schedule_id) && <details><summary>Optional visit link</summary><label>Planned visit<select value={visit} onChange={e => setVisit(e.target.value)}><option value="">No visit linked</option>{visit && !visits.some(item => item.id === visit) && <option value={visit}>Previously linked visit</option>}{visits.map(item => <option key={item.id} value={item.id}>{shortDate(item.visit_date)} · {item.start_time.slice(0,5)} · {item.purpose}</option>)}</select></label></details>}
      {(taken || visitChanged) && <button className="button secondary" disabled={busy || (completed && outcome.trim() === action.outcome && !visitChanged)}>{taken ? 'Save response' : 'Save visit link'}</button>}
      {message && <p role="alert">{message}</p>}
    </form>
  </div>;
}

type FocusProps = {supervisor:string;weekStart:string;stores:PeriodStore[];visits:Visit[]};

export function KPIPeriodAreaFocus(props: FocusProps) {
  const {periods} = useFiscalCalendar();
  const period = findFiscalPeriod(periods,props.weekStart);
  if (!period) return <FiscalCalendarStatus />;
  const prior = periods[periods.indexOf(period) - 1];
  return <PeriodAreaFocus {...props} period={period} prior={prior} />;
}

function PeriodAreaFocus({supervisor,stores,visits,period,prior}: FocusProps & {period:FiscalPeriod;prior:FiscalPeriod|undefined}) {
  const today = companyToday();
  const state = usePeriodData(period,prior,stores.map(store => store.id).join(','),supervisor,today >= period.start && today <= period.end);
  const {rows,kickoff} = scorecard(state.data,stores,period,'latest',true,prior?.weeks.length);
  return <article className="panel regional-area-focus kpi-period"><header><div><span>Area focus</span><strong>{period.label} · {shortDate(period.start)}–{shortDate(period.end)}</strong></div></header>
    {state.loading ? <small>Loading period focus…</small> : state.error ? <p role="alert">{state.error}</p> : <>
      {kickoff && <KickoffNote start={period.start}/>}
      <AreaSummary rows={rows} kickoff={kickoff}/>
      {state.data.actions.length ? state.data.actions.map(action => <ActionFollowup key={action.id+':'+action.version} action={action} metric={metricByKey(action.metric)} store={stores.find(store => store.id === action.store_id)?.name ?? 'Assigned store'} visits={visits.filter(visit => visit.store_id === action.store_id)} latest={state.data.weekly.filter(row => row.store_id === action.store_id && row.week_end > (action.result_through ?? '')).at(-1)} reload={state.reload}/>) : <small>No field actions assigned for this period.</small>}
      <details><summary>Store opportunities</summary><Opportunities rows={rows}/></details>
    </>}
  </article>;
}
