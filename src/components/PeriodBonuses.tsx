import { useEffect, useRef, useState, type FormEvent } from "react";
import { supabase } from "../lib/supabase";
import { FiscalCalendarStatus, useFiscalCalendar } from "../lib/fiscalCalendar";
import { companyToday, type FiscalPeriod } from "../../supabase/functions/kpi-dashboard/period-calendar";
import type { Profile } from "../types";
import "./PeriodBonuses.css";

const fields = [
  ["awus", "AWUS ($)"], ["food", "Food variance (%)"], ["labor", "Labor (%)"],
  ["load", "Load (minutes)"], ["adt", "eADT (minutes)"], ["extreme", "Extreme (%)"],
  ["cash", "Cash over / short ($)"], ["cares", "Customer Cares (count)"],
] as const;
type Field = typeof fields[number][0];
type Metric = Exclude<Field, "awus" | "cash" | "cares">;
type StoreMetric = Exclude<Metric, "food">;
type Inputs = Partial<Record<Field, number>>;
type Threshold = { exceeds: number; meets: number; penalty: number };
type Goals = Partial<Record<Metric, Threshold>>;
type Suggestion = Partial<Record<Metric, { exceeds: number; start: string; end: string }>>;
type Estimate = { pool: number | null; gm: number | null; am: number | null; supervisor?: number | null; complete: boolean; impact: Partial<Record<Field, number | null>> };
type Frame = { base: Inputs; inputs: Inputs; estimate: Estimate };
type Week = Frame & { end: string; editable: boolean };
type Store = Frame & {
  id: string; number: string; name: string; version: number; weeks: Week[]; goals: Goals;
  official: boolean; finalized_at: string | null; suggestion?: Suggestion; dismissed?: Suggestion;
  suggested_goals?: Goals; history?: { at: string; action: string }[];
};
type Rules = Record<string, number>;
type Data = { stores: Store[]; areas: { id: string; name: string; stores: string[] }[]; closed: boolean; rules?: Rules; can_approve?: boolean };
type Action = (name: string, store: Store | null, values?: object, week?: string) => Promise<void>;
const ruleFields = {
  pool: "Sales funding (%)", gm: "GM share (%)", supervisor: "Area Supervisor share (%)", food: "Food variance weight (%)", labor: "Labor weight (%)",
  load: "Load weight (%)", adt: "eADT weight (%)", extreme: "Extreme weight (%)",
  cares_free: "Customer Cares before penalty", cares_fee: "Penalty per additional Customer Care ($)",
};
const foodGoalFields = {
  food_exceeds: "Exceeds (%)", food_meets: "Meets (%)", food_penalty: "Penalty (%)",
};
const metricFields = fields.filter((field): field is Extract<typeof fields[number], readonly [StoreMetric, string]> =>
  field[0] !== "awus" && field[0] !== "cash" && field[0] !== "cares" && field[0] !== "food");
const meetsGaps: Record<StoreMetric, number> = { labor:2, load:1, adt:2, extreme:1 };
const dollars = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const shortDate = (date: string) => new Date(date.slice(0, 10) + "T12:00:00").toLocaleDateString("en-US", { month: "short", day: "numeric" });
const money = (value?: number | null) => value == null ? "—" : dollars.format(value);
const score = (value?: number | null) => value == null ? "—" : value.toFixed(2);
const hasProposal = (store: Store) => Boolean(Object.keys(store.suggestion ?? {}).length &&
  JSON.stringify(store.suggestion) !== JSON.stringify(store.dismissed));
const latestWeek = (store: Store) => [...store.weeks].reverse().find(week => Object.keys(week.inputs).length > 0);
const displayFrame = (store: Store) => store.official || store.finalized_at ? store : latestWeek(store) ?? store;
const status = (store: Store) => store.finalized_at ? "Finalized for payroll" : hasProposal(store) ? "Goal review pending" :
  !metricFields.every(([key]) => store.goals[key]) ? "Awaiting approved goals" : store.official ? "Period report received" : "Tracking weekly";

