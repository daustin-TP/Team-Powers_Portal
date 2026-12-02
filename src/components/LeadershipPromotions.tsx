import { useEffect, useState, type FormEvent } from "react";
import { CalendarCheck, Plus } from "lucide-react";
import { supabase } from "../lib/supabase";
import type { Profile } from "../types";
import { promotionRoles, promotionDueDate, promotionReviewStatus, type PromotionRole, type FollowupDays } from "../../supabase/functions/_shared/leadershipPromotions";

type Store = { id: string; name: string; store_number: string | null };
type Member = { id: string; store_id: string; display_name: string };
type Leader = { id: string; full_name: string; store_id: string | null; role: Profile["role"] };
type Candidate = { employee_name: string; member_id: string | null; store_id: string; promoted_role: PromotionRole; effective_date: string };
type Draft = { id?: string; version?: number; employee_name: string; member_id: string | null; person_profile_id: string | null; store_id: string | null; promoted_role: PromotionRole; effective_date: string; followup_days: FollowupDays; reviewer_id: string; promotion_notes: string };
type Promotion = Draft & { id: string; version: number; due_date: string; review_date: string | null; outcome: string; completed_at: string | null };
type Directory = { leaders: Leader[]; assignments: { profile_id: string; store_id: string }[]; candidates: Candidate[]; error: string };
const fields = "id,version,employee_name,member_id,person_profile_id,store_id,promoted_role,effective_date,followup_days,due_date,reviewer_id,promotion_notes,review_date,outcome,completed_at";
const dateLabel = (value: string) => new Date(`${value}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
const centralToday = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
const newPromotion = (user: string): Draft => ({ employee_name: "", member_id: null, person_profile_id: null, store_id: null, promoted_role: "am", effective_date: centralToday(), followup_days: 90, reviewer_id: user, promotion_notes: "" });

export default function LeadershipPromotions({ profile, stores, members }: { profile: Profile; stores: Store[]; members: Member[] }) {
  const admin = profile.role === "admin";
  const today = centralToday();
  const [records, setRecords] = useState<Promotion[]>([]);
  const [directory, setDirectory] = useState<Directory>({ leaders: [], assignments: [], candidates: [], error: "" });
  const [draft, setDraft] = useState<Draft | null>(null);
  const [review, setReview] = useState<{ record: Promotion; date: string; notes: string } | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    let active = true;
    const client = supabase;
    if (!client) { setLoading(false); return; }
    void client.from("leadership_promotions").select(fields).order("due_date").then(result => {
      if (!active) return;
      setError(result.error?.message ?? "");
      setRecords((result.data ?? []) as Promotion[]);
      setLoading(false);
    });
    if (admin) void Promise.all([
      client.from("profiles").select("id,full_name,store_id,role").eq("active", true).in("role", ["admin", "supervisor", "manager"]).order("full_name"),
      client.from("profile_store_assignments").select("profile_id,store_id"),
      client.rpc("leadership_payroll_promotions"),
    ]).then(([leaders, assignments, payroll]) => {
      if (active) setDirectory({ leaders: (leaders.data ?? []) as Leader[], assignments: assignments.data ?? [], candidates: payroll.data ?? [],
        error: leaders.error || assignments.error ? "The reviewer directory could not be loaded." : payroll.error ? "Payroll prefill is temporarily unavailable." : "" });
    });
    return () => { active = false; };
  }, [admin, profile.id]);

  const locationName = (id: string | null) => {
    const store = stores.find(item => item.id === id);
    return store ? `${store.name}${store.store_number ? ` · ${store.store_number}` : ""}` : id ? "Store" : "Above Store";
  };
  const reviewerName = (id: string) => directory.leaders.find(person => person.id === id)?.full_name || (id === profile.id ? profile.fullName : "Assigned reviewer");
  const saveRow = (record: Promotion) => setRecords(current => [...current.filter(item => item.id !== record.id), record].sort((a, b) => a.due_date.localeCompare(b.due_date)));
  const availableReviewers = directory.leaders.filter(person => person.id !== draft?.person_profile_id &&
    (person.role === "admin" || (person.role === "supervisor" && draft?.store_id &&
      (person.store_id === draft.store_id || directory.assignments.some(item => item.profile_id === person.id && item.store_id === draft.store_id)))));
  const roster = members.filter(member => member.store_id === draft?.store_id);
  const personChoices = directory.leaders.filter(person => person.role === "manager" || person.role === "supervisor");
  const payrollChoices = directory.candidates.filter(candidate => !records.some(record =>
    record.store_id === candidate.store_id && record.promoted_role === candidate.promoted_role && record.effective_date === candidate.effective_date &&
    (candidate.member_id ? candidate.member_id === record.member_id : candidate.employee_name.toLowerCase() === record.employee_name.toLowerCase())));

  async function savePromotion(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!supabase || !draft || busy || !admin) return;
    if (!draft.employee_name.trim() || !availableReviewers.some(person => person.id === draft.reviewer_id)) { setError("Enter a name and select an eligible reviewer."); return; }
    const { id, version, employee_name, member_id, person_profile_id, store_id, promoted_role, effective_date, followup_days, reviewer_id, promotion_notes } = draft;
    const payload = { employee_name: employee_name.trim(), member_id, person_profile_id, store_id, promoted_role, effective_date, followup_days, reviewer_id, promotion_notes: promotion_notes.trim() };
    setBusy(true); setError(""); setNotice("");
    const table = supabase.from("leadership_promotions");
    const result = id ? await table.update(payload).eq("id", id).eq("version", version).select(fields).maybeSingle() : await table.insert(payload).select(fields).single();
    setBusy(false);
    if (result.error || !result.data) { setError(result.error?.code === "23505" ? "This promotion is already recorded." : result.error?.message || "This promotion changed. Refresh before saving again."); return; }
    saveRow(result.data as Promotion);
    setDraft(null); setNotice("Promotion saved.");
  }

  async function completeReview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!supabase || !review || busy) return;
    if (!review.notes.trim()) { setError("Enter the review outcome."); return; }
    setBusy(true); setError(""); setNotice("");
    const { record, date, notes } = review;
    const result = await supabase.from("leadership_promotions").update({ review_date: date, outcome: notes.trim() })
      .eq("id", record.id).eq("version", record.version).select(fields).maybeSingle();
    setBusy(false);
    if (result.error || !result.data) { setError(result.error?.message || "This review changed. Refresh before saving again."); return; }
    saveRow(result.data as Promotion); setReview(null); setNotice("Review completed and saved in promotion history.");
  }

  function recordTable(items: Promotion[]) {
    return <div className="responsive-table"><table>
      <thead><tr><th scope="col">Team member</th><th scope="col">New role</th><th scope="col">Promoted</th><th scope="col">Review due</th><th scope="col">Reviewer</th><th scope="col">Status</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
      <tbody>{items.map(record => {
        const status = promotionReviewStatus(record.due_date, record.completed_at, today);
        return <tr key={record.id}>
          <th scope="row">{record.employee_name}<small>{locationName(record.store_id)}</small></th><td>{promotionRoles[record.promoted_role]}</td>
          <td>{dateLabel(record.effective_date)}</td><td>{dateLabel(record.due_date)}<small>{record.followup_days}-day review</small></td><td>{reviewerName(record.reviewer_id)}</td>
          <td><span className={`status-pill ${status === "Past due" ? "overdue" : status === "Completed" ? "completed" : ""}`}>{status}</span></td>
          <td><button className="button secondary compact" disabled={busy} onClick={() => { setDraft(null); setError(""); setNotice(""); setReview({ record, date: record.review_date || today, notes: record.outcome }); }}>{record.completed_at ? "View review" : "Open review"}</button></td>
        </tr>;
      })}</tbody>
    </table></div>;
  }
  const pending = records.filter(item => !item.completed_at);
  const completed = records.filter(item => item.completed_at);

  return <section className="panel leadership-promotions">
    <div className="table-toolbar"><div><h2>Leadership Promotion Follow-Ups</h2><p>Track Assistant Manager, General Manager, and Area Supervisor promotions and their 60- or 90-day reviews.</p></div>
      {admin && <button className="button primary" disabled={busy || loading} onClick={() => { setReview(null); setDraft(newPromotion(profile.id)); setError(""); setNotice(""); }}><Plus size={16}/>Record promotion</button>}
    </div>
    {error && <p role="alert" className="form-error">{error}</p>}
    {notice && <p role="status" className="inline-message">{notice}</p>}
    {draft && <form className="promotion-form" onSubmit={savePromotion}>
      <h3>{draft.id ? "Edit promotion" : "Record promotion"}</h3>
      {directory.error && <p role="alert">{directory.error}</p>}
      {!draft.id && payrollChoices.length > 0 && <label>Prefill from approved payroll<select value="" onChange={event => {
        const candidate = payrollChoices[Number(event.target.value)];
        if (event.target.value && candidate) setDraft({ ...draft, ...candidate, person_profile_id: null, reviewer_id: profile.id });
      }}><option value="">Choose a promotion or enter it below</option>{payrollChoices.map((candidate,index) => <option key={index} value={String(index)}>{candidate.employee_name} · {promotionRoles[candidate.promoted_role]} · {locationName(candidate.store_id)} · {dateLabel(candidate.effective_date)}</option>)}</select></label>}
      <div className="promotion-fields">
        <label>New role<select value={draft.promoted_role} onChange={event => {
          const role = event.target.value as PromotionRole;
          const aboveStore = role === "area_supervisor";
          const changedScope = aboveStore !== (draft.promoted_role === "area_supervisor");
          setDraft({ ...draft, promoted_role: role, ...(changedScope ? { store_id: null, member_id: null, person_profile_id: null, reviewer_id: profile.id } : {}) });
        }}>{Object.entries(promotionRoles).map(([value,label]) => <option key={value} value={value}>{label}</option>)}</select></label>
        {draft.promoted_role === "area_supervisor" ? <label>Location<input value="Above Store" disabled /></label> :
          <label>Store<select value={draft.store_id ?? ""} required onChange={event => setDraft({ ...draft, store_id: event.target.value || null, member_id: null, reviewer_id: profile.id })}><option value="">Select a store</option>{stores.map(store => <option key={store.id} value={store.id}>{locationName(store.id)}</option>)}</select></label>}
        <label>{draft.promoted_role === "area_supervisor" ? "Team Access profile" : "Store roster"}
          <select value={draft.person_profile_id ?? draft.member_id ?? ""} onChange={event => {
            const id = event.target.value || null;
            const person = draft.promoted_role === "area_supervisor" ? personChoices.find(item => item.id === id) : undefined;
            setDraft({ ...draft, person_profile_id: person?.id ?? null, member_id: person ? null : id,
              employee_name: person?.full_name ?? roster.find(item => item.id === id)?.display_name ?? draft.employee_name,
              reviewer_id: person?.id === draft.reviewer_id ? "" : draft.reviewer_id });
          }}>
            <option value="">Enter a name manually</option>
            {draft.promoted_role === "area_supervisor" ? personChoices.map(person => <option key={person.id} value={person.id}>{person.full_name}</option>) : roster.map(member => <option key={member.id} value={member.id}>{member.display_name}</option>)}
            {draft.member_id && !roster.some(member => member.id === draft.member_id) && <option value={draft.member_id}>{draft.employee_name}</option>}
            {draft.person_profile_id && !personChoices.some(person => person.id === draft.person_profile_id) && <option value={draft.person_profile_id}>{draft.employee_name}</option>}
          </select>
        </label>
        <label>Team member name<input required maxLength={160} value={draft.employee_name} readOnly={Boolean(draft.member_id || draft.person_profile_id)} onChange={event => setDraft({ ...draft, employee_name: event.target.value })}/></label>
        <label>Promotion effective date<input type="date" required value={draft.effective_date} onChange={event => setDraft({ ...draft, effective_date: event.target.value })}/></label>
        <label>Follow-up<select value={draft.followup_days} onChange={event => setDraft({ ...draft, followup_days: Number(event.target.value) as FollowupDays })}><option value={60}>60 days</option><option value={90}>90 days</option></select></label>
        <label>Reviewer<select required value={availableReviewers.some(person => person.id === draft.reviewer_id) ? draft.reviewer_id : ""} onChange={event => setDraft({ ...draft, reviewer_id: event.target.value })}><option value="">Choose a reviewer</option>{availableReviewers.map(person => <option key={person.id} value={person.id}>{person.full_name}</option>)}</select></label>
        {promotionDueDate(draft.effective_date, draft.followup_days) && <div className="promotion-due"><span>Review due</span><strong>{dateLabel(promotionDueDate(draft.effective_date, draft.followup_days))}</strong></div>}
      </div>
      <label>Promotion notes <small>(optional)</small><textarea rows={3} maxLength={2000} value={draft.promotion_notes} onChange={event => setDraft({ ...draft, promotion_notes: event.target.value })} placeholder="Pay discussion, development opportunities, or expectations for the review"/></label>
      <div className="button-row"><button className="button primary" disabled={busy}>{busy ? "Saving…" : "Save promotion"}</button><button className="button secondary" type="button" disabled={busy} onClick={() => { setDraft(null); setError(""); }}>Cancel</button></div>
    </form>}
    {review && <form className="promotion-form" onSubmit={completeReview}>
      <div><h3>{review.record.employee_name} · {promotionRoles[review.record.promoted_role]}</h3><p>{locationName(review.record.store_id)} · Review due {dateLabel(review.record.due_date)}</p></div>
      {review.record.promotion_notes && <div><strong>Promotion notes</strong><p className="promotion-note">{review.record.promotion_notes}</p></div>}
      {review.record.completed_at ? <div><strong>Reviewed {review.record.review_date && dateLabel(review.record.review_date)}</strong><p className="promotion-note">{review.record.outcome}</p></div> : <>
        <label>Review date<input type="date" required min={review.record.effective_date} max={today} value={review.date} onChange={event => setReview({ ...review, date: event.target.value })}/></label>
        <label>Outcome and next steps<textarea required rows={3} maxLength={2000} value={review.notes} onChange={event => setReview({ ...review, notes: event.target.value })}/></label>
        <small>Submit any approved pay change through Payroll Submission.</small>
      </>}
      <div className="button-row">
        {!review.record.completed_at && <button className="button primary" disabled={busy || review.record.effective_date > today}><CalendarCheck size={16}/>{busy ? "Saving…" : "Complete review"}</button>}
        {admin && !review.record.completed_at && <button className="button secondary" type="button" disabled={busy} onClick={() => { setDraft(review.record); setReview(null); setError(""); }}>Edit promotion</button>}
        <button className="button secondary" type="button" disabled={busy} onClick={() => { setReview(null); setError(""); }}>Close</button>
      </div>
    </form>}
    {loading ? <p className="activity-empty">Loading promotion follow-ups…</p> : pending.length ? recordTable(pending) : <p className="activity-empty">No open promotion follow-ups.</p>}
    {completed.length > 0 && <details className="promotion-history"><summary>Completed reviews ({completed.length})</summary>{recordTable([...completed].reverse())}</details>}
  </section>;
}
