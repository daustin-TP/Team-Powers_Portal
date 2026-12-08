import { useEffect, useMemo, useState } from "react";
import { AlertTriangle, BarChart3, FileCheck2, FilePenLine, History, LockKeyhole, Mail, PenLine, Plus, Printer, Save, ShieldCheck, UserRound, X } from "lucide-react";
import { openHrRecordPdf } from "../lib/hrRecordPdf";
import { supabase } from "../lib/supabase";
import type { Profile } from "../types";
import SignaturePad from "./SignaturePad";
import HrActionPhotos from "./HrActionPhotos";

type Store = { id: string; name: string; store_number: string | null };
type ActionType = "coaching" | "verbal_warning" | "written_warning" | "final_warning" | "suspension" | "termination";
type HrStatus = "open" | "monitoring" | "completed";
type Acknowledgment = "pending" | "acknowledged" | "declined" | "not_required";
type EmploymentStatus = "active" | "on_leave" | "borrowed" | "terminated" | "archived";
type TeamMember = { id: string; store_id: string; display_name: string; employment_status: EmploymentStatus; created_at: string; qualified_roles: string[] };
type MemberDetails = { member_id: string; hire_date: string | null; rehire_date: string | null };
type MemberPosition = { member_id: string; position_name: string };
type SeparationClassification = "discharge" | "layoff" | "resignation" | "other";
type StatusHistory = { id: string; member_id: string; store_id: string; from_status: EmploymentStatus | null; to_status: EmploymentStatus; effective_date: string; changed_at: string; exclude_from_turnover: boolean };
type HrNotificationSettings = { delivery_mode: "test" | "live"; test_recipients: string[]; live_recipients: string[]; live_to_recipients: string[]; live_cc_recipients: string[]; copy_assigned_supervisors: boolean };
type AcknowledgmentPacket = {
  id: string; action_id: string; record_version: number; document_sha256: string; outcome: "acknowledged" | "refused";
  employee_name: string; employee_signature_data: string | null; employee_statement: string; employee_consented: boolean; employee_signed_at: string | null;
  manager_name: string; manager_signature_data: string; manager_signed_at: string;
  witness_name: string | null; witness_signature_data: string | null; witness_signed_at: string | null; created_at: string;
};

type DisciplinaryAction = {
  id: string;
  store_id: string;
  employee_name: string;
  employee_identifier: string | null;
  member_id: string | null;
  incident_date: string;
  action_type: ActionType;
  policy_categories: string[];
  incident_summary: string;
  action_taken: string;
  expectations: string;
  follow_up_date: string | null;
  witnesses: string;
  acknowledgment_status: Acknowledgment;
  status: HrStatus;
  confidential_notes: string;
  termination_hire_date: string | null;
  last_date_worked: string | null;
  termination_date: string | null;
  employee_home_address: string;
  employee_position: string;
  separation_reason: string;
  separation_classification: SeparationClassification | null;
  separation_reasons: string[];
  separation_description: string;
  manager_signature: string;
  manager_signed_at: string | null;
  amends_action_id: string | null;
  submitted_by: string;
  submitted_by_name: string;
  last_edited_by: string | null;
  created_at: string;
  updated_at: string;
};

type Revision = {
  id: number;
  changed_by_name: string;
  created_at: string;
  before_state: Record<string, unknown>;
  after_state: Record<string, unknown>;
};

type SignatureForm = {
  outcome: "acknowledged" | "refused";
  employee_name: string;
  employee_statement: string;
  employee_consented: boolean;
  employee_signature_data: string;
  manager_signature_data: string;
  witness_name: string;
  witness_signature_data: string;
};

const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const normalizeEmails = (values: string[]) => Array.from(new Set(values.flatMap((value) => value.split(/[,;\s]+/)).map((value) => value.trim().toLowerCase()).filter((value) => emailPattern.test(value))));

function RecipientEditor({ label, help, emails, onChange }: { label: string; help: string; emails: string[]; onChange: (emails: string[]) => void }) {
  const [draft, setDraft] = useState("");
  const add = () => {
    const additions = normalizeEmails([draft]);
    if (!additions.length) return;
    onChange(normalizeEmails([...emails, ...additions]));
    setDraft("");
  };
  return <div className="hr-recipient-editor"><div><strong>{label}</strong><small>{help}</small></div><div className="hr-recipient-chips">{emails.map((email) => <span key={email}>{email}<button type="button" aria-label={`Remove ${email}`} onClick={() => onChange(emails.filter((item) => item !== email))}><X size={13} /></button></span>)}</div><div className="hr-recipient-add"><input type="email" value={draft} placeholder="name@example.com" onChange={(event) => setDraft(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); add(); } }} /><button type="button" className="button secondary compact" disabled={!emailPattern.test(draft.trim())} onClick={add}><Plus size={15} />Add</button></div></div>;
}

const emptySignatureForm = (employeeName = ""): SignatureForm => ({
  outcome: "acknowledged", employee_name: employeeName, employee_statement: "", employee_consented: false,
  employee_signature_data: "", manager_signature_data: "", witness_name: "", witness_signature_data: "",
});

type FormState = {
  store_id: string;
  employee_name: string;
  employee_identifier: string;
  member_id: string;
  incident_date: string;
  action_type: ActionType;
  policy_categories: string[];
  incident_summary: string;
  action_taken: string;
  expectations: string;
  follow_up_date: string;
  witnesses: string;
  acknowledgment_status: Acknowledgment;
  status: HrStatus;
  confidential_notes: string;
  termination_hire_date: string;
  last_date_worked: string;
  termination_date: string;
  employee_home_address: string;
  employee_position: string;
  separation_classification: SeparationClassification | "";
  separation_reasons: string[];
  separation_description: string;
  manager_signature: string;
  manager_signature_confirmed: boolean;
};

const actionLabels: Record<ActionType, string> = {
  coaching: "Documented coaching",
  verbal_warning: "Verbal warning",
  written_warning: "Written warning",
  final_warning: "Final warning",
  suspension: "Suspension",
  termination: "Termination",
};

const categoryLabels: Record<string, string> = {
  attendance: "Attendance",
  conduct: "Conduct",
  performance: "Performance",
  safety: "Safety",
  cash_handling: "Cash handling",
  food_safety: "Food safety",
  harassment: "Harassment",
  insubordination: "Insubordination",
  other: "Other",
};

const today = () => {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", year: "numeric", month: "2-digit", day: "2-digit" })
    .formatToParts(new Date())
    .reduce<Record<string, string>>((result, part) => ({ ...result, [part.type]: part.value }), {});
  return `${parts.year}-${parts.month}-${parts.day}`;
};

const emptyForm = (storeId = ""): FormState => ({
  store_id: storeId,
  employee_name: "",
  employee_identifier: "",
  member_id: "",
  incident_date: today(),
  action_type: "coaching",
  policy_categories: ["other"],
  incident_summary: "",
  action_taken: "",
  expectations: "",
  follow_up_date: "",
  witnesses: "",
  acknowledgment_status: "pending",
  status: "open",
  confidential_notes: "",
  termination_hire_date: "",
  last_date_worked: today(),
  termination_date: today(),
  employee_home_address: "",
  employee_position: "",
  separation_classification: "",
  separation_reasons: [],
  separation_description: "",
  manager_signature: "",
  manager_signature_confirmed: false,
});