function csvCell(value: string | number) {
  const string = String(value);
  return '"' + (/^[=+@\-\t\r\n]/.test(string) ? "'" : "") + string.replace(/"/g, '""') + '"';
}

export default function PeriodBonuses({ profile }: { profile: Profile }) {
  const calendar = useFiscalCalendar();
  const today = companyToday();
  const admin = profile.role === "admin";
  const [chosen, setChosen] = useState("");
  const periods = calendar.periods.filter(period => period.start <= today).slice(-53).reverse();
  const nextPeriod = calendar.periods.find(period => period.start > today);
  const options = admin && nextPeriod ? [nextPeriod, ...periods] : periods;
  const period = options.find(item => item.start === chosen) ?? periods[0];
  const [loaded, setLoaded] = useState<{ period: string; value: Data }>();
  const [revision, setRevision] = useState(0);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const [area, setArea] = useState("");
  const [storeId, setStoreId] = useState("");
  const leadership = profile.role !== "manager";
  const periodStart = period?.start;
  const data = loaded?.period === periodStart ? loaded?.value : undefined;

  useEffect(() => {
    if (!periodStart || !supabase) return;
    let active = true;
    const client = supabase;
    async function read() {
      const result = await client.rpc("period_bonuses", { p_period: periodStart });
      if (!active) return;
      if (result.error) setError(result.error.message);
      else setLoaded({ period: periodStart!, value: result.data as Data });
      pending.current = false;
      setBusy(false);
    }
    void read();
    return () => { active = false; };
  }, [periodStart, revision]);

  const act: Action = async (name, store, values = {}, week) => {
    if (!supabase || !periodStart || pending.current) return;
    pending.current = true;
    setBusy(true);
    setError("");
    setMessage("");
    const { error: failure } = await supabase.rpc("period_bonuses", {
      p_period: periodStart, p_action: name, p_store: store?.id, p_week: week, p_version: store?.version, p_values: values,
    });
    if (failure) {
      if (failure.code === "PT409") setRevision(value => value + 1);
      setError(failure.message);
      pending.current = false;
      setBusy(false);
      return;
    }
    const notices: Record<string, string> = {
      save_week: "Weekly results saved.", save_period: "Period inputs saved.", approve_goals: "Period goals approved.",
      deny_goals: "Suggestion dismissed.", finalize: "Amounts finalized and ready for the payroll export.", save_rules: "Payout rules saved.",
    };
    setMessage(notices[name]);
    if (name === "approve_goals" || name === "deny_goals") window.dispatchEvent(new Event("dashos:bonus-goals-changed"));
    setRevision(value => value + 1);
  };

  const areaStores = data?.areas.find(item => item.id === area)?.stores;
  const visible = (data?.stores ?? []).filter(store => !areaStores || areaStores.includes(store.id));
  const store = visible.find(item => item.id === storeId) ?? (visible.length === 1 ? visible[0] : undefined);
  const finalized = (data?.stores ?? []).filter(item => item.finalized_at);
  const supervisor = profile.role === "supervisor";
  const areaWeek = supervisor && !data?.closed
    ? period?.weeks.filter(week => visible.some(item => item.weeks.some(frame => frame.end === week && Object.keys(frame.inputs).length))).at(-1)
    : undefined;
  const summaryFrame = (item: Store) => supervisor
    ? areaWeek ? item.weeks.find(week => week.end === areaWeek) : item.official || item.finalized_at ? item : undefined
    : displayFrame(item);
  const areaAmounts = supervisor ? visible.flatMap(item => {
    const amount = summaryFrame(item)?.estimate.supervisor;
    return amount == null ? [] : [Math.round(amount * 100)];
  }) : [];
  const areaFinal = visible.length > 0 && visible.every(item => item.finalized_at);
  const download = () => {
    if (!period) return;
    const rows = [["Fiscal period","Period start","Period end","Store number","Store","GM bonus","AM bonus","Area Supervisor bonus contribution"],
      ...finalized.map(item => [period.label,period.start,period.end,item.number,item.name,item.estimate.gm ?? 0,item.estimate.am ?? 0,item.estimate.supervisor ?? 0])];
    const url = URL.createObjectURL(new Blob([rows.map(row => row.map(csvCell).join(",")).join("\r\n")], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `DASH Bonuses ${period.year} P${period.number}.csv`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  if (!period) return <FiscalCalendarStatus />;
  return <section className="period-bonuses">
    <header className="bonuses-header">
      <div><h1>Period Bonuses</h1><p>{shortDate(period.start)}–{shortDate(period.end)} · {period.weeks.length} weeks</p></div>
      <div className="button-row">
        <label>Fiscal period<select value={period.start} disabled={busy} onChange={event => {
          setChosen(event.target.value); setStoreId(""); setError(""); setMessage("");
        }}>{options.map(item => <option value={item.start} key={item.start}>{item.label}</option>)}</select></label>
        {admin && data && <label>Area Supervisor<select value={area} disabled={busy} onChange={event => {
          setArea(event.target.value); setStoreId("");
        }}><option value="">Whole company</option>{data.areas.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>}
      </div>
    </header>
    {error && <div className="inline-message error" role="alert">{error} <button className="button secondary" onClick={() => { setError(""); setRevision(value => value + 1); }}>Reload</button></div>}
    {message && <p className="inline-message" role="status">{message}</p>}
    {!data && !error && <p role="status">Loading period bonuses…</p>}
    {data && !visible.length && <p>No stores are assigned for this view.</p>}
    {supervisor && visible.length > 0 && <section className="panel bonuses-panel bonuses-area-total" aria-label="Combined Area Supervisor bonus">
      <div><h2>{areaFinal ? "Finalized Area Supervisor bonus" : "Combined Area Supervisor bonus estimate"}</h2>
        <p>{areaWeek ? `Week ending ${shortDate(areaWeek)}` : "Full period"} · {areaAmounts.length} of {visible.length} assigned stores included</p></div>
      <strong>{money(areaAmounts.length ? areaAmounts.reduce((sum, amount) => sum + amount, 0) / 100 : null)}</strong>
    </section>}
    {data && !!visible.length && (admin || visible.length > 1) && <section className="panel bonuses-panel" aria-label="Store bonus summary">
      <div className="bonuses-heading"><div><h2>{areaStores ? "Area summary" : admin ? "Company summary" : "Assigned stores"}</h2>
        <p>{visible.filter(hasProposal).length > 0 && admin && `${visible.filter(hasProposal).length} stores with suggested goal changes · `}{visible.filter(item => item.finalized_at).length} of {visible.length} finalized</p></div>
        {admin && <button type="button" className="button secondary" disabled={!finalized.length || busy} onClick={download}>Export finalized bonuses</button>}
      </div>
      <div className="bonuses-scroll"><table>
        <thead><tr><th>Store</th><th>Results</th><th>Bonus pool</th><th>GM</th><th>AM</th>{leadership && <th>Area Supervisor</th>}<th>Status</th></tr></thead>
        <tbody>{visible.map(item => {
          const frame = summaryFrame(item);
          return <tr key={item.id} className={item.id === store?.id ? "bonuses-selected" : undefined}>
            <th scope="row"><button className="button secondary" disabled={busy} aria-pressed={item.id === store?.id} onClick={() => setStoreId(item.id)}>{item.name} · {item.number}</button></th>
            <td>{!frame || !Object.keys(frame.inputs).length ? "Awaiting results" : "end" in frame ? `Week ending ${shortDate((frame as Week).end)}` : "Full period"}</td>
            <td>{money(frame?.estimate.pool)}</td><td>{money(frame?.estimate.gm)}</td><td>{money(frame?.estimate.am)}</td>
            {leadership && <td>{money(frame?.estimate.supervisor)}</td>}<td>{status(item)}</td>
          </tr>;
        })}</tbody>
        {admin && visible.some(item => item.finalized_at) && <tfoot><tr><th scope="row" colSpan={3}>Finalized totals in this view</th>
          <td>{money(visible.reduce((sum,item) => sum + (item.finalized_at ? item.estimate.gm ?? 0 : 0),0))}</td>
          <td>{money(visible.reduce((sum,item) => sum + (item.finalized_at ? item.estimate.am ?? 0 : 0),0))}</td>
          <td>{money(visible.reduce((sum,item) => sum + (item.finalized_at ? item.estimate.supervisor ?? 0 : 0),0))}</td><td /></tr></tfoot>}
      </table></div>
    </section>}
    {data && store && <StoreBonus key={period.start + store.id} store={store} period={period} data={data} admin={admin} busy={busy} act={act} />}
    {admin && data?.rules && <RuleEditor key={period.start + JSON.stringify(data.rules)} rules={data.rules}
      canApprove={Boolean(data.can_approve)} busy={busy} act={act} />}
    {data?.can_approve && <PayrollHandoff key={period.start} period={period} finalized={finalized}
      closed={data.closed} awaitingCount={data.stores.length - finalized.length} />}
  </section>;
}

const payoutRoles = [["gm","GM"],["am","AM"],["supervisor","Area Supervisor"]] as const;
type PayoutRole = typeof payoutRoles[number][0];
type SupervisorRecipient =
  | { id: string; name: string; source: "assigned" | "fallback" }
  | { source: "missing" | "multiple"; id?: never; name?: never };
type PayrollStatus = {
  due: string; sent: { store_id: string; due: string; status: string; count: number }[];
  supervisor_recipients: Record<string,SupervisorRecipient>;
};

function PayrollHandoff({ period, finalized, closed, awaitingCount }: {
  period: FiscalPeriod; finalized: Store[]; closed: boolean; awaitingCount: number;
}) {
  const [state,setState] = useState<PayrollStatus>();
  const [payees,setPayees] = useState<Record<string,Partial<Record<PayoutRole,string|null>>>>({});
  const [error,setError] = useState("");
  const [busy,setBusy] = useState(false);
  const [notice,setNotice] = useState("");
  const [refresh,setRefresh] = useState(0);
  const pending = useRef(false);
  useEffect(() => {
    if (!supabase) return;
    let active = true;
    const client = supabase;
    void client.rpc("period_bonus_payroll",{ p_period:period.start }).then(({ data,error }) => {
      if (!active) return;
      if (error) setError(error.message);
      else setState(data as PayrollStatus);
    });
    return () => { active = false; };
  }, [period.start,refresh]);
  const ready = state ? finalized.filter(item => !state.sent.some(row => row.store_id === item.id)) : [];
  const change = (id: string, role: PayoutRole, value: string | null) =>
    setPayees(current => ({ ...current,[id]:{ ...current[id],[role]:value } }));
  const complete = ready.every(item => payoutRoles.every(([role]) =>
    (item.estimate[role] ?? 0) <= 0 || (role === "supervisor" ? Boolean(state?.supervisor_recipients[item.id]?.id)
      : payees[item.id]?.[role] === null || Boolean(payees[item.id]?.[role]?.trim()))));
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!supabase || !state || !closed || !ready.length || !complete || pending.current) return;
    if (!window.confirm(`Add finalized bonuses for ${ready.length} stores to Payroll due ${state.due}? They will be included when that payroll cycle is approved.`)) return;
    pending.current = true; setBusy(true); setError(""); setNotice("");
    const { data,error } = await supabase.rpc("period_bonus_payroll",{
      p_period:period.start,p_due:state.due,
      p_recipients:Object.fromEntries(ready.map(item => [item.id,{
        ...payees[item.id],supervisor:state.supervisor_recipients[item.id]?.id,
      }])),
    });
    if (error) {
      setError(error.message);
      if (error.code === "PT409") setRefresh(value => value+1);
    } else {
      setState(data as PayrollStatus);
      setNotice("Finalized bonuses were added to the Payroll review.");
    }
    pending.current = false; setBusy(false);
  };
  return <section className="panel bonuses-panel">
    <div className="bonuses-heading"><div><h2>Send finalized bonuses to Payroll</h2>
      {state && <p>{closed ? "Available payroll" : "Earliest payroll after close"} · Due {shortDate(state.due)}, {state.due.slice(0,4)}</p>}</div>
      {error && <button className="button secondary" type="button" onClick={() => {setError("");setRefresh(value=>value+1);}}>Refresh payroll status</button>}
    </div>
    {error && <p role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {Boolean(state?.sent.length) && <ul>{state?.sent.map(row => {
      const item = finalized.find(entry => entry.id === row.store_id);
      return <li key={row.store_id}>{item?.name ?? "Store"} · {row.count ? (row.status === "approved" ? "Payroll approved" : "In payroll review") : "No payouts"} · Due {shortDate(row.due)}, {row.due.slice(0,4)}</li>;
    })}</ul>}
    {awaitingCount > 0 && <p>{awaitingCount} stores are awaiting bonus finalization.</p>}
    {closed && ready.length > 0 && <form onSubmit={submit}>
      <p>Confirm the GM and AM payroll names. Choose No payout for a vacant manager role. DASH routes supervisor bonuses using store assignments and combines each recipient’s amounts under ADMIN.</p>
      <div className="bonuses-scroll"><table><thead><tr><th>Store</th>{payoutRoles.map(([role,label]) => <th key={role}>{label}</th>)}</tr></thead>
        <tbody>{ready.map(item => <tr key={item.id}><th scope="row">{item.name} · {item.number}</th>
          {payoutRoles.map(([role,label]) => {
            const amount = item.estimate[role];
            const skipped = payees[item.id]?.[role] === null;
            const recipient = state?.supervisor_recipients[item.id];
            return <td key={role}>{amount != null && amount > 0 ? <>
              <strong>{money(amount)}</strong>
              {role === "supervisor" ? <small>{recipient?.name
                ? recipient.name + (recipient.source === "fallback" ? " · Admin fallback" : "")
                : recipient?.source === "multiple" ? "Multiple supervisors assigned. Review Team Access." : "No supervisor assigned. Review Team Access."}</small>
                : <><input aria-label={`${item.name} ${label} payroll name`} placeholder="Payroll name" maxLength={160}
                  required={!skipped} disabled={skipped || busy} value={payees[item.id]?.[role] ?? ""}
                  onChange={event => change(item.id,role,event.target.value)} />
                <label className="bonus-no-payout"><input type="checkbox" checked={skipped} disabled={busy}
                  onChange={event => change(item.id,role,event.target.checked ? null : "")} /> No payout</label></>}
            </> : "—"}</td>;
          })}</tr>)}</tbody></table></div>
      <button className="button primary" type="submit" disabled={busy || !complete}>Add finalized bonuses to Payroll</button>
    </form>}
  </section>;
}


function StoreBonus({ store, period, data, admin, busy, act }: {
  store: Store; period: FiscalPeriod; data: Data; admin: boolean; busy: boolean; act: Action;
}) {
  const [choice, setChoice] = useState(store.official || data.closed ? "period" : latestWeek(store)?.end ?? period.weeks[0]);
  const week = store.weeks.find(item => item.end === choice);
  const frame = week ?? store;
  const editable = !store.finalized_at && (week?.editable ?? (admin && data.closed));
  const canFinalize = data.can_approve && data.closed && store.official && !store.finalized_at && store.estimate.complete;
  return <section className="panel bonuses-panel">
    <div className="bonuses-heading"><div><h2>{store.name} · {store.number}</h2><p>{status(store)}</p></div>
      <label>Results view<select value={choice} disabled={busy} onChange={event => setChoice(event.target.value)}>
        <option value="period">Full period</option>
        {store.weeks.map((item,index) => <option key={item.end} value={item.end}>Week {index+1} · Ends {shortDate(item.end)}</option>)}
      </select></label>
    </div>
    {admin && !store.finalized_at && <GoalReview key={store.version} store={store} busy={busy} act={act} canApprove={Boolean(data.can_approve)} />}
    <ResultEditor key={store.version + choice} frame={frame} goals={store.goals} editable={editable} busy={busy} fullPeriod={!week}
      periodStart={period.start} storeId={store.id}
      final={Boolean(store.finalized_at && !week)} official={!week && store.official}
      onSave={(inputs,note) => act(week ? "save_week" : "save_period",store,{ inputs,note },week?.end)} />
    {admin && !week && !store.finalized_at && <div className="bonuses-heading">
      <p>{!store.official ? "Import the official full-period report in Weekly Data Imports." :
        !store.estimate.complete ? "Approve the goals and confirm the period inputs before finalizing." : "Finalized amounts are included in the payroll export."}</p>
      {canFinalize && <button type="button" className="button primary" disabled={busy} onClick={() => {
        if (window.confirm(`Finalize ${store.name} for ${period.label}? The GM, AM, and Area Supervisor amounts will be locked for payroll.`))
          void act("finalize",store,{ inputs:store.inputs,rules:data.rules });
      }}>Finalize for payroll</button>}
    </div>}
    {admin && !!store.history?.length && <details className="bonuses-details"><summary>Review history</summary>
      <ul>{[...store.history].reverse().map((event,index) => <li key={index}>{new Date(event.at).toLocaleString("en-US",{timeZone:"America/Chicago"})} · {event.action.replace(/_/g," ")}</li>)}</ul>
    </details>}
  </section>;
}

function GoalReview({ store, busy, act, canApprove }: { store: Store; busy: boolean; act: Action; canApprove: boolean }) {
  const pending = hasProposal(store);
  const suggestion = store.suggestion ?? {};
  const [goals, setGoals] = useState<Record<string,string>>(() => Object.fromEntries(metricFields.map(([key]) => [
    key, String((pending ? suggestion[key]?.exceeds : undefined) ?? store.goals[key]?.exceeds ?? ""),
  ])));
  const [note, setNote] = useState("");
  const save = (event: FormEvent) => {
    event.preventDefault();
    if (!canApprove) return;
    void act("approve_goals",store,{ exceeds:Object.fromEntries(Object.entries(goals).map(([key,value]) => [key,Number(value)])),suggestion,note });
  };
  return <details className="bonuses-details" open={pending || undefined}>
    <summary>{pending ? "Suggested goal changes need review" : "Review or set period goals"}</summary>
    <p>Food variance uses company-wide thresholds from Admin payout settings.</p>
    <form onSubmit={save}>
      <div className="bonuses-scroll"><table><thead><tr><th>Metric</th><th>Current Exceeds / Meets</th><th>Best four weeks</th><th>Proposed Exceeds</th><th>Proposed Meets</th></tr></thead>
        <tbody>{metricFields.map(([key,label]) => <tr key={key}><th scope="row">{label}</th>
          <td>{score(store.goals[key]?.exceeds)} / {score(store.goals[key]?.meets)}</td>
          <td>{suggestion[key] ? `${shortDate(suggestion[key].start)}–${shortDate(suggestion[key].end)} · ${score(suggestion[key].exceeds)}` : "Insufficient data"}</td>
          <td><input aria-label={label + " proposed Exceeds"} required readOnly={!canApprove} step=".01" min={0} type="number" value={goals[key]} onChange={event => setGoals({ ...goals,[key]:event.target.value })} /></td>
          <td>{goals[key] === "" ? "—" : score(Number(goals[key])+meetsGaps[key])}</td></tr>)}</tbody>
      </table></div>
      {canApprove && <div className="bonuses-heading">
        <label>Review note (optional)<input value={note} maxLength={1200} onChange={event => setNote(event.target.value)} /></label>
        <div className="button-row">{pending && <button className="button secondary" type="button" disabled={busy} onClick={() => void act("deny_goals",store,{ suggestion })}>Deny suggestion</button>}
          <button className="button primary" disabled={busy}>Approve goals</button></div>
      </div>}
    </form>
  </details>;
}

function ResultEditor({ frame, goals, editable, busy, fullPeriod, final, official, periodStart, storeId, onSave }: {
  frame: Frame; goals: Goals; editable: boolean; busy: boolean; fullPeriod: boolean; final: boolean;
  official: boolean; periodStart: string; storeId: string; onSave: (inputs: Inputs,note: string) => Promise<void>;
}) {
  const [values,setValues] = useState<Record<string,string>>(() => Object.fromEntries(fields.map(([key]) => [key,String(frame.inputs[key] ?? "")])));
  const [note,setNote] = useState("");
  const [preview, setPreview] = useState<{ key: string; estimate?: Estimate }>();
  const changed = fields.some(([key]) => values[key] !== String(frame.inputs[key] ?? ""));
  const payload = JSON.stringify(Object.fromEntries(fields.flatMap(([key]) => {
    const value = Number(values[key]);
    return values[key] !== "" && Number.isFinite(value) ? [[key, value]] : [];
  })));
  useEffect(() => {
    if (!changed || !editable || !supabase) return;
    const client = supabase;
    let active = true;
    const timer = setTimeout(async () => {
      const result = await client.rpc("period_bonuses", {
        p_action:"preview",p_period:periodStart,p_store:storeId,p_values:{ inputs:JSON.parse(payload) },
      });
      if (active) setPreview({ key:payload, estimate:result.error ? undefined : result.data as Estimate });
    }, 250);
    return () => { active = false; clearTimeout(timer); };
  }, [changed, editable, payload, periodStart, storeId, frame.estimate]);
  const currentPreview = changed && preview?.key === payload ? preview : undefined;
  const estimate = changed ? currentPreview?.estimate : frame.estimate;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const edits: Inputs = {};
    for (const [key] of fields) {
      if (values[key] !== "" && Number(values[key]) !== frame.base[key]) edits[key] = Number(values[key]);
    }
    void onSave(edits,note);
  };
  return <form className="bonus-results" onSubmit={submit}>
    <div className="bonuses-summary">
      <div><span>Total bonus pool</span><strong>{money(estimate?.pool)}</strong></div>
      <div><span>{final ? "GM bonus" : "GM bonus estimate"}</span><strong>{money(estimate?.gm)}</strong></div>
      <div><span>{final ? "AM bonus" : "AM bonus estimate"}</span><strong>{money(estimate?.am)}</strong></div>
      {frame.estimate.supervisor !== undefined &&
        <div><span>{final ? "Area Supervisor bonus" : "Area Supervisor bonus estimate"}</span><strong>{money(estimate?.supervisor)}</strong></div>}
    </div>
    <p>{fullPeriod ? official ? "Official DASH period report" : "Awaiting the official period report" : "Weekly tracking estimate"}
      {estimate && !estimate.complete && estimate.gm != null ? " · Manual inputs pending" : ""}
      {changed ? currentPreview?.estimate ? " · Unsaved estimate" : currentPreview ? " · Estimate unavailable" : " · Updating estimate…" : ""}</p>
    <div className="bonuses-scroll"><table>
      <thead><tr><th>Metric</th><th>Result used</th><th>Exceeds / Meets / Penalty</th><th>Bonus impact</th></tr></thead>
      <tbody>{fields.map(([key,label]) => {
        const threshold = goals[key as Metric];
        const override = frame.inputs[key] != null && frame.base[key] != null && frame.inputs[key] !== frame.base[key];
        return <tr key={key}><th scope="row">{label}</th><td>{editable ?
          <input aria-label={label} step={key === "cares" ? "1" : ".01"} min={key === "cash" ? undefined : key === "food" ? -100 : 0} type="number" value={values[key]}
            onChange={event => setValues({ ...values,[key]:event.target.value })} /> : score(frame.inputs[key])}
          {override && <small>Imported: {score(frame.base[key])}</small>}
          {editable && key === "cash" && <small>Enter shortages as negatives.</small>}</td>
          <td>{threshold ? [threshold.exceeds,threshold.meets,threshold.penalty].map(score).join(" / ") : "—"}</td>
          <td className={(estimate?.impact[key] ?? 0)<0 ? "bonus-negative" : undefined}>{money(estimate?.impact[key])}</td></tr>;
      })}</tbody>
    </table></div>
    {editable && <div className="bonuses-heading">
      {fullPeriod && <label>Period input or PWR correction note<input value={note} required maxLength={1200} onChange={event => setNote(event.target.value)} /></label>}
      <button type="submit" className="button secondary" disabled={busy || !changed || (fullPeriod && !note.trim())}>{fullPeriod ? "Save period inputs" : "Save weekly inputs"}</button>
    </div>}
  </form>;
}

function RuleEditor({ rules, busy, act, canApprove }: { rules: Rules; busy: boolean; act: Action; canApprove: boolean }) {
  const [values,setValues] = useState(rules);
  return <details className="panel bonuses-panel bonuses-details"><summary>Admin payout settings</summary>
    <form onSubmit={event => { event.preventDefault(); void act("save_rules",null,{ rules:values,previous:rules }); }}>
      <fieldset className="bonus-food-settings">
        <legend>Company-wide food variance goals</legend>
        <div className="bonus-rule-fields">{Object.entries(foodGoalFields).map(([key,label]) => <label key={key}>{label}
          <input required readOnly={!canApprove} min="-100" max="100" step=".01" type="number" value={Number.isFinite(values[key]) ? values[key] : ""}
            onChange={event => setValues({ ...values,[key]:event.target.valueAsNumber })} /></label>)}</div>
      </fieldset>
      <div className="bonus-rule-fields">{Object.entries(ruleFields).map(([key,label]) => <label key={key}>{label}
        <input required min="0" step={key === "cares_free" ? "1" : ".01"} type="number" value={Number.isFinite(values[key]) ? values[key] : ""}
          onChange={event => setValues({ ...values,[key]:event.target.valueAsNumber })} /></label>)}</div>
      <p>Rule changes apply to this and later periods until superseded. Finalized bonuses keep the rules used at approval.</p>
      <button type="submit" className="button secondary" disabled={busy || JSON.stringify(rules) === JSON.stringify(values)}>Save payout settings</button>
    </form>
  </details>;
}