const formatDate = (value: string) => new Date(`${value}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
const formatNumericDate = (value: string) => {
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const [year, month, day] = value.split("-");
    return `${month}/${day}/${year}`;
  }
  return new Date(value).toLocaleDateString("en-US", { month: "2-digit", day: "2-digit", year: "numeric", timeZone: "America/Chicago" });
};
const formatTimestamp = (value: string) => new Date(value).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" });
const derivedSeparationReason = (classification: SeparationClassification | "", reasons: string[]) => {
  const label = classification ? classification.charAt(0).toUpperCase() + classification.slice(1) : "Other";
  return reasons.length > 0 ? `${label} — ${reasons.join(", ")}` : `Separation classified as ${label}.`;
};

export default function HumanResources({ profile }: { profile: Profile }) {
  const canEdit = profile.role === "supervisor" || profile.role === "admin";
  const [stores, setStores] = useState<Store[]>([]);
  const [records, setRecords] = useState<DisciplinaryAction[]>([]);
  const [members, setMembers] = useState<TeamMember[]>([]);
  const [memberDetails, setMemberDetails] = useState<MemberDetails[]>([]);
  const [memberPositions, setMemberPositions] = useState<MemberPosition[]>([]);
  const [statusHistory, setStatusHistory] = useState<StatusHistory[]>([]);
  const [notificationSettings, setNotificationSettings] = useState<HrNotificationSettings | null>(null);
  const [acknowledgments, setAcknowledgments] = useState<AcknowledgmentPacket[]>([]);
  const [turnoverStart, setTurnoverStart] = useState(() => `${new Date().getFullYear()}-01-01`);
  const [turnoverEnd, setTurnoverEnd] = useState(today);
  const [turnoverStore, setTurnoverStore] = useState("all");
  const [selected, setSelected] = useState<DisciplinaryAction | null>(null);
  const [revisions, setRevisions] = useState<Revision[]>([]);
  const [form, setForm] = useState<FormState>(() => emptyForm(profile.storeId ?? ""));
  const [showForm, setShowForm] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [printingRecord, setPrintingRecord] = useState(false);
  const [message, setMessage] = useState("");
  const [search, setSearch] = useState("");
  const [storeFilter, setStoreFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [signingRecord, setSigningRecord] = useState<DisciplinaryAction | null>(null);
  const [signatureForm, setSignatureForm] = useState<SignatureForm>(() => emptySignatureForm());
  const [amendingActionId, setAmendingActionId] = useState<string | null>(null);

  const load = async () => {
    if (!supabase) { setLoading(false); return; }
    setLoading(true);
    setMessage("");
    const [storeResult, recordResult, assignmentResult, memberResult, detailResult, positionResult, historyResult, settingsResult, acknowledgmentResult] = await Promise.all([
      supabase.from("stores").select("id,name,store_number").eq("active", true).order("name"),
      supabase.from("hr_disciplinary_actions").select("*").order("incident_date", { ascending: false }).order("created_at", { ascending: false }),
      profile.role === "manager"
        ? supabase.from("profile_store_assignments").select("store_id").eq("profile_id", profile.id)
        : Promise.resolve({ data: null, error: null }),
      profile.role === "supervisor" || profile.role === "admin"
        ? supabase.from("labor_team_members").select("id,store_id,display_name,employment_status,created_at,qualified_roles").order("display_name")
        : supabase.from("labor_team_members").select("id,store_id,display_name,employment_status,created_at,qualified_roles").eq("active", true).order("display_name"),
      supabase.from("team_member_private_details").select("member_id,hire_date,rehire_date"),
      supabase.from("team_member_positions").select("member_id,position_name").eq("active", true).order("position_name"),
      profile.role === "supervisor" || profile.role === "admin"
        ? supabase.from("team_member_status_history").select("id,member_id,store_id,from_status,to_status,effective_date,changed_at,exclude_from_turnover").order("effective_date")
        : Promise.resolve({ data: [], error: null }),
      profile.role === "admin"
        ? supabase.from("hr_notification_settings").select("delivery_mode,test_recipients,live_recipients,live_to_recipients,live_cc_recipients,copy_assigned_supervisors").eq("id", true).maybeSingle()
        : Promise.resolve({ data: null, error: null }),
      supabase.from("hr_disciplinary_action_acknowledgments").select("id,action_id,record_version,document_sha256,outcome,employee_name,employee_signature_data,employee_statement,employee_consented,employee_signed_at,manager_name,manager_signature_data,manager_signed_at,witness_name,witness_signature_data,witness_signed_at,created_at"),
    ]);
    if (storeResult.error || recordResult.error || memberResult.error || detailResult.error || positionResult.error || historyResult.error || settingsResult.error || acknowledgmentResult.error) {
      setMessage(storeResult.error?.message || recordResult.error?.message || memberResult.error?.message || detailResult.error?.message || positionResult.error?.message || historyResult.error?.message || settingsResult.error?.message || acknowledgmentResult.error?.message || "The confidential HR file could not be loaded.");
      setLoading(false);
      return;
    }
    const allStores = ((storeResult.data ?? []) as Store[]).filter((store) => store.name.trim().toLowerCase() !== "all stores");
    const allowedIds = new Set<string>([
      ...(profile.storeId ? [profile.storeId] : []),
      ...((assignmentResult.data ?? []) as { store_id: string }[]).map((row) => row.store_id),
    ]);
    const visibleStores = profile.role === "manager" ? allStores.filter((store) => allowedIds.has(store.id)) : allStores;
    setStores(visibleStores);
    setRecords((recordResult.data ?? []) as DisciplinaryAction[]);
    setMembers(((memberResult.data ?? []) as TeamMember[]).filter((member) => visibleStores.some((store) => store.id === member.store_id)));
    setMemberDetails((detailResult.data ?? []) as MemberDetails[]);
    setMemberPositions((positionResult.data ?? []) as MemberPosition[]);
    setStatusHistory((historyResult.data ?? []) as StatusHistory[]);
    setNotificationSettings((settingsResult.data as HrNotificationSettings | null) ?? null);
    setAcknowledgments((acknowledgmentResult.data ?? []) as AcknowledgmentPacket[]);
    setForm((current) => ({ ...current, store_id: current.store_id || visibleStores[0]?.id || "" }));
    setLoading(false);
  };

  useEffect(() => { void load(); }, [profile.id]);

  const loadRevisions = async (record: DisciplinaryAction) => {
    setSelected(record);
    setShowForm(false);
    if (!supabase) return;
    const { data } = await supabase
      .from("hr_disciplinary_action_revisions")
      .select("id,changed_by_name,created_at,before_state,after_state")
      .eq("action_id", record.id)
      .order("created_at", { ascending: false });
    setRevisions((data ?? []) as Revision[]);
  };

  const filtered = useMemo(() => records.filter((record) => {
    const term = search.trim().toLowerCase();
    return (storeFilter === "all" || record.store_id === storeFilter)
      && (statusFilter === "all" || record.status === statusFilter)
      && (!term || record.employee_name.toLowerCase().includes(term) || record.incident_summary.toLowerCase().includes(term));
  }), [records, search, statusFilter, storeFilter]);
  const selectedAcknowledgment = selected ? acknowledgments.find((item) => item.action_id === selected.id) ?? null : null;

  const storeName = (id: string) => {
    const store = stores.find((item) => item.id === id);
    if (!store) return "Store record";
    return store.store_number ? `${store.name} ${store.store_number}` : store.name;
  };

  const terminationStoreName = (id: string) => {
    const store = stores.find((item) => item.id === id);
    if (!store) return "Store record";
    return store.store_number ? `${store.store_number}- ${store.name}` : store.name;
  };

  const openNew = () => {
    setSelected(null);
    setRevisions([]);
    setAmendingActionId(null);
    setForm(emptyForm(form.store_id || stores[0]?.id || ""));
    setShowForm(true);
    setMessage("");
  };

  const submit = async () => {
    if (!supabase || saving) return;
    if (form.action_type === "termination" && !form.member_id) {
      setMessage("Select the roster employee before submitting a termination report.");
      return;
    }
    if (form.action_type === "termination") {
      const required = [form.termination_hire_date, form.last_date_worked, form.termination_date, form.employee_home_address.trim(), form.employee_position.trim(), form.separation_classification, form.manager_signature.trim()];
      if (required.some((value) => !value) || !form.manager_signature_confirmed) {
        setMessage("Complete every required termination field and confirm the manager electronic signature before submitting.");
        return;
      }
      if (form.separation_description.trim().length < 10) {
        setMessage("Enter at least 10 characters in the description of circumstances.");
        return;
      }
      if (["discharge", "resignation"].includes(form.separation_classification) && form.separation_reasons.length === 0) {
        setMessage(`Select at least one reason for ${form.separation_classification}.`);
        return;
      }
    } else if (!form.store_id || !form.employee_name.trim() || form.incident_summary.trim().length < 10 || form.action_taken.trim().length < 5) {
      setMessage("Complete the store, employee, incident summary, and action taken before saving.");
      return;
    }
    setSaving(true);
    setMessage("");
    const { data: savedRecord, error } = await supabase.from("hr_disciplinary_actions").insert({
      store_id: form.store_id,
      employee_name: form.employee_name.trim(),
      employee_identifier: form.employee_identifier.trim() || null,
      member_id: form.member_id || null,
      incident_date: form.action_type === "termination" ? form.termination_date : form.incident_date,
      action_type: form.action_type,
      policy_categories: form.action_type === "termination" ? ["other"] : form.policy_categories,
      incident_summary: form.action_type === "termination" ? form.separation_description.trim() : form.incident_summary.trim(),
      action_taken: form.action_type === "termination" ? `Employment separated — ${form.separation_classification}.` : form.action_taken.trim(),
      expectations: form.action_type === "termination" ? "" : form.expectations.trim(),
      follow_up_date: form.action_type === "termination" ? null : form.follow_up_date || null,
      witnesses: form.witnesses.trim(),
      confidential_notes: form.confidential_notes.trim(),
      acknowledgment_status: form.action_type === "termination" ? "not_required" : form.acknowledgment_status,
      status: form.action_type === "termination" ? "completed" : form.status,
      termination_hire_date: form.action_type === "termination" ? form.termination_hire_date : null,
      last_date_worked: form.action_type === "termination" ? form.last_date_worked : null,
      termination_date: form.action_type === "termination" ? form.termination_date : null,
      employee_home_address: form.action_type === "termination" ? form.employee_home_address.trim() : "",
      employee_position: form.action_type === "termination" ? form.employee_position.trim() : "",
      separation_reason: form.action_type === "termination" ? derivedSeparationReason(form.separation_classification, form.separation_reasons) : "",
      separation_classification: form.action_type === "termination" ? form.separation_classification : null,
      separation_reasons: form.action_type === "termination" ? form.separation_reasons : [],
      separation_description: form.action_type === "termination" ? form.separation_description.trim() : "",
      manager_signature: form.action_type === "termination" ? form.manager_signature.trim() : "",
      amends_action_id: amendingActionId,
      submitted_by: profile.id,
      submitted_by_name: profile.fullName,
    }).select("id").single();
    if (error) { setSaving(false); setMessage(error.message); return; }
    let completionMessage = amendingActionId ? "Amendment saved as a new permanent record. The signed original was not changed." : "Disciplinary action saved to the permanent confidential file.";
    if (form.action_type === "termination" && savedRecord && form.member_id) {
      const notification = await supabase.functions.invoke("termination-notifications", { body: { action_id: savedRecord.id, member_id: form.member_id } });
      if (notification.error) completionMessage = "Termination report saved. The roster or test email needs administrator review.";
      else if (notification.data?.warning) completionMessage = `Termination recorded and removed from the active roster. ${notification.data.warning}`;
      else completionMessage = `Termination recorded and removed from the active roster. ${notification.data?.sent ?? 0} test HR email${notification.data?.sent === 1 ? "" : "s"} sent.`;
    }
    setSaving(false);
    setMessage(completionMessage);
    setAmendingActionId(null);
    setShowForm(false);
    await load();
  };

  const beginEdit = () => {
    if (!selected || !canEdit) return;
    if (acknowledgments.some((item) => item.action_id === selected.id)) {
      setMessage("This record is signed and permanently locked. Create a linked amendment instead.");
      return;
    }
    setForm({
      store_id: selected.store_id,
      employee_name: selected.employee_name,
      employee_identifier: selected.employee_identifier ?? "",
      member_id: selected.member_id ?? "",
      incident_date: selected.incident_date,
      action_type: selected.action_type,
      policy_categories: selected.policy_categories,
      incident_summary: selected.incident_summary,
      action_taken: selected.action_taken,
      expectations: selected.expectations,
      follow_up_date: selected.follow_up_date ?? "",
      witnesses: selected.witnesses,
      acknowledgment_status: selected.acknowledgment_status,
      status: selected.status,
      confidential_notes: selected.confidential_notes,
      termination_hire_date: selected.termination_hire_date ?? "",
      last_date_worked: selected.last_date_worked ?? "",
      termination_date: selected.termination_date ?? selected.incident_date,
      employee_home_address: selected.employee_home_address ?? "",
      employee_position: selected.employee_position ?? "",
      separation_classification: selected.separation_classification ?? "",
      separation_reasons: selected.separation_reasons ?? [],
      separation_description: selected.separation_description ?? "",
      manager_signature: selected.manager_signature ?? "",
      manager_signature_confirmed: Boolean(selected.manager_signature),
    });
    setShowForm(true);
  };

  const beginAmendment = () => {
    if (!selected || !canEdit) return;
    const original = selected;
    setForm({
      store_id: original.store_id, employee_name: original.employee_name, employee_identifier: original.employee_identifier ?? "", member_id: original.member_id ?? "",
      incident_date: original.incident_date, action_type: original.action_type, policy_categories: original.policy_categories, incident_summary: original.incident_summary,
      action_taken: original.action_taken, expectations: original.expectations, follow_up_date: original.follow_up_date ?? "", witnesses: original.witnesses,
      acknowledgment_status: "pending", status: original.status, confidential_notes: original.confidential_notes,
      termination_hire_date: original.termination_hire_date ?? "", last_date_worked: original.last_date_worked ?? "", termination_date: original.termination_date ?? original.incident_date,
      employee_home_address: original.employee_home_address ?? "", employee_position: original.employee_position ?? "", separation_classification: original.separation_classification ?? "",
      separation_reasons: original.separation_reasons ?? [], separation_description: original.separation_description ?? "", manager_signature: "", manager_signature_confirmed: false,
    });
    setAmendingActionId(original.id);
    setSelected(null);
    setRevisions([]);
    setShowForm(true);
    setMessage("Creating a linked amendment. The signed original will remain unchanged.");
  };

  const saveEdit = async () => {
    if (!supabase || !selected || !canEdit || saving) return;
    if (form.action_type === "termination" && (!form.termination_hire_date || !form.last_date_worked || !form.termination_date || !form.employee_home_address.trim() || !form.employee_position.trim() || !form.separation_classification || form.separation_description.trim().length < 10 || !form.manager_signature.trim() || !form.manager_signature_confirmed)) {
      setMessage("Complete every required termination field and confirm the manager electronic signature before saving.");
      return;
    }
    if (form.action_type === "termination" && ["discharge", "resignation"].includes(form.separation_classification) && form.separation_reasons.length === 0) {
      setMessage(`Select at least one reason for ${form.separation_classification}.`);
      return;
    }
    setSaving(true);
    setMessage("");
    const { error } = await supabase.from("hr_disciplinary_actions").update({
      employee_name: form.employee_name.trim(),
      employee_identifier: form.employee_identifier.trim() || null,
      member_id: form.member_id || null,
      incident_date: form.action_type === "termination" ? form.termination_date : form.incident_date,
      action_type: form.action_type,
      policy_categories: form.action_type === "termination" ? ["other"] : form.policy_categories,
      incident_summary: form.action_type === "termination" ? form.separation_description.trim() : form.incident_summary.trim(),
      action_taken: form.action_type === "termination" ? `Employment separated — ${form.separation_classification}.` : form.action_taken.trim(),
      expectations: form.action_type === "termination" ? "" : form.expectations.trim(),
      follow_up_date: form.action_type === "termination" ? null : form.follow_up_date || null,
      witnesses: form.witnesses.trim(),
      acknowledgment_status: form.action_type === "termination" ? "not_required" : form.acknowledgment_status,
      status: form.action_type === "termination" ? "completed" : form.status,
      confidential_notes: form.confidential_notes.trim(),
      termination_hire_date: form.action_type === "termination" ? form.termination_hire_date : null,
      last_date_worked: form.action_type === "termination" ? form.last_date_worked : null,
      termination_date: form.action_type === "termination" ? form.termination_date : null,
      employee_home_address: form.action_type === "termination" ? form.employee_home_address.trim() : "",
      employee_position: form.action_type === "termination" ? form.employee_position.trim() : "",
      separation_reason: form.action_type === "termination" ? derivedSeparationReason(form.separation_classification, form.separation_reasons) : "",
      separation_classification: form.action_type === "termination" ? form.separation_classification : null,
      separation_reasons: form.action_type === "termination" ? form.separation_reasons : [],
      separation_description: form.action_type === "termination" ? form.separation_description.trim() : "",
      manager_signature: form.action_type === "termination" ? form.manager_signature.trim() : "",
    }).eq("id", selected.id);
    setSaving(false);
    if (error) { setMessage(error.message); return; }
    setMessage("Record updated. The prior version remains preserved in its revision history.");
    setShowForm(false);
    setSelected(null);
    await load();
  };

  const field = <K extends keyof FormState>(key: K, value: FormState[K]) => setForm((current) => ({ ...current, [key]: value }));

  const selectRosterMember = (memberId: string) => {
    const member = members.find((item) => item.id === memberId);
    const details = memberDetails.find((item) => item.member_id === memberId);
    const positions = memberPositions.filter((item) => item.member_id === memberId).map((item) => item.position_name);
    setForm((current) => ({
      ...current,
      member_id: memberId,
      employee_name: member?.display_name ?? current.employee_name,
      termination_hire_date: details?.hire_date ?? details?.rehire_date ?? current.termination_hire_date,
      employee_position: positions.length ? positions.join(", ") : (member?.qualified_roles ?? []).map((role) => role.charAt(0).toUpperCase() + role.slice(1)).join(", ") || current.employee_position,
    }));
  };

  const toggleSeparationReason = (reason: string) => field("separation_reasons", form.separation_reasons.includes(reason)
    ? form.separation_reasons.filter((value) => value !== reason)
    : [...form.separation_reasons, reason]);

  const statusAt = (member: TeamMember, date: string) => {
    const events = statusHistory
      .filter((event) => event.member_id === member.id && event.effective_date <= date)
      .sort((left, right) => left.effective_date.localeCompare(right.effective_date) || left.changed_at.localeCompare(right.changed_at));
    return events.at(-1)?.to_status ?? (member.created_at.slice(0, 10) <= date ? member.employment_status : null);
  };

  const allTurnoverRows = useMemo(() => stores.map((store) => {
    const storeMembers = members.filter((member) => member.store_id === store.id && member.created_at.slice(0, 10) <= turnoverEnd);
    const included = (status: EmploymentStatus | null) => status === "active" || status === "on_leave";
    const opening = storeMembers.filter((member) => included(statusAt(member, turnoverStart))).length;
    const closing = storeMembers.filter((member) => included(statusAt(member, turnoverEnd))).length;
    const terminations = statusHistory.filter((event) => event.store_id === store.id && event.to_status === "terminated" && !event.exclude_from_turnover && event.effective_date >= turnoverStart && event.effective_date <= turnoverEnd).length;
    const averageHeadcount = (opening + closing) / 2;
    return { store, opening, closing, terminations, rate: averageHeadcount > 0 ? terminations / averageHeadcount * 100 : 0 };
  }).sort((left, right) => right.rate - left.rate), [members, statusHistory, stores, turnoverEnd, turnoverStart]);

  const turnoverRows = useMemo(() => allTurnoverRows.filter((row) => turnoverStore === "all" || row.store.id === turnoverStore), [allTurnoverRows, turnoverStore]);

  const companyTurnover = useMemo(() => {
    const opening = allTurnoverRows.reduce((sum, row) => sum + row.opening, 0);
    const closing = allTurnoverRows.reduce((sum, row) => sum + row.closing, 0);
    const terminations = allTurnoverRows.reduce((sum, row) => sum + row.terminations, 0);
    return { opening, closing, terminations, rate: opening + closing > 0 ? terminations / ((opening + closing) / 2) * 100 : 0 };
  }, [allTurnoverRows]);

  const saveNotificationSettings = async () => {
    if (!supabase || profile.role !== "admin" || !notificationSettings) return;
    setSaving(true); setMessage("");
    const testRecipients = normalizeEmails(notificationSettings.test_recipients);
    const toRecipients = normalizeEmails(notificationSettings.live_to_recipients);
    const ccRecipients = normalizeEmails(notificationSettings.live_cc_recipients).filter((email) => !toRecipients.includes(email));
    if (notificationSettings.delivery_mode === "live" && !toRecipients.length) { setSaving(false); setMessage("Add at least one primary HR recipient before saving live delivery settings."); return; }
    const nextSettings = { ...notificationSettings, test_recipients: testRecipients, live_recipients: toRecipients, live_to_recipients: toRecipients, live_cc_recipients: ccRecipients };
    const { error } = await supabase.from("hr_notification_settings").update({ test_recipients: testRecipients, live_recipients: toRecipients, live_to_recipients: toRecipients, live_cc_recipients: ccRecipients, copy_assigned_supervisors: notificationSettings.copy_assigned_supervisors, updated_by: profile.id, updated_at: new Date().toISOString() }).eq("id", true);
    setSaving(false);
    setNotificationSettings(nextSettings);
    setMessage(error ? error.message : "HR notification recipients saved. Future termination notices will use this list.");
  };

  const togglePolicyCategory = (category: string) => {
    if (category === "other") {
      field("policy_categories", ["other"]);
      return;
    }
    const selectedCategories = form.policy_categories.filter((value) => value !== "other");
    const nextCategories = selectedCategories.includes(category)
      ? selectedCategories.filter((value) => value !== category)
      : [...selectedCategories, category];
    field("policy_categories", nextCategories.length > 0 ? nextCategories : ["other"]);
  };

  const printRecord = async () => {
    if (!selected || printingRecord) return;
    setPrintingRecord(true);
    setMessage("");
    try {
      await openHrRecordPdf({
        id: selected.id,
        employeeName: selected.employee_name,
        employeeIdentifier: selected.employee_identifier ?? "",
        storeName: selected.action_type === "termination" ? terminationStoreName(selected.store_id) : storeName(selected.store_id),
        incidentDate: selected.action_type === "termination" ? formatNumericDate(selected.incident_date) : formatDate(selected.incident_date),
        actionType: selected.action_type,
        policyCategories: selected.policy_categories,
        incidentSummary: selected.incident_summary,
        actionTaken: selected.action_taken,
        expectations: selected.expectations,
        followUpDate: selected.follow_up_date ? formatDate(selected.follow_up_date) : "",
        witnesses: selected.witnesses,
        acknowledgmentStatus: selected.acknowledgment_status,
        status: selected.status,
        submittedByName: selected.submitted_by_name,
        hireDate: selected.termination_hire_date ? formatNumericDate(selected.termination_hire_date) : "",
        lastDateWorked: selected.last_date_worked ? formatNumericDate(selected.last_date_worked) : "",
        terminationDate: selected.termination_date ? formatNumericDate(selected.termination_date) : formatNumericDate(selected.incident_date),
        homeAddress: selected.employee_home_address,
        employeePosition: selected.employee_position,
        separationReason: selected.separation_reason,
        separationClassification: selected.separation_classification ?? "",
        separationReasons: selected.separation_reasons,
        separationDescription: selected.separation_description,
        managerSignature: selected.manager_signature,
        managerSignedAt: selected.manager_signed_at ? formatNumericDate(selected.manager_signed_at) : "",
        acknowledgment: selectedAcknowledgment ? {
          outcome: selectedAcknowledgment.outcome,
          employeeName: selectedAcknowledgment.employee_name,
          employeeSignatureData: selectedAcknowledgment.employee_signature_data,
          employeeStatement: selectedAcknowledgment.employee_statement,
          employeeSignedAt: selectedAcknowledgment.employee_signed_at ? formatTimestamp(selectedAcknowledgment.employee_signed_at) : "",
          managerName: selectedAcknowledgment.manager_name,
          managerSignatureData: selectedAcknowledgment.manager_signature_data,
          managerSignedAt: formatTimestamp(selectedAcknowledgment.manager_signed_at),
          witnessName: selectedAcknowledgment.witness_name,
          witnessSignatureData: selectedAcknowledgment.witness_signature_data,
          witnessSignedAt: selectedAcknowledgment.witness_signed_at ? formatTimestamp(selectedAcknowledgment.witness_signed_at) : "",
          documentSha256: selectedAcknowledgment.document_sha256,
          recordVersion: selectedAcknowledgment.record_version,
        } : undefined,
      });
      setMessage(selected.action_type === "termination" ? "Portrait employee separation PDF created. It is ready to review and print." : "Two-page portrait PDF created. It is ready to review and print.");
    } catch (error) {
      setMessage(`The HR record PDF could not be created: ${(error as Error).message}`);
    } finally {
      setPrintingRecord(false);
    }
  };

  const startSignatures = (record: DisciplinaryAction) => {
    setSigningRecord(record);
    setSignatureForm(emptySignatureForm(record.employee_name));
    setMessage("");
  };

  const finalizeSignatures = async () => {
    if (!supabase || !signingRecord || saving) return;
    if (!signatureForm.manager_signature_data) { setMessage("The manager signature is required."); return; }
    if (signatureForm.outcome === "acknowledged" && (!signatureForm.employee_consented || !signatureForm.employee_signature_data)) {
      setMessage("The employee must consent and sign before acknowledgment can be finalized."); return;
    }
    if (signatureForm.outcome === "refused" && (!signatureForm.witness_name.trim() || !signatureForm.witness_signature_data)) {
      setMessage("A witness name and signature are required when the employee declines to sign."); return;
    }
    setSaving(true); setMessage("");
    const result = await supabase.functions.invoke("hr-signatures", { body: { action_id: signingRecord.id, ...signatureForm } });
    setSaving(false);
    if (result.error || result.data?.error) {
      setMessage(result.data?.error || result.error?.message || "The signatures could not be finalized.");
      return;
    }
    setSigningRecord(null);
    setMessage(signatureForm.outcome === "acknowledged" ? "Employee and manager signatures secured. The signed record is now permanently locked." : "Employee refusal, witness signature, and manager signature secured. The record is now permanently locked.");
    await load();
  };

  return <div className="page hr-page">
    <section className="page-header hr-header">
      <div><p className="eyebrow">Confidential employee records</p><h1>HR Action Logs</h1><p>Document disciplinary action securely and preserve a permanent record for each store.</p></div>
      <div className="button-row">
        <a className="button secondary" href="/forms/Team_Powers_Employee_Corrective_Action_Form.pdf" target="_blank" rel="noreferrer"><Printer size={18} />Print blank form</a>
        <button className="button primary" onClick={openNew}><Plus size={18} />New disciplinary action</button>
      </div>
    </section>

    <div className="hr-security-banner"><LockKeyhole size={22} /><div><strong>Restricted and permanent</strong><span>Managers see only records they submitted. Area Supervisors and administrators have oversight and are the only roles permitted to edit. Records cannot be deleted.</span></div></div>
    {message && <div className="form-message" role="status">{message}</div>}

    <section className="panel hr-records-panel">
      <div className="table-toolbar hr-toolbar"><div><p className="eyebrow">Disciplinary file</p><h2>{canEdit ? "Company records" : "Your submitted records"}</h2></div><div className="hr-filters"><input aria-label="Search HR records" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search employee or incident" />{canEdit && <select aria-label="Filter by store" value={storeFilter} onChange={(event) => setStoreFilter(event.target.value)}><option value="all">All stores</option>{stores.map((store) => <option key={store.id} value={store.id}>{storeName(store.id)}</option>)}</select>}<select aria-label="Filter by status" value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)}><option value="all">All statuses</option><option value="open">Open</option><option value="monitoring">Monitoring</option><option value="completed">Completed</option></select></div></div>
      {loading ? <div className="activity-empty">Opening the secure HR file…</div> : filtered.length === 0 ? <div className="activity-empty"><ShieldCheck size={30} /><strong>No disciplinary records found</strong><span>New records will appear here after they are submitted.</span></div> : <div className="responsive-table"><table className="hr-records-table"><thead><tr><th>Employee</th><th>Store</th><th>Incident</th><th>Action</th><th>Status</th><th>Submitted by</th><th>Last updated</th></tr></thead><tbody>{filtered.map((record) => { const signedPacket = acknowledgments.find((item) => item.action_id === record.id); return <tr key={record.id} onClick={() => void loadRevisions(record)} className={selected?.id === record.id ? "selected" : ""}><td><strong>{record.employee_name}</strong>{record.employee_identifier && <small>{record.employee_identifier}</small>}</td><td>{storeName(record.store_id)}</td><td>{formatDate(record.incident_date)}</td><td><span className={`hr-action-pill ${record.action_type}`}>{actionLabels[record.action_type]}</span></td><td><span className={`status-pill ${signedPacket ? "completed" : record.status}`}>{signedPacket ? signedPacket.outcome === "acknowledged" ? "signed" : "refusal witnessed" : record.status}</span></td><td>{record.submitted_by_name}</td><td>{formatTimestamp(record.updated_at)}</td></tr>; })}</tbody></table></div>}
    </section>

    {canEdit && <section className="panel hr-turnover-panel">
      <div className="table-toolbar"><div><p className="eyebrow">Store health · DASH-recorded history</p><h2><BarChart3 size={21} /> Turnover</h2><p>Separations divided by average opening and closing headcount. Borrowed employees are excluded from the receiving store’s headcount.</p></div><div className="hr-filters"><label>From<input type="date" value={turnoverStart} onChange={(event) => setTurnoverStart(event.target.value)} /></label><label>Through<input type="date" value={turnoverEnd} onChange={(event) => setTurnoverEnd(event.target.value)} /></label><select aria-label="Turnover store" value={turnoverStore} onChange={(event) => setTurnoverStore(event.target.value)}><option value="all">Whole company</option>{stores.map((store) => <option key={store.id} value={store.id}>{storeName(store.id)}</option>)}</select></div></div>
      <div className="turnover-summary"><article><span>Company turnover</span><strong>{companyTurnover.rate.toFixed(1)}%</strong></article><article><span>Recorded terminations</span><strong>{companyTurnover.terminations}</strong></article><article><span>Average headcount</span><strong>{((companyTurnover.opening + companyTurnover.closing) / 2).toFixed(1)}</strong></article></div>
      <div className="responsive-table"><table><thead><tr><th>Rank</th><th>Store</th><th>Opening</th><th>Closing</th><th>Terminations</th><th>Turnover</th><th>vs. company</th></tr></thead><tbody>{turnoverRows.map((row) => <tr key={row.store.id}><td>{allTurnoverRows.findIndex((candidate) => candidate.store.id === row.store.id) + 1}</td><td><strong>{storeName(row.store.id)}</strong></td><td>{row.opening}</td><td>{row.closing}</td><td>{row.terminations}</td><td><strong>{row.rate.toFixed(1)}%</strong></td><td>{row.rate > companyTurnover.rate ? `${(row.rate - companyTurnover.rate).toFixed(1)} pts above` : `${(companyTurnover.rate - row.rate).toFixed(1)} pts below`}</td></tr>)}</tbody></table></div>
      <small className="data-note">This report begins with the DASH roster baseline. It will become more meaningful as status history accumulates; legacy inactive records are not counted as terminations.</small>
    </section>}

    {profile.role === "admin" && notificationSettings && <section className="panel hr-notification-settings">
      <div className="panel-heading"><div><p className="eyebrow">Administrator-only termination delivery settings</p><h2><Mail size={21} /> HR notification recipients</h2><p>Only DASH administrators can view or change this list. Changes apply to future termination notices.</p></div><span className={`status-pill ${notificationSettings.delivery_mode === "live" ? "completed" : "monitoring"}`}>{notificationSettings.delivery_mode.toUpperCase()} MODE</span></div>
      {notificationSettings.delivery_mode === "live" ? <div className="hr-recipient-grid"><RecipientEditor label="Primary recipients" help="Termination notices are sent directly to these addresses." emails={notificationSettings.live_to_recipients} onChange={(emails) => setNotificationSettings({ ...notificationSettings, live_to_recipients: emails })} /><RecipientEditor label="Copied recipients (CC)" help="These addresses receive a copy of every live termination notice." emails={notificationSettings.live_cc_recipients} onChange={(emails) => setNotificationSettings({ ...notificationSettings, live_cc_recipients: emails })} /></div> : <RecipientEditor label="Test recipients" help="Only these addresses receive notices while test mode is active." emails={notificationSettings.test_recipients} onChange={(emails) => setNotificationSettings({ ...notificationSettings, test_recipients: emails })} />}
      <label className="check-row"><input type="checkbox" checked={notificationSettings.copy_assigned_supervisors} onChange={(event) => setNotificationSettings({ ...notificationSettings, copy_assigned_supervisors: event.target.checked })} /><span><strong>Automatically copy the assigned Area Supervisor</strong><small>Uses current store assignments, so supervisor changes do not require editing this email list.</small></span></label>
      <div className="hr-form-actions"><button className="button primary" disabled={saving} onClick={() => void saveNotificationSettings()}><Save size={17} />{saving ? "Saving…" : "Save recipient list"}</button></div>
    </section>}

    {selected && !showForm && <section className="panel hr-detail-panel">
      <div className="panel-heading"><div><p className="eyebrow">Permanent record</p><h2>{selected.employee_name}</h2><p>{storeName(selected.store_id)} · Incident {formatDate(selected.incident_date)}</p></div><div className="button-row"><button className="button secondary" disabled={printingRecord} onClick={() => void printRecord()}><Printer size={17} />{printingRecord ? "Preparing PDF…" : "Print record"}</button>{!selectedAcknowledgment && selected.action_type !== "termination" && <button className="button primary" onClick={() => startSignatures(selected)}><PenLine size={17} />Collect signatures</button>}{canEdit && !selectedAcknowledgment && <button className="button secondary" onClick={beginEdit}><FilePenLine size={17} />Edit record</button>}{canEdit && selectedAcknowledgment && <button className="button secondary" onClick={beginAmendment}><FilePenLine size={17} />Create amendment</button>}</div></div>
      <div className="hr-record-meta"><span className={`hr-action-pill ${selected.action_type}`}>{actionLabels[selected.action_type]}</span><span className={`status-pill ${selected.status}`}>{selected.status}</span><span>{selected.policy_categories.map((category) => categoryLabels[category] ?? category).join(" · ")}</span><span>Acknowledgment: {selectedAcknowledgment ? selectedAcknowledgment.outcome === "acknowledged" ? "electronically signed" : "refusal witnessed" : selected.acknowledgment_status.replace("_", " ")}</span></div>
      {selected.action_type === "termination" ? <div className="hr-detail-grid"><article><h3>Classification</h3><p>{selected.separation_classification || "—"}</p></article><article><h3>Date terminated</h3><p>{selected.termination_date ? formatDate(selected.termination_date) : formatDate(selected.incident_date)}</p></article><article><h3>Position</h3><p>{selected.employee_position || "—"}</p></article><article><h3>Last date worked</h3><p>{selected.last_date_worked ? formatDate(selected.last_date_worked) : "—"}</p></article><article className="wide"><h3>Reason for separation</h3><p>{selected.separation_reason || selected.incident_summary}</p></article><article className="wide"><h3>Description of circumstances</h3><p>{selected.separation_description || "—"}</p></article><article><h3>Manager signature</h3><p>{selected.manager_signature || "—"}</p></article><article><h3>Signed</h3><p>{selected.manager_signed_at ? formatTimestamp(selected.manager_signed_at) : "—"}</p></article>{selected.confidential_notes && <article className="wide"><h3>Confidential notes</h3><p>{selected.confidential_notes}</p></article>}</div> : <div className="hr-detail-grid"><article><h3>Incident summary</h3><p>{selected.incident_summary}</p></article><article><h3>Action taken</h3><p>{selected.action_taken}</p></article><article><h3>Expectations</h3><p>{selected.expectations || "—"}</p></article><article><h3>Witnesses</h3><p>{selected.witnesses || "—"}</p></article>{selected.confidential_notes && <article className="wide"><h3>Confidential notes</h3><p>{selected.confidential_notes}</p></article>}</div>}
      {selected.amends_action_id && <div className="hr-amendment-note"><FilePenLine size={18} /><span>This is a linked amendment. The original signed record remains unchanged.</span></div>}
      <HrActionPhotos key={selected.id} actionId={selected.id} canAttach={canEdit || (profile.role === "manager" && selected.submitted_by === profile.id)} />
      {selectedAcknowledgment && <div className="hr-signature-certificate"><FileCheck2 size={22} /><div><strong>{selectedAcknowledgment.outcome === "acknowledged" ? "Electronically acknowledged" : "Employee declined · refusal witnessed"}</strong><span>Finalized by {selectedAcknowledgment.manager_name} on {formatTimestamp(selectedAcknowledgment.manager_signed_at)} · Record version {selectedAcknowledgment.record_version}</span><small>SHA-256 {selectedAcknowledgment.document_sha256}</small></div></div>}
      <div className="hr-audit"><History size={19} /><div><strong>Record history</strong><span>Submitted by {selected.submitted_by_name} on {formatTimestamp(selected.created_at)}.</span>{revisions.length === 0 ? <small>No edits have been made.</small> : revisions.map((revision) => <small key={revision.id}>Edited by {revision.changed_by_name} · {formatTimestamp(revision.created_at)}</small>)}</div></div>
    </section>}

    {showForm && <section className="panel hr-form-panel">
      <div className="panel-heading"><div><p className="eyebrow">{amendingActionId ? "Linked amendment" : selected ? "Area Supervisor edit" : "Permanent submission"}</p><h2>{amendingActionId ? `Amend ${form.employee_name}` : selected ? `Update ${selected.employee_name}` : "Document disciplinary action"}</h2><p>{amendingActionId ? "This creates a new linked record. The signed original will remain permanently unchanged." : selected ? "Saving creates an immutable revision. Store and submitter ownership cannot be changed." : "Review carefully before submitting. Managers cannot edit a record after it is saved."}</p></div><AlertTriangle size={28} /></div>
      <div className="hr-form-grid">
        <label>Store<select value={form.store_id} disabled={Boolean(selected)} onChange={(event) => field("store_id", event.target.value)}><option value="">Select store</option>{stores.map((store) => <option key={store.id} value={store.id}>{storeName(store.id)}</option>)}</select></label>
        <label className={form.action_type === "termination" && !form.member_id ? "hr-required-missing" : undefined}>Roster employee <small>{form.action_type === "termination" ? "Required for termination" : "Recommended"}</small><select value={form.member_id} onChange={(event) => selectRosterMember(event.target.value)}><option value="">Enter name manually</option>{members.filter((member) => member.store_id === form.store_id && member.employment_status !== "terminated" && member.employment_status !== "archived").map((member) => <option key={member.id} value={member.id}>{member.display_name}{member.employment_status !== "active" ? ` · ${member.employment_status.replace("_", " ")}` : ""}</option>)}</select></label>
        <label>Employee name<input value={form.employee_name} readOnly={Boolean(form.member_id)} onChange={(event) => field("employee_name", event.target.value)} /></label>
        <label>Employee ID <small>Optional</small><input value={form.employee_identifier} onChange={(event) => field("employee_identifier", event.target.value)} /></label>
        {form.action_type !== "termination" && <label>Incident date<input type="date" value={form.incident_date} onChange={(event) => field("incident_date", event.target.value)} /></label>}
        <label>Action type<select value={form.action_type} onChange={(event) => { const actionType = event.target.value as ActionType; setForm((current) => ({ ...current, action_type: actionType, ...(actionType === "termination" ? { incident_date: current.termination_date || today(), termination_date: current.termination_date || today(), last_date_worked: current.last_date_worked || today() } : {}) })); }}>{Object.entries(actionLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select>{form.action_type === "termination" && <small>Submitting completes the legal separation record, removes the employee from active scheduling, and sends the test-only HR alert.</small>}</label>
        {form.action_type === "termination" ? <>
          <div className="wide hr-termination-notice"><LockKeyhole size={20} /><div><strong>Termination paperwork</strong><span>Required legal fields are preserved with the permanent HR record. Dates print as MM/DD/YYYY.</span></div></div>
          <label className={!form.termination_hire_date ? "hr-required-missing" : undefined}>Hire date<input type="date" value={form.termination_hire_date} onChange={(event) => field("termination_hire_date", event.target.value)} /></label>
          <label className={!form.last_date_worked ? "hr-required-missing" : undefined}>Last date worked<input type="date" value={form.last_date_worked} onChange={(event) => field("last_date_worked", event.target.value)} /></label>
          <label className={!form.termination_date ? "hr-required-missing" : undefined}>Date terminated<input type="date" value={form.termination_date} onChange={(event) => field("termination_date", event.target.value)} /></label>
          <label>Store location<input value={form.store_id ? terminationStoreName(form.store_id) : ""} readOnly /></label>
          <label className={`wide${!form.employee_home_address.trim() ? " hr-required-missing" : ""}`}>Employee home address<textarea rows={2} value={form.employee_home_address} onChange={(event) => field("employee_home_address", event.target.value)} placeholder="Street, city, state, ZIP" /></label>
          <label className={!form.employee_position.trim() ? "hr-required-missing" : undefined}>Employee position<input value={form.employee_position} onChange={(event) => field("employee_position", event.target.value)} /></label>
          <label className={!form.separation_classification ? "hr-required-missing" : undefined}>Classification of separation<select value={form.separation_classification} onChange={(event) => setForm((current) => ({ ...current, separation_classification: event.target.value as SeparationClassification, separation_reasons: [] }))}><option value="">Select classification</option><option value="discharge">Discharge</option><option value="layoff">Layoff</option><option value="resignation">Resignation</option><option value="other">Other</option></select></label>
          {form.separation_classification === "discharge" && <fieldset className={`wide hr-category-selector${form.separation_reasons.length === 0 ? " hr-required-missing" : ""}`}><legend>Reason for discharge <small>Select all that apply</small></legend><div>{["Conduct", "Attendance", "Performance", "Medical", "No Call/No Show"].map((reason) => <label key={reason} className={form.separation_reasons.includes(reason) ? "selected" : ""}><input type="checkbox" checked={form.separation_reasons.includes(reason)} onChange={() => toggleSeparationReason(reason)} /><span>{reason}</span></label>)}</div></fieldset>}
          {form.separation_classification === "resignation" && <fieldset className={`wide hr-category-selector${form.separation_reasons.length === 0 ? " hr-required-missing" : ""}`}><legend>Reason for resignation <small>Select all that apply</small></legend><div>{["Relocation", "New Job", "Personal Reasons", "Retirement", "Medical", "School", "Family"].map((reason) => <label key={reason} className={form.separation_reasons.includes(reason) ? "selected" : ""}><input type="checkbox" checked={form.separation_reasons.includes(reason)} onChange={() => toggleSeparationReason(reason)} /><span>{reason}</span></label>)}</div></fieldset>}
          <label className={`wide${form.separation_description.trim().length < 10 ? " hr-required-missing" : ""}`}>Description of circumstances of separation <small>Minimum 10 characters</small><textarea rows={6} value={form.separation_description} onChange={(event) => field("separation_description", event.target.value)} placeholder="State the facts, dates, prior conversations, and circumstances surrounding the separation." /></label>
          <label className={!form.manager_signature.trim() ? "hr-required-missing" : undefined}>Manager electronic signature<input value={form.manager_signature} onChange={(event) => setForm((current) => ({ ...current, manager_signature: event.target.value, manager_signature_confirmed: false }))} placeholder="Type full legal name" /></label>
          <label className={`hr-signature-confirm${!form.manager_signature_confirmed ? " hr-required-missing" : ""}`}><input type="checkbox" checked={form.manager_signature_confirmed} onChange={(event) => field("manager_signature_confirmed", event.target.checked)} /><span>I certify that typing my name constitutes my electronic signature and that this report is accurate.</span></label>
          <label>Witnesses <small>Optional</small><input value={form.witnesses} onChange={(event) => field("witnesses", event.target.value)} /></label>
        </> : <>
          <fieldset className="wide hr-category-selector"><legend>Policy categories <small>Select all that apply</small></legend><div>{Object.entries(categoryLabels).map(([value, label]) => <label key={value} className={form.policy_categories.includes(value) ? "selected" : ""}><input type="checkbox" checked={form.policy_categories.includes(value)} onChange={() => togglePolicyCategory(value)} /><span>{label}</span></label>)}</div></fieldset>
          <label className="wide">Incident summary<textarea rows={5} value={form.incident_summary} onChange={(event) => field("incident_summary", event.target.value)} placeholder="State the facts, dates, and observed behavior. Avoid assumptions." /></label>
          <label className="wide">Action taken<textarea rows={4} value={form.action_taken} onChange={(event) => field("action_taken", event.target.value)} placeholder="Describe the conversation and disciplinary action issued." /></label>
          <label className="wide">Expected correction<textarea rows={3} value={form.expectations} onChange={(event) => field("expectations", event.target.value)} placeholder="What must change, by when, and how success will be measured." /></label>
          <label>Follow-up date <small>Optional</small><input type="date" min={form.incident_date} value={form.follow_up_date} onChange={(event) => field("follow_up_date", event.target.value)} /></label>
          <label>Witnesses <small>Optional</small><input value={form.witnesses} onChange={(event) => field("witnesses", event.target.value)} /></label>
          <label>Acknowledgment<select value={form.acknowledgment_status} onChange={(event) => field("acknowledgment_status", event.target.value as Acknowledgment)}><option value="pending">Pending</option><option value="acknowledged">Acknowledged</option><option value="declined">Employee declined</option><option value="not_required">Not required</option></select></label>
          <label>Record status<select value={form.status} onChange={(event) => field("status", event.target.value as HrStatus)}><option value="open">Open</option><option value="monitoring">Monitoring</option><option value="completed">Completed</option></select></label>
        </>}
        <label className="wide">Confidential Area Supervisor notes <small>Optional</small><textarea rows={3} value={form.confidential_notes} onChange={(event) => field("confidential_notes", event.target.value)} /></label>
      </div>
      <div className="hr-form-actions"><button className="button secondary" onClick={() => { setShowForm(false); setAmendingActionId(null); }}>Cancel</button><button className="button primary" disabled={saving} onClick={() => void (selected ? saveEdit() : submit())}><Save size={17} />{saving ? "Saving securely…" : selected ? "Save revision" : amendingActionId ? "Submit linked amendment" : "Submit permanent record"}</button></div>
    </section>}

    {signingRecord && <div className="modal-backdrop hr-signing-backdrop" role="dialog" aria-modal="true" aria-label="Electronic signature review"><section className="panel hr-signing-modal">
      <div className="panel-heading"><div><p className="eyebrow">In-person employee review</p><h2>Review and sign</h2><p>{signingRecord.employee_name} · {storeName(signingRecord.store_id)} · {formatDate(signingRecord.incident_date)}</p></div><button className="icon-button" aria-label="Close signature review" disabled={saving} onClick={() => setSigningRecord(null)}><X size={22} /></button></div>
      <div className="hr-signing-review"><article><strong>Incident summary</strong><p>{signingRecord.incident_summary}</p></article><article><strong>Action taken</strong><p>{signingRecord.action_taken}</p></article><article><strong>Expected correction</strong><p>{signingRecord.expectations || "No additional expectations documented."}</p></article></div>
      <div className="hr-signing-choice"><label className={signatureForm.outcome === "acknowledged" ? "selected" : ""}><input type="radio" name="signature-outcome" checked={signatureForm.outcome === "acknowledged"} onChange={() => setSignatureForm(emptySignatureForm(signingRecord.employee_name))} /><span>Employee will sign</span></label><label className={signatureForm.outcome === "refused" ? "selected" : ""}><input type="radio" name="signature-outcome" checked={signatureForm.outcome === "refused"} onChange={() => setSignatureForm({ ...emptySignatureForm(signingRecord.employee_name), outcome: "refused" })} /><span>Employee declined to sign</span></label></div>
      <label>Employee statement <small>Optional; disagreement may be recorded here</small><textarea rows={4} value={signatureForm.employee_statement} onChange={(event) => setSignatureForm((current) => ({ ...current, employee_statement: event.target.value }))} /></label>
      {signatureForm.outcome === "acknowledged" ? <div className="hr-employee-signing"><label className="hr-signature-confirm"><input type="checkbox" checked={signatureForm.employee_consented} onChange={(event) => setSignatureForm((current) => ({ ...current, employee_consented: event.target.checked }))} /><span>I reviewed and received this disciplinary action. My signature acknowledges receipt, not necessarily agreement with its contents. I consent to sign electronically.</span></label><SignaturePad label={`${signatureForm.employee_name} · Employee signature`} value={signatureForm.employee_signature_data} onChange={(value) => setSignatureForm((current) => ({ ...current, employee_signature_data: value }))} /></div> : <div className="hr-refusal-box"><AlertTriangle size={20} /><p>The manager confirms this action was presented to the employee and the employee declined to sign. A witness must observe and sign below.</p><label>Witness full name<input value={signatureForm.witness_name} onChange={(event) => setSignatureForm((current) => ({ ...current, witness_name: event.target.value }))} /></label><SignaturePad label="Witness signature" value={signatureForm.witness_signature_data} onChange={(value) => setSignatureForm((current) => ({ ...current, witness_signature_data: value }))} /></div>}
      <div className="hr-manager-signing"><strong>Manager certification · {profile.fullName}</strong><p>I verified the employee’s identity in person, presented the complete record shown above, and certify that this signature session is accurate.</p><SignaturePad label="Manager signature" value={signatureForm.manager_signature_data} onChange={(value) => setSignatureForm((current) => ({ ...current, manager_signature_data: value }))} /></div>
      <div className="hr-signing-disclosure"><LockKeyhole size={17} /><span>Finalizing captures the exact document version, signatures, time, authenticated manager, device session, and a SHA-256 fingerprint. The signed original cannot be edited.</span></div>
      <div className="hr-form-actions"><button className="button secondary" disabled={saving} onClick={() => setSigningRecord(null)}>Cancel</button><button className="button primary" disabled={saving} onClick={() => void finalizeSignatures()}><ShieldCheck size={17} />{saving ? "Securing signatures…" : "Finalize and permanently lock"}</button></div>
    </section></div>}

  </div>;
}
