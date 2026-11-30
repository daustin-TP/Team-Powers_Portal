import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { DragEvent as ReactDragEvent, PointerEvent as ReactPointerEvent } from "react";
import { AlertTriangle, BookOpenCheck, CalendarClock, Camera, CheckCircle2, ChevronLeft, ChevronRight, ClipboardCheck, History, Pencil, Plus, RotateCcw, Save, Target, Trash2 } from "lucide-react";
import { supabase } from "../lib/supabase";
import { maxPhotoAttachments, photoAccept, preparePhoto, uploadErrorMessage } from "../lib/photoUpload";
import type { Profile } from "../types";
import SupervisorVisitLog from "./SupervisorVisitLog";
import AreaSupervisorExpectations from "./AreaSupervisorExpectations";
import TrainingVisitPhoto, { isTrainingVisit } from "./TrainingVisitPhoto";

type Store = { id: string; name: string; store_number: string | null };
type Supervisor = { id: string; full_name: string; store_id: string | null };
type Visit = {
  id: string;
  supervisor_id: string;
  store_id: string | null;
  visit_date: string;
  start_time: string;
  end_time: string;
  purpose: string;
  notes: string | null;
  status: "tentative" | "confirmed" | "cancelled";
  weekly_plan_id: string | null;
  edited_from_original: boolean;
  last_change_reason: string | null;
  _draft?: boolean;
  _dirty?: boolean;
  _deleted?: boolean;
};
type ChecklistRow = Record<string, boolean>;
type WeeklyPlan = {
  id: string;
  supervisor_id: string;
  week_start: string;
  days_off: string;
  hours_by_day: Record<string, string>;
  rush_shifts: { weeknight_done?: boolean; weeknight_day?: string; weekend_done?: boolean; weekend_day?: string };
  top_priorities: string;
  store_checklist: Record<string, ChecklistRow>;
  notes: string;
  status: "live" | "complete";
  updated_by: string;
  updated_at: string;
};
type KpiRow = { store_id: string; week_end: string; metrics: Record<string, unknown> };
type KpiData = { history?: KpiRow[]; results?: KpiRow[] };
type VisitLogStatus = { schedule_id: string; status: "draft" | "submitted"; completion_percent: number };
type CutTest = { id: string; supervisor_id: string; store_id: string; week_start: string; result: "great" | "remake"; made_by: string; image_path: string; additional_image_paths: string[]; created_at: string };
type WorkspaceView = "current" | "history" | "visits" | "expectations";
type RegionalAction = { id: string; store_id: string; metric: string; note: string; action: string; owner: string; due_date: string; status: "open" | "in_progress" | "done"; outcome: string };
type RegionalPlan = {
  id: string;
  version: number;
  supervisor_id: string;
  week_end: string;
  followup_date: string;
  status: "released" | "closed" | string;
  director_notes: string;
  followup_notes: string;
  actions: RegionalAction[];
  snapshot: { supervisor_name: string; stores: Array<{ id: string; name: string; store_number?: string | null; metrics: Record<string, { value: number | null; goal: number | null }> }> };
};

const days = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const storeChecks = [
  ["area_visit", "Area Supervisor visit"],
  ["game_day_visit", "Game day visit by 4 PM"],
  ["deposits_checked", "Last week’s deposits checked"],
  ["gm_schedule_submitted", "GM schedule submitted"],
  ["schedule_published", "Schedule published"],
] as const;
const visitRequirements = [
  { key: "general", label: "General Supervisor Visits", target: "per-store" as const, match: (purpose: string) => purpose === "General Supervisor Visit", add: "General Supervisor Visit" },
  { key: "opening", label: "Opening visit", target: 1, match: (purpose: string) => purpose === "Opening visit", add: "Opening visit" },
  { key: "closing", label: "Closing visit", target: 1, match: (purpose: string) => purpose === "Closing visit", add: "Closing visit" },
  { key: "closed", label: "Closed visit", target: 1, match: (purpose: string) => purpose === "Closed visit", add: "Closed visit" },
  { key: "rush", label: "Rush observation", target: 1, match: (purpose: string) => purpose === "Rush observation", add: "Rush observation" },
  { key: "game-day", label: "Game Day visits", target: "per-store" as const, match: (purpose: string) => purpose === "Game Day visit", add: "Game Day visit" },
  { key: "feel-good", label: "Feel-good visit", target: 1, match: (purpose: string) => purpose === "Feel-good visit", add: "Feel-good visit" },
];
const visitOptions = ["General Supervisor Visit", "Game Day visit", "Opening visit", "Closing visit", "Closed visit", "Rush observation", "Feel-good visit", "KPI / goal follow-up", "Operations review", "Schedule review", "Training", "Other"];
const connectedLogTypes = new Set(visitOptions.filter((option) => option !== "Other" && !isTrainingVisit(option)));
const timeOptions = Array.from({ length: 88 }, (_, index) => {
  const totalMinutes = (6 * 60 + index * 15) % (24 * 60);
  return `${String(Math.floor(totalMinutes / 60)).padStart(2, "0")}:${String(totalMinutes % 60).padStart(2, "0")}`;
});
const timelineStartMinutes = 7 * 60;
const timelineEndMinutes = 25 * 60;
const timelineRowHeights = { 65: 18, 80: 26, 100: 34 } as const;
const timelineSlots = Array.from({ length: (timelineEndMinutes - timelineStartMinutes) / 30 }, (_, index) => {
  const minutes = timelineStartMinutes + index * 30;
  return { minutes, clock: `${String(Math.floor((minutes % (24 * 60)) / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}` };
});
const metricConfigs = [
  { key: "sales", label: "Sales", source: "royalty_sales", lowerBetter: false, format: "currency" },
  { key: "labor", label: "Labor", source: "labor_percent", lowerBetter: true, format: "percent" },
  { key: "splh", label: "SPLH", source: "splh", lowerBetter: false, format: "currency" },
  { key: "food", label: "Food variance", source: "food_difference_percent", lowerBetter: true, format: "percent" },
  { key: "load", label: "Load", source: "avg_load", lowerBetter: true, format: "number" },
  { key: "adt", label: "ADT", source: "avg_adt", lowerBetter: true, format: "number" },
] as const;
const regionalMetricLabels: Record<string, string> = { sales: "Sales", pcya: "Sales PCYA", labor: "Labor", splh: "SPLH", food: "Food variance", load: "Load", adt: "ADT" };
const regionalMetricFormats: Record<string, string> = { sales: "currency", pcya: "percent", labor: "percent", splh: "currency", food: "percent", load: "number", adt: "number" };

function iso(date: Date) { return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`; }
function fromIso(value: string) { return new Date(`${value}T12:00:00`); }
function addIsoDays(value: string, daysToAdd: number) { const date = fromIso(value); date.setDate(date.getDate() + daysToAdd); return iso(date); }
function monday(value = new Date()) { const date = new Date(value); date.setHours(12, 0, 0, 0); const day = date.getDay(); date.setDate(date.getDate() + (day === 0 ? -6 : 1 - day)); return iso(date); }
function dateLabel(value: string) { return fromIso(value).toLocaleDateString(undefined, { month: "short", day: "numeric" }); }
function timeLabel(value: string) { const [hour, minute] = value.slice(0, 5).split(":").map(Number); return new Date(2000, 0, 1, hour, minute).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }); }
function scheduleMinutes(value: string) { const [hour, minute] = value.slice(0, 5).split(":").map(Number); const total = hour * 60 + minute; return hour < 5 ? total + 24 * 60 : total; }
function scheduleClock(minutes: number) { const normalized = ((minutes % (24 * 60)) + 24 * 60) % (24 * 60); return `${String(Math.floor(normalized / 60)).padStart(2, "0")}:${String(normalized % 60).padStart(2, "0")}`; }
function numberValue(value: unknown) { if (value === null || value === undefined || value === "") return null; const parsed = Number(String(value).replace(/[$,%\s]/g, "")); return Number.isFinite(parsed) ? parsed : null; }
function average(values: number[]) { return values.reduce((sum, value) => sum + value, 0) / values.length; }
function formatMetric(value: number, format: string) { if (format === "currency") return value.toLocaleString(undefined, { style: "currency", currency: "USD", maximumFractionDigits: value > 1000 ? 0 : 2 }); if (format === "percent") return `${(Math.abs(value) <= 1 ? value * 100 : value).toFixed(1)}%`; return value.toFixed(2); }
function regionalMetricValue(value: number | null | undefined, metric: string) { return value === null || value === undefined ? "not available" : formatMetric(value, regionalMetricFormats[metric] ?? "number"); }
function blankPlan(supervisorId: string, weekStart: string): Omit<WeeklyPlan, "id" | "updated_by" | "updated_at"> { return { supervisor_id: supervisorId, week_start: weekStart, days_off: "", hours_by_day: {}, rush_shifts: {}, top_priorities: "", store_checklist: {}, notes: "", status: "live" }; }
function isAllStores(store: Store) { return [store.name, store.store_number].some((value) => /^all\s*stores$/i.test((value ?? "").trim())); }
function regionalPlanApplies(plan: RegionalPlan, weekStart: string, weekEnd: string) {
  const activeFrom = addIsoDays(plan.week_end, 1);
  const activeUntil = [plan.followup_date, ...plan.actions.map((action) => action.due_date)].sort().at(-1) ?? plan.followup_date;
  const hasOpenWork = plan.status === "released" && plan.actions.some((action) => action.status !== "done");
  return activeFrom <= weekEnd && (hasOpenWork || activeUntil >= weekStart);
}

export default function AreaSupervisorDashboard({ profile, initialVisitId }: { profile: Profile; initialVisitId?: string | null }) {
  const isAdmin = profile.role === "admin";
  const [weekStart, setWeekStart] = useState(() => monday());
  const [supervisors, setSupervisors] = useState<Supervisor[]>([]);
  const [supervisorId, setSupervisorId] = useState(profile.role === "supervisor" ? profile.id : "");
  const [stores, setStores] = useState<Store[]>([]);
  const [assignedStoreIds, setAssignedStoreIds] = useState<string[]>([]);
  const [plan, setPlan] = useState<WeeklyPlan | null>(null);
  const [draft, setDraft] = useState(() => blankPlan(profile.id, monday()));
  const [visits, setVisits] = useState<Visit[]>([]);
  const [visitLogStatuses, setVisitLogStatuses] = useState<Record<string, VisitLogStatus>>({});
  const [cutTests, setCutTests] = useState<CutTest[]>([]);
  const [cutTestStore, setCutTestStore] = useState<Store | null>(null);
  const [cutTestDraft, setCutTestDraft] = useState<{ result: "great" | "remake" | ""; made_by: string; photos: File[] }>({ result: "", made_by: "", photos: [] });
  const [cutTestBusy, setCutTestBusy] = useState(false);
  const [cutTestError, setCutTestError] = useState("");
  const [kpi, setKpi] = useState<KpiData>({});
  const [regionalPlans, setRegionalPlans] = useState<RegionalPlan[]>([]);
  const [regionalError, setRegionalError] = useState("");
  const [followupEditor, setFollowupEditor] = useState<{ planId: string; actionId: string; status: RegionalAction["status"]; outcome: string } | null>(null);
  const [followupBusy, setFollowupBusy] = useState(false);
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingVisitId, setEditingVisitId] = useState<string | null>(null);
  const [newVisit, setNewVisit] = useState({ store_id: "", visit_date: monday(), start_time: "09:00", end_time: "12:00", purpose: "General Supervisor Visit", notes: "" });
  const visitHasDetails = newVisit.purpose === "Other" ? Boolean(newVisit.notes.trim()) : Boolean(newVisit.store_id);
  const [trainingPhotoVisit, setTrainingPhotoVisit] = useState<Visit | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [visitDirty, setVisitDirty] = useState(false);
  const [message, setMessage] = useState("");
  const [workspaceView, setWorkspaceView] = useState<WorkspaceView>(() => {
    if (initialVisitId) return "visits";
    const saved = window.sessionStorage.getItem("dashos:supervisor-workspace-view");
    return saved === "history" || saved === "visits" || saved === "expectations" ? saved : "current";
  });
  const [pastPlans, setPastPlans] = useState<WeeklyPlan[]>([]);
  const [visitLogRequest, setVisitLogRequest] = useState(() => ({
    id: window.sessionStorage.getItem("dashos:visit-schedule"),
    sequence: 0,
  }));
  const [timelineZoom, setTimelineZoom] = useState<keyof typeof timelineRowHeights>(() => {
    const saved = Number(window.localStorage.getItem(`dashos:supervisor-timeline-zoom:${profile.id}`));
    return saved === 80 || saved === 100 ? saved : 65;
  });
  const resizeVisitRef = useRef<{ id: string; startY: number; originalEnd: number; lastEnd: number } | null>(null);
  const timelineRowHeight = timelineRowHeights[timelineZoom];

  const weekEnd = addIsoDays(weekStart, 6);
  const storeMap = useMemo(() => new Map(stores.map((store) => [store.id, store])), [stores]);
  const assignedStores = useMemo(() => stores.filter((store) => assignedStoreIds.includes(store.id)), [stores, assignedStoreIds]);
  const storesForVisit = (_purpose: string, currentStoreId?: string | null) => stores.filter((store) => assignedStoreIds.includes(store.id) || store.id === currentStoreId);
  const supervisorName = supervisors.find((item) => item.id === supervisorId)?.full_name ?? profile.fullName;
  const visibleVisits = useMemo(() => visits.filter((visit) => !visit._deleted), [visits]);
  const pendingVisitCount = visits.filter((visit) => visit._draft || visit._dirty || visit._deleted).length;

  const loadSupervisors = useCallback(async () => {
    if (!supabase) return;
    const query = supabase.from("profiles").select("id,full_name,store_id").eq("role", "supervisor").eq("active", true).order("full_name");
    const { data, error } = isAdmin ? await query : await query.eq("id", profile.id);
    if (error) { setMessage(error.message); return; }
    const rows = (data ?? []) as Supervisor[];
    setSupervisors(rows);
    setSupervisorId((current) => current || rows[0]?.id || profile.id);
  }, [isAdmin, profile.id]);

  const load = useCallback(async (showLoading = true) => {
    if (!supabase || !supervisorId) return;
    if (showLoading) setLoading(true);
    const selectedSupervisor = supervisors.find((item) => item.id === supervisorId);
    const [storeResult, assignmentResult, planResult, visitResult, visitLogResult, cutTestResult, historyResult, kpiResult, regionalResult] = await Promise.all([
      supabase.from("stores").select("id,name,store_number").eq("active", true).order("name"),
      supabase.from("profile_store_assignments").select("store_id").eq("profile_id", supervisorId),
      supabase.from("supervisor_weekly_plans").select("id,supervisor_id,week_start,days_off,hours_by_day,rush_shifts,top_priorities,store_checklist,notes,status,updated_by,updated_at").eq("supervisor_id", supervisorId).eq("week_start", weekStart).maybeSingle(),
      supabase.from("supervisor_visit_schedules").select("id,supervisor_id,store_id,visit_date,start_time,end_time,purpose,notes,status,weekly_plan_id,edited_from_original,last_change_reason").eq("supervisor_id", supervisorId).gte("visit_date", weekStart).lte("visit_date", weekEnd).neq("status", "cancelled").order("visit_date").order("start_time"),
      supabase.from("supervisor_visit_logs").select("schedule_id,status,completion_percent").eq("supervisor_id", supervisorId).gte("visit_date", weekStart).lte("visit_date", weekEnd).not("schedule_id", "is", null),
      supabase.from("supervisor_cut_tests").select("id,supervisor_id,store_id,week_start,result,made_by,image_path,additional_image_paths,created_at").eq("supervisor_id", supervisorId).eq("week_start", weekStart).order("created_at", { ascending: false }),
      supabase.from("supervisor_weekly_plans").select("id,supervisor_id,week_start,days_off,hours_by_day,rush_shifts,top_priorities,store_checklist,notes,status,updated_by,updated_at").eq("supervisor_id", supervisorId).order("week_start", { ascending: false }).limit(52),
      supabase.functions.invoke("kpi-dashboard", { body: { week_end: addIsoDays(weekStart, -1) } }),
      supabase.functions.invoke("kpi-plans", { body: { action: "list" } }),
    ]);
    const firstError = [storeResult.error, assignmentResult.error, planResult.error, visitResult.error, visitLogResult.error, cutTestResult.error, historyResult.error].find(Boolean);
    if (firstError) { setMessage(firstError.message); setLoading(false); return; }
    const nextStores = ((storeResult.data ?? []) as Store[]).filter((store) => !isAllStores(store));
    const assigned = new Set((assignmentResult.data ?? []).map((row) => row.store_id));
    if (selectedSupervisor?.store_id) assigned.add(selectedSupervisor.store_id);
    setStores(nextStores);
    setAssignedStoreIds([...assigned]);
    const savedPlan = planResult.data as WeeklyPlan | null;
    setPlan(savedPlan);
    setDraft(savedPlan ?? blankPlan(supervisorId, weekStart));
    setVisits((visitResult.data ?? []) as Visit[]);
    setVisitLogStatuses(Object.fromEntries(((visitLogResult.data ?? []) as VisitLogStatus[]).map((item) => [item.schedule_id, item])));
    setCutTests((cutTestResult.data ?? []) as CutTest[]);
    setPastPlans((historyResult.data ?? []) as WeeklyPlan[]);
    setKpi((kpiResult.data?.ok ? kpiResult.data : {}) as KpiData);
    if (regionalResult.error || !regionalResult.data?.ok) {
      setRegionalPlans([]);
      setRegionalError(regionalResult.data?.error || regionalResult.error?.message || "KPI action plans could not be loaded.");
    } else {
      setRegionalPlans(((regionalResult.data.plans ?? []) as RegionalPlan[]).filter((item) => item.supervisor_id === supervisorId && (isAdmin || ["released", "closed"].includes(item.status))));
      setRegionalError("");
    }
    const firstStore = nextStores.find((store) => assigned.has(store.id));
    setNewVisit((current) => ({ ...current, store_id: assigned.has(current.store_id) ? current.store_id : (firstStore?.id ?? ""), visit_date: current.visit_date >= weekStart && current.visit_date <= weekEnd ? current.visit_date : weekStart }));
    setDirty(false);
    setVisitDirty(false);
    setLoading(false);
  }, [isAdmin, supervisorId, supervisors, weekStart, weekEnd]);

  useEffect(() => { void loadSupervisors(); }, [loadSupervisors]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => { window.sessionStorage.setItem("dashos:supervisor-workspace-view", workspaceView); }, [workspaceView]);
  useEffect(() => { window.localStorage.setItem(`dashos:supervisor-timeline-zoom:${profile.id}`, String(timelineZoom)); }, [profile.id, timelineZoom]);
  useEffect(() => {
    if (!supabase || !supervisorId) return;
    const client = supabase;
    const channel = client.channel(`area-supervisor-planner-${supervisorId}-${weekStart}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "supervisor_weekly_plans" }, () => { if (!dirty && !visitDirty) void load(false); })
      .on("postgres_changes", { event: "*", schema: "public", table: "supervisor_visit_schedules" }, () => { if (!dirty && !visitDirty) void load(false); })
      .on("postgres_changes", { event: "*", schema: "public", table: "supervisor_visit_logs" }, () => { if (!dirty && !visitDirty) void load(false); })
      .on("postgres_changes", { event: "*", schema: "public", table: "supervisor_cut_tests" }, () => { if (!dirty && !visitDirty) void load(false); })
      .subscribe();
    return () => { void client.removeChannel(channel); };
  }, [dirty, load, supervisorId, visitDirty, weekStart]);

  const changeDraft = (patch: Partial<typeof draft>) => { setDraft((current) => ({ ...current, ...patch })); setDirty(true); };
  const changePlanningContext = (change: () => void) => {
    if ((dirty || visitDirty) && !window.confirm("You have unsaved planner changes. Leave this week and discard them?")) return;
    change();
  };
  const savePlan = async (status = draft.status) => {
    if (!supabase || !supervisorId) return null;
    setBusy(true); setMessage("");
    const payload = { supervisor_id: supervisorId, week_start: weekStart, days_off: draft.days_off, hours_by_day: draft.hours_by_day, rush_shifts: draft.rush_shifts, top_priorities: draft.top_priorities, store_checklist: draft.store_checklist, notes: draft.notes, status, updated_by: profile.id };
    const query = plan
      ? supabase.from("supervisor_weekly_plans").update(payload).eq("id", plan.id)
      : supabase.from("supervisor_weekly_plans").insert({ ...payload, created_by: profile.id });
    const { data, error } = await query.select("id,supervisor_id,week_start,days_off,hours_by_day,rush_shifts,top_priorities,store_checklist,notes,status,updated_by,updated_at").single();
    setBusy(false);
    if (error) { setMessage(error.message); return null; }
    setPlan(data as WeeklyPlan); setDraft(data as WeeklyPlan); setDirty(false);
    setMessage(status === "complete" ? "Week marked complete. It remains editable as plans change." : "Weekly planner saved.");
    return data as WeeklyPlan;
  };

  const openAddVisit = (purpose = "General Supervisor Visit", visitDate = weekStart, startTime?: string) => {
    const eligibleStores = storesForVisit(purpose);
    const nextStart = startTime ?? newVisit.start_time;
    const nextEnd = startTime ? scheduleClock(Math.min(scheduleMinutes(startTime) + 60, timelineEndMinutes)) : newVisit.end_time;
    setEditingVisitId(null);
    setNewVisit((current) => ({ ...current, purpose, notes: "", visit_date: visitDate, start_time: nextStart, end_time: nextEnd, store_id: eligibleStores.some((store) => store.id === current.store_id) ? current.store_id : (eligibleStores[0]?.id ?? "") }));
    setEditorOpen(true);
  };
  const openEditVisit = (visit: Visit) => {
    setEditingVisitId(visit.id);
    setNewVisit({ store_id: visit.store_id ?? "", visit_date: visit.visit_date, start_time: visit.start_time.slice(0, 5), end_time: visit.end_time.slice(0, 5), purpose: isTrainingVisit(visit.purpose) ? "Training" : visit.purpose, notes: visit.notes ?? "" });
    setEditorOpen(true);
  };
  const addVisit = () => {
    if (!visitHasDetails || scheduleMinutes(newVisit.end_time) <= scheduleMinutes(newVisit.start_time)) return;
    const details = { ...newVisit, store_id: newVisit.purpose === "Other" ? null : newVisit.store_id, notes: newVisit.notes.trim() };
    if (editingVisitId) {
      const original = visits.find((visit) => visit.id === editingVisitId);
      const changed = Boolean(original && ["store_id", "visit_date", "start_time", "end_time", "purpose", "notes"].some((key) => String(original[key as keyof Visit] ?? "").slice(0, key.includes("time") ? 5 : undefined) !== String(details[key as keyof typeof details] ?? "")));
      const reason = original && !original._draft && changed ? window.prompt("Why did the planned visit change? (optional)") ?? "" : original?.last_change_reason ?? "";
      editVisit(editingVisitId, { ...details, last_change_reason: reason });
      setEditorOpen(false);
      setEditingVisitId(null);
      setMessage("Visit updated on the weekly board. Select Save all updates when the plan is ready.");
      return;
    }
    const stagedVisit: Visit = { id: crypto.randomUUID(), ...details, supervisor_id: supervisorId, weekly_plan_id: plan?.id ?? null, status: "tentative", edited_from_original: false, last_change_reason: null, _draft: true, _dirty: true };
    setVisits((current) => [...current, stagedVisit].sort((left, right) => left.visit_date.localeCompare(right.visit_date) || scheduleMinutes(left.start_time) - scheduleMinutes(right.start_time)));
    setVisitDirty(true);
    setEditorOpen(false);
    setMessage("Visit added to the weekly board. Select Save schedule updates when the week is ready.");
  };
  const editVisit = (visitId: string, patch: Partial<Visit>) => {
    setVisits((current) => current.map((item) => item.id === visitId ? { ...item, ...patch, _dirty: true } : item));
    setVisitDirty(true);
  };
  const stageVisitAt = (purpose: string, visitDate: string, startTime: string) => {
    if (purpose === "Other") { openAddVisit(purpose, visitDate, startTime); return; }
    const eligibleStores = storesForVisit(purpose);
    if (!eligibleStores.length) { setMessage("No assigned store is available for this visit type."); return; }
    const stagedVisit: Visit = {
      id: crypto.randomUUID(), supervisor_id: supervisorId, store_id: eligibleStores[0].id, visit_date: visitDate,
      start_time: startTime, end_time: scheduleClock(Math.min(scheduleMinutes(startTime) + 60, timelineEndMinutes)),
      purpose, notes: "", weekly_plan_id: plan?.id ?? null, status: "tentative", edited_from_original: false,
      last_change_reason: null, _draft: true, _dirty: true,
    };
    setVisits((current) => [...current, stagedVisit].sort((left, right) => left.visit_date.localeCompare(right.visit_date) || scheduleMinutes(left.start_time) - scheduleMinutes(right.start_time)));
    setVisitDirty(true);
    setMessage(`${purpose} placed at ${timeLabel(startTime)}. Tap the visit to confirm its store or adjust its details, then save the schedule.`);
  };
  const placeVisitInSlot = (event: ReactDragEvent, visitDate: string, startTime: string) => {
    event.preventDefault();
    const scheduledVisitId = event.dataTransfer.getData("text/scheduled-visit");
    if (scheduledVisitId) {
      const visit = visits.find((item) => item.id === scheduledVisitId);
      if (!visit) return;
      const duration = Math.max(30, scheduleMinutes(visit.end_time) - scheduleMinutes(visit.start_time));
      const nextEnd = scheduleClock(Math.min(scheduleMinutes(startTime) + duration, timelineEndMinutes));
      editVisit(visit.id, { visit_date: visitDate, start_time: startTime, end_time: nextEnd, edited_from_original: visit.edited_from_original || !visit._draft, last_change_reason: visit._draft ? visit.last_change_reason : "Moved on the weekly timeline" });
      setMessage("Visit moved on the working timeline. Save schedule updates when the week is ready.");
      return;
    }
    const purpose = event.dataTransfer.getData("text/visit-purpose");
    if (purpose) stageVisitAt(purpose, visitDate, startTime);
  };
  const resizeVisit = (event: ReactPointerEvent<HTMLButtonElement>, visit: Visit) => {
    const active = resizeVisitRef.current;
    if (!active || active.id !== visit.id) return;
    const slotChange = Math.round((event.clientY - active.startY) / timelineRowHeight);
    const minimumEnd = scheduleMinutes(visit.start_time) + 30;
    const nextEnd = Math.max(minimumEnd, Math.min(active.originalEnd + slotChange * 30, timelineEndMinutes));
    if (nextEnd === active.lastEnd) return;
    active.lastEnd = nextEnd;
    editVisit(visit.id, { end_time: scheduleClock(nextEnd), edited_from_original: visit.edited_from_original || !visit._draft, last_change_reason: visit._draft ? visit.last_change_reason : "Duration adjusted on the weekly timeline" });
  };
  const selectVisitType = (visit: Visit, purpose: string) => {
    editVisit(visit.id, { purpose, store_id: purpose === "Other" ? null : visit.store_id ?? storesForVisit(purpose)[0]?.id ?? null });
    if (!connectedLogTypes.has(purpose)) return;
    setMessage(`${purpose} has a connected visit log. Save the schedule, then use Complete visit log after the visit.`);
  };
  const openScheduledVisitLog = (visit: Visit) => {
    if (visit._draft || visit._dirty) {
      setMessage("Save the scheduled visit first so its log can stay linked to the weekly plan.");
      return;
    }
    setVisitLogRequest((previous) => ({ id: visit.id, sequence: previous.sequence + 1 }));
    setWorkspaceView("visits");
  };
  const cancelVisit = (visit: Visit) => {
    if (!window.confirm("Remove this visit from the working week? Saved visits remain in the audit history after updates are saved.")) return;
    if (visit._draft) {
      setVisits((current) => current.filter((item) => item.id !== visit.id));
      setVisitDirty(true);
      return;
    }
    const reason = window.prompt("Why did the plan change? (optional)") ?? "";
    editVisit(visit.id, { _deleted: true, last_change_reason: reason });
    setMessage("Visit removed from the weekly board. Select Save schedule updates to confirm the change.");
  };
  const saveVisitUpdates = async () => {
    if (!supabase || (!visitDirty && !dirty)) return;
    if (visits.some(visit => visit._dirty && !visit._deleted &&
      (visit.purpose === "Other" ? !visit.notes?.trim() : !visit.store_id))) {
      setMessage("Enter an activity for each Other entry and choose a store for each store visit.");
      return;
    }
    const client = supabase;
    let savedPlan = plan;
    if (!savedPlan || dirty) savedPlan = await savePlan();
    if (!savedPlan) return;
    setBusy(true);
    setMessage("");
    const drafts = visits.filter((visit) => visit._draft && !visit._deleted);
    const changed = visits.filter((visit) => !visit._draft && visit._dirty && !visit._deleted);
    const removed = visits.filter((visit) => !visit._draft && visit._deleted);
    const insertPayload = drafts.map((visit) => ({ id: visit.id, supervisor_id: supervisorId, store_id: visit.purpose === "Other" ? null : visit.store_id, visit_date: visit.visit_date, start_time: visit.start_time.slice(0, 5), end_time: visit.end_time.slice(0, 5), purpose: visit.purpose, notes: visit.notes?.trim(), weekly_plan_id: savedPlan?.id ?? null, status: "tentative", created_by: profile.id, updated_by: profile.id }));
    const results = await Promise.all([
      insertPayload.length ? client.from("supervisor_visit_schedules").upsert(insertPayload, { onConflict: "id" }) : Promise.resolve({ error: null }),
      ...changed.map((visit) => client.from("supervisor_visit_schedules").update({ store_id: visit.purpose === "Other" ? null : visit.store_id, visit_date: visit.visit_date, start_time: visit.start_time.slice(0, 5), end_time: visit.end_time.slice(0, 5), purpose: visit.purpose, notes: visit.notes?.trim(), weekly_plan_id: savedPlan?.id ?? visit.weekly_plan_id, last_change_reason: visit.last_change_reason, updated_by: profile.id }).eq("id", visit.id)),
      ...(removed.length ? [client.from("supervisor_visit_schedules").update({ status: "cancelled", updated_by: profile.id }).in("id", removed.map((visit) => visit.id))] : []),
    ]);
    const error = results.find((result) => result.error)?.error;
    setBusy(false);
    if (error) { setMessage(error.message); return; }
    setMessage("Weekly visit updates saved. Connected visit logs are ready from each scheduled visit.");
    await load(false);
  };

  const kpiFocus = useMemo(() => {
    const assigned = new Set(assignedStoreIds);
    const history = (kpi.history ?? []).filter((row) => assigned.has(row.store_id)).sort((a, b) => a.week_end.localeCompare(b.week_end));
    const latestByStore = new Map<string, KpiRow>();
    for (const row of [...history, ...(kpi.results ?? []).filter((item) => assigned.has(item.store_id))]) latestByStore.set(row.store_id, row);
    const storeScores = new Map<string, number>();
    for (const metric of metricConfigs) {
      const rows = [...latestByStore.values()].map((row) => ({ store_id: row.store_id, value: numberValue(row.metrics[metric.source]) })).filter((row): row is { store_id: string; value: number } => row.value !== null);
      rows.sort((a, b) => metric.lowerBetter ? b.value - a.value : a.value - b.value);
      rows.slice(0, 2).forEach((row, index) => storeScores.set(row.store_id, (storeScores.get(row.store_id) ?? 0) + (2 - index)));
    }
    const bottom = [...storeScores.entries()].sort((a, b) => b[1] - a[1]).slice(0, 2).map(([storeId, score]) => ({ storeId, score }));
    const trends: Array<{ storeId: string; label: string; oldValue: number; newValue: number; format: string; severity: number }> = [];
    for (const storeId of assigned) {
      const rows = history.filter((row) => row.store_id === storeId);
      for (const metric of metricConfigs) {
        const values = rows.map((row) => numberValue(row.metrics[metric.source])).filter((value): value is number => value !== null).slice(-6);
        if (values.length < 4) continue;
        const oldValue = average(values.slice(-4, -2)); const newValue = average(values.slice(-2));
        const worsening = metric.lowerBetter ? newValue > oldValue : newValue < oldValue;
        const severity = Math.abs(newValue - oldValue) / Math.max(Math.abs(oldValue), 0.01);
        if (worsening && severity >= 0.01) trends.push({ storeId, label: metric.label, oldValue, newValue, format: metric.format, severity });
      }
    }
    return { bottom, trends: trends.sort((a, b) => b.severity - a.severity).slice(0, 5) };
  }, [assignedStoreIds, kpi]);

  const applicableRegionalPlans = useMemo(() => regionalPlans.filter((item) => regionalPlanApplies(item, weekStart, weekEnd)).sort((a, b) => b.week_end.localeCompare(a.week_end)), [regionalPlans, weekEnd, weekStart]);
  const regionalActionSnapshots = useMemo(() => applicableRegionalPlans.flatMap((regionalPlan) => regionalPlan.actions.map((action) => ({ regionalPlan, action }))).sort((left, right) => {
    const statusOrder = { open: 0, in_progress: 1, done: 2 };
    return statusOrder[left.action.status] - statusOrder[right.action.status] || left.action.due_date.localeCompare(right.action.due_date);
  }), [applicableRegionalPlans]);

  const saveRegionalFollowup = async () => {
    if (!supabase || !followupEditor) return;
    const regionalPlan = regionalPlans.find((item) => item.id === followupEditor.planId);
    if (!regionalPlan) return;
    setFollowupBusy(true);
    setRegionalError("");
    const actions = regionalPlan.actions.map((action) => action.id === followupEditor.actionId ? { ...action, status: followupEditor.status, outcome: followupEditor.outcome } : action);
    const { data, error } = await supabase.functions.invoke("kpi-plans", { body: { action: "save", id: regionalPlan.id, version: regionalPlan.version, status: regionalPlan.status, actions, followup_notes: regionalPlan.followup_notes ?? "" } });
    setFollowupBusy(false);
    if (error || !data?.ok) {
      setRegionalError(data?.error || error?.message || "The KPI follow-up could not be saved.");
      return;
    }
    setRegionalPlans((current) => current.map((item) => item.id === regionalPlan.id ? data.plan as RegionalPlan : item));
    setFollowupEditor(null);
    setMessage("KPI action progress saved from the Area Supervisor dashboard.");
    window.dispatchEvent(new CustomEvent("dashos:kpi-followup-changed"));
  };

  const openCutTest = (store: Store) => {
    setCutTestStore(store);
    setCutTestDraft({ result: "", made_by: "", photos: [] });
    setCutTestError("");
    setMessage("");
  };

  const chooseCutTestPhotos = (input: HTMLInputElement) => {
    const selected = Array.from(input.files ?? []);
    input.value = "";
    if (!selected.length) return;
    setCutTestDraft(current => ({ ...current, photos: [...current.photos, ...selected].slice(0, maxPhotoAttachments) }));
    setCutTestError(cutTestDraft.photos.length + selected.length > maxPhotoAttachments ? `A cut test can have up to ${maxPhotoAttachments} photos.` : "");
  };

  const saveCutTest = async () => {
    if (!supabase || cutTestBusy || !cutTestStore || !cutTestDraft.result || !cutTestDraft.made_by.trim() || !cutTestDraft.photos.length) return;
    setCutTestBusy(true);
    setCutTestError("");
    const uploadedPaths: string[] = [];
    try {
      for (const photo of cutTestDraft.photos) {
        const ready = await preparePhoto(photo);
        const safeName = ready.name.replace(/[^a-z0-9._-]/gi, "-");
        const path = `${profile.id}/cut-tests/${weekStart}/${cutTestStore.id}/${crypto.randomUUID()}-${safeName}`;
        const uploaded = await supabase.storage.from("supervisor-visit-photos").upload(path, ready, { contentType: ready.type, upsert: false });
        if (uploaded.error) throw uploaded.error;
        uploadedPaths.push(path);
      }
      const { data, error } = await supabase.from("supervisor_cut_tests").insert({
        supervisor_id: supervisorId,
        store_id: cutTestStore.id,
        week_start: weekStart,
        result: cutTestDraft.result,
        made_by: cutTestDraft.made_by.trim(),
        image_path: uploadedPaths[0],
        additional_image_paths: uploadedPaths.slice(1),
        created_by: profile.id,
      }).select("id,supervisor_id,store_id,week_start,result,made_by,image_path,additional_image_paths,created_at").single();
      if (error || !data) throw error ?? new Error("The cut test could not be saved.");
      setCutTests((current) => [data as CutTest, ...current]);
      setCutTestStore(null);
      setCutTestDraft({ result: "", made_by: "", photos: [] });
      setMessage(`Cut test saved for ${cutTestStore.name}. Additional tests can be added at any time.`);
    } catch (error) {
      if (uploadedPaths.length) await supabase.storage.from("supervisor-visit-photos").remove(uploadedPaths);
      setCutTestError(uploadErrorMessage(error, "The cut test could not be saved."));
    } finally {
      setCutTestBusy(false);
    }
  };

  const planUpdatedBy = supervisors.find((item) => item.id === plan?.updated_by)?.full_name ?? (plan?.updated_by === profile.id ? profile.fullName : "leadership");
  return <div className="page area-supervisor-dashboard">
    <div className="page-heading supervisor-dashboard-heading">
      <div><p className="eyebrow">Director &amp; Area Supervisor workspace</p><h1>Weekly Visit Dashboard</h1><p>Plan the week, adjust it live, and connect store priorities to visits and follow-up.</p></div>
      <div className="supervisor-week-controls">
        {isAdmin && <label>Area Supervisor<select value={supervisorId} onChange={(event) => { const nextId = event.target.value; changePlanningContext(() => setSupervisorId(nextId)); }}>{supervisors.map((item) => <option key={item.id} value={item.id}>{item.full_name}</option>)}</select></label>}
        <div className="week-stepper"><button className="icon-button" aria-label="Previous week" onClick={() => changePlanningContext(() => setWeekStart(addIsoDays(weekStart, -7)))}><ChevronLeft /></button><label>Week of<input type="date" value={weekStart} onChange={(event) => { const nextWeek = monday(fromIso(event.target.value)); changePlanningContext(() => setWeekStart(nextWeek)); }}/></label><button className="icon-button" aria-label="Next week" onClick={() => changePlanningContext(() => setWeekStart(addIsoDays(weekStart, 7)))}><ChevronRight /></button></div>
      </div>
    </div>
    <nav className="supervisor-workspace-tabs" aria-label="Area Supervisor workspace views">
      <button className={workspaceView === "current" ? "active" : ""} onClick={() => setWorkspaceView("current")}><CalendarClock size={18}/>Current week</button>
      <button className={workspaceView === "history" ? "active" : ""} onClick={() => setWorkspaceView("history")}><History size={18}/>Past weeks</button>
      <button className={workspaceView === "visits" ? "active" : ""} onClick={() => { setVisitLogRequest((previous) => ({ id: null, sequence: previous.sequence + 1 })); setWorkspaceView("visits"); }}><ClipboardCheck size={18}/>Visit logs</button>
      <button className={workspaceView === "expectations" ? "active" : ""} onClick={() => setWorkspaceView("expectations")}><BookOpenCheck size={18}/>Expectations</button>
    </nav>
    {message && <p className="inline-message">{message}</p>}
    {workspaceView === "expectations" ? <AreaSupervisorExpectations/> : workspaceView === "visits" ? <div className="supervisor-workspace-embedded"><SupervisorVisitLog key={visitLogRequest.sequence} profile={profile} initialScheduleId={visitLogRequest.id} initialVisitId={visitLogRequest.sequence === 0 ? initialVisitId : null}/></div> : workspaceView === "history" ? <section className="panel supervisor-plan-history">
      <div className="table-toolbar"><div><p className="eyebrow">Weekly planner history</p><h2>{supervisorName}’s prior weeks</h2><p>Open any saved week to review it or continue making updates.</p></div></div>
      {pastPlans.length ? <div className="supervisor-history-list">{pastPlans.map((item) => <article key={item.id}><div><strong>{dateLabel(item.week_start)}–{dateLabel(addIsoDays(item.week_start, 6))}</strong><span className={`status-pill ${item.status}`}>{item.status === "complete" ? "Complete" : "Live"}</span></div><p>{item.top_priorities || item.notes || "No priorities or notes were entered."}</p><small>Updated {new Date(item.updated_at).toLocaleString()}</small><button className="button secondary compact" onClick={() => { setWeekStart(item.week_start); setWorkspaceView("current"); }}>Open week</button></article>)}</div> : <div className="activity-empty">No saved weekly plans yet.</div>}
    </section> : loading ? <section className="panel activity-empty">Loading {supervisorName}’s weekly planner…</section> : <>
      <section className="supervisor-kpi-focus">
        <article className="panel regional-area-focus"><header><Target /><div><span>Area focus</span><strong>{regionalActionSnapshots.length ? "Director action plan" : "Bottom-store attention"}</strong></div>{regionalActionSnapshots.length > 0 && <em>{applicableRegionalPlans.some((item) => item.status === "director_review") ? "Awaiting Director" : `${regionalActionSnapshots.filter((item) => item.action.status !== "done").length} open`}</em>}</header>{regionalActionSnapshots.length ? <><div className="regional-focus-context"><small>Applies to {dateLabel(weekStart)}–{dateLabel(weekEnd)}</small>{applicableRegionalPlans[0]?.director_notes && <p>{applicableRegionalPlans[0].director_notes}</p>}</div><div className="regional-focus-actions">{regionalActionSnapshots.slice(0, 3).map(({ regionalPlan, action }) => { const snapshotStore = regionalPlan.snapshot.stores.find((store) => store.id === action.store_id); const metric = snapshotStore?.metrics[action.metric]; const released = regionalPlan.status === "released"; return <button type="button" disabled={!released} key={`${regionalPlan.id}-${action.id}`} className={`regional-focus-action ${action.status} ${released ? "" : "pending-release"}`} onClick={() => released && setFollowupEditor({ planId: regionalPlan.id, actionId: action.id, status: action.status, outcome: action.outcome })}><span><b>{snapshotStore?.name ?? storeMap.get(action.store_id)?.name ?? "Assigned store"} · {regionalMetricLabels[action.metric] ?? action.metric}</b><em>{!released ? "Director review" : action.status === "in_progress" ? "In progress" : action.status === "done" ? "Done" : action.due_date < iso(new Date()) ? "Past due" : "Open"}</em></span><p>{action.action || action.note || "Review this KPI concern with the store."}</p><small>{metric ? `Baseline ${regionalMetricValue(metric.value, action.metric)} → Goal ${regionalMetricValue(metric.goal, action.metric)}` : "KPI action"} · Due {dateLabel(action.due_date)}</small></button>; })}</div>{regionalActionSnapshots.length > 3 && <span className="regional-more-actions">+ {regionalActionSnapshots.length - 3} more action{regionalActionSnapshots.length - 3 === 1 ? "" : "s"} in this plan</span>}</> : <>{kpiFocus.bottom.length ? kpiFocus.bottom.map((item) => <div className="focus-store" key={item.storeId}><b>{storeMap.get(item.storeId)?.name} {storeMap.get(item.storeId)?.store_number}</b><small>Appears near the bottom across {item.score} current KPI comparisons</small></div>) : <p>More KPI history is needed for this week.</p>}</>}{regionalError && <small className="regional-focus-error">{regionalError}</small>}</article>
        <article className="panel"><header><AlertTriangle /><div><span>Trend watch</span><strong>Moving the wrong direction</strong></div></header>{kpiFocus.trends.length ? kpiFocus.trends.map((trend) => <div className="trend-warning" key={`${trend.storeId}-${trend.label}`}><b>{storeMap.get(trend.storeId)?.name} · {trend.label}</b><small>{formatMetric(trend.oldValue, trend.format)} → {formatMetric(trend.newValue, trend.format)} over the latest four reported weeks</small></div>) : <p>No clear negative four-week trends in the available results.</p>}</article>
      </section>

      <section className="panel weekly-planner-sheet">
        <header className="weekly-planner-title"><div><p className="eyebrow">Team Powers weekly checklist</p><h2>{supervisorName} · {dateLabel(weekStart)}–{dateLabel(weekEnd)}</h2></div><span className={`status-pill ${draft.status}`}>{draft.status === "complete" ? "Week complete" : "Live plan"}</span></header>
        <div className="supervisor-timeline-help"><span><b>Drag</b> a required visit into its time.</span><span><b>Move</b> a visit by dragging its card.</span><span><b>Stretch</b> the bottom handle in 30-minute steps.</span><div className="timeline-zoom-controls" aria-label="Weekly schedule size"><b>Schedule size</b>{([65, 80, 100] as const).map((value) => <button type="button" className={timelineZoom === value ? "active" : ""} aria-pressed={timelineZoom === value} title={value === 65 ? "Compact overview" : value === 80 ? "Standard size" : "Large text"} onClick={() => setTimelineZoom(value)} key={value}>{value}%</button>)}</div></div>
        <div className={`supervisor-timeline-scroll timeline-zoom-${timelineZoom}`}><div className="supervisor-timeline-grid">
          <div className="timeline-corner">Time</div>
          {days.map((day, index) => { const visitDate = addIsoDays(weekStart, index); return <header className="timeline-day-heading" key={day}><div><strong>{day}</strong><small>{dateLabel(visitDate)}</small></div><button className="icon-button" type="button" aria-label={`Add visit on ${day}`} onClick={() => openAddVisit("General Supervisor Visit", visitDate, "09:00")}><Plus size={15}/></button><label>Planned hours<input value={draft.hours_by_day[day] ?? ""} onChange={(event) => changeDraft({ hours_by_day: { ...draft.hours_by_day, [day]: event.target.value } })} placeholder="Optional" /></label></header>; })}
          <div className="timeline-time-lane">{timelineSlots.map((slot) => <div style={{ height: timelineRowHeight }} className={slot.minutes % 60 === 0 ? "hour" : "half-hour"} key={slot.minutes}>{slot.minutes % 60 === 0 ? timeLabel(slot.clock) : ""}</div>)}</div>
          {days.map((day, index) => {
            const visitDate = addIsoDays(weekStart, index);
            const dayVisits = visibleVisits.filter((visit) => visit.visit_date === visitDate).sort((left, right) => scheduleMinutes(left.start_time) - scheduleMinutes(right.start_time));
            return <section className="timeline-day-lane" style={{ height: timelineSlots.length * timelineRowHeight }} key={day} aria-label={`${day} schedule`}>{timelineSlots.map((slot) => <button type="button" style={{ height: timelineRowHeight }} className={slot.minutes % 60 === 0 ? "timeline-slot hour" : "timeline-slot half-hour"} key={slot.minutes} aria-label={`Add visit ${day} at ${timeLabel(slot.clock)}`} onClick={() => openAddVisit("General Supervisor Visit", visitDate, slot.clock)} onDragOver={(event) => { event.preventDefault(); event.currentTarget.classList.add("drag-over"); }} onDragLeave={(event) => event.currentTarget.classList.remove("drag-over")} onDrop={(event) => { event.currentTarget.classList.remove("drag-over"); placeVisitInSlot(event, visitDate, slot.clock); }}/>) }
              {dayVisits.map((visit) => {
                const log = visitLogStatuses[visit.id];
                const state = visit._draft || visit._dirty ? "unsaved" : log?.status === "submitted" ? "completed" : log?.status === "draft" ? "started" : "planned";
                const top = Math.max(0, (scheduleMinutes(visit.start_time) - timelineStartMinutes) / 30 * timelineRowHeight);
                const height = Math.max(timelineRowHeight, (scheduleMinutes(visit.end_time) - scheduleMinutes(visit.start_time)) / 30 * timelineRowHeight);
                return <article draggable className={`timeline-visit ${state}`} key={visit.id} style={{ top, height }} onDragStart={(event) => { event.dataTransfer.effectAllowed = "move"; event.dataTransfer.setData("text/scheduled-visit", visit.id); }}>
                  <button type="button" className="timeline-visit-main" onClick={() => openEditVisit(visit)}><b>{timeLabel(visit.start_time)}–{timeLabel(visit.end_time)}</b><span>{visit.purpose === "Other" ? visit.notes?.trim() || "Other activity" : visit.purpose}</span><small>{visit.purpose === "Other" ? "Other activity" : storeMap.get(visit.store_id ?? "")?.name ?? "Select store"}</small><em>{state === "completed" ? "Completed" : state === "started" ? `Draft ${log.completion_percent}%` : state === "unsaved" ? "Unsaved" : "Planned"}</em></button>
                  <div className="timeline-visit-tools">{isTrainingVisit(visit.purpose) && <button type="button" className="timeline-log-button" aria-label="Training photo" title="Training photo" onClick={() => visit._draft || visit._dirty ? setMessage("Save the Training visit before adding its photo.") : setTrainingPhotoVisit(visit)}><Camera size={16}/></button>}{connectedLogTypes.has(visit.purpose) && <button type="button" className="timeline-log-button" aria-label={state === "completed" ? "Review completed visit log" : "Complete visit log"} title={state === "completed" ? "Review completed log" : "Complete log"} onClick={() => openScheduledVisitLog(visit)}><ClipboardCheck size={16}/></button>}<button type="button" className="timeline-delete-button" aria-label={`Delete ${visit.purpose}`} title="Delete visit" onClick={() => cancelVisit(visit)}><Trash2 size={16}/></button></div>
                  <button type="button" className="timeline-resize-handle" aria-label={`Resize ${visit.purpose}`} title="Drag to change the end time" onPointerDown={(event) => { event.preventDefault(); event.stopPropagation(); event.currentTarget.setPointerCapture(event.pointerId); const end = scheduleMinutes(visit.end_time); resizeVisitRef.current = { id: visit.id, startY: event.clientY, originalEnd: end, lastEnd: end }; }} onPointerMove={(event) => resizeVisit(event, visit)} onPointerUp={(event) => { event.currentTarget.releasePointerCapture(event.pointerId); resizeVisitRef.current = null; }}><span/></button>
                </article>;
              })}
            </section>;
          })}
        </div></div>
        <div className="weekly-board-save"><div>{pendingVisitCount > 0 ? <strong>{pendingVisitCount} unsaved schedule change{pendingVisitCount === 1 ? "" : "s"}</strong> : <span>Schedule and visit completion stay together on this board.</span>}</div><button className="button primary" disabled={busy || (!visitDirty && !dirty)} onClick={() => void saveVisitUpdates()}><Save size={16}/>{busy ? "Saving…" : "Save schedule updates"}</button></div>
        <label className="supervisor-days-off">Days off<input value={draft.days_off} onChange={(event) => changeDraft({ days_off: event.target.value })} placeholder="Example: Thursday and Sunday" /></label>

        <div className="weekly-checklist-grid">
          <section><div className="section-title"><div><p className="eyebrow">Area visits</p><h3>Required visit mix</h3><small>Drag a visit onto a day, or tap Add.</small></div><button className="button secondary compact" onClick={() => openAddVisit()}><Plus size={15}/>Add visit</button></div><div className="visit-requirements">{visitRequirements.map((requirement) => { const matchingVisits = visibleVisits.filter((visit) => requirement.match(visit.purpose)); const completed = requirement.target === "per-store" ? new Set(matchingVisits.map((visit) => visit.store_id)).size : matchingVisits.length; const target = requirement.target === "per-store" ? assignedStores.length : requirement.target; return <div draggable className={completed >= target ? "met draggable-visit" : "open draggable-visit"} key={requirement.key} onDragStart={(event) => { event.dataTransfer.effectAllowed = "copy"; event.dataTransfer.setData("text/visit-purpose", requirement.add); }}><span>{completed >= target ? <CheckCircle2 /> : <CalendarClock />}</span><div><b>{requirement.label}</b><small>{completed} of {target} planned{requirement.target === "per-store" ? " · one per store" : ""}</small></div>{completed < target && <button onClick={() => openAddVisit(requirement.add)}>Add</button>}</div>; })}</div></section>
          <section><p className="eyebrow">Weekly rush shifts</p><h3>Required rush coverage</h3><div className="rush-requirements"><label className="check-row"><input type="checkbox" checked={Boolean(draft.rush_shifts.weeknight_done)} onChange={(event) => changeDraft({ rush_shifts: { ...draft.rush_shifts, weeknight_done: event.target.checked } })}/><span>One weeknight rush shift</span></label><input value={draft.rush_shifts.weeknight_day ?? ""} onChange={(event) => changeDraft({ rush_shifts: { ...draft.rush_shifts, weeknight_day: event.target.value } })} placeholder="Planned day"/><label className="check-row"><input type="checkbox" checked={Boolean(draft.rush_shifts.weekend_done)} onChange={(event) => changeDraft({ rush_shifts: { ...draft.rush_shifts, weekend_done: event.target.checked } })}/><span>Friday or Saturday night rush</span></label><input value={draft.rush_shifts.weekend_day ?? ""} onChange={(event) => changeDraft({ rush_shifts: { ...draft.rush_shifts, weekend_day: event.target.value } })} placeholder="Planned day"/></div><label className="priorities-field">Top priorities this week<textarea rows={5} value={draft.top_priorities} onChange={(event) => changeDraft({ top_priorities: event.target.value })} placeholder="Bottom-store focus, KPI actions, training priorities…"/></label></section>
          <section className="schedule-deadlines"><p className="eyebrow">Schedule deadlines</p><h3>Weekly handoff</h3><p><b>Wednesday by 8 PM</b><span>GMs submit schedules</span></p><p><b>Friday by 10 AM</b><span>Schedules are published</span></p><p><b>Sunday by 8 PM</b><span>Area Supervisors submit their schedules to the Director</span></p></section>
        </div>
      </section>

      <section className="panel live-visit-schedule"><div className="table-toolbar"><div><p className="eyebrow">Working schedule</p><h2>Visits and field work</h2><p>Plan freely without waiting. Nothing is published to the Team Calendar until Save updates is selected.</p></div><div className="visit-save-controls">{pendingVisitCount > 0 && <span>{pendingVisitCount} unsaved</span>}<button className="button secondary" onClick={() => openAddVisit()}><Plus size={16}/>Add visit</button><button className="button primary" disabled={busy || (!visitDirty && !dirty)} onClick={() => void saveVisitUpdates()}><Save size={16}/>{busy ? "Saving…" : "Save updates"}</button></div></div>{visibleVisits.length ? <div className="visit-schedule-list">{visibleVisits.map((visit) => <article id={`visit-${visit.id}`} key={visit.id} className={`${visit.edited_from_original ? "edited " : ""}${visit._draft || visit._dirty ? "pending" : ""}`}><div className="visit-schedule-date"><b>{fromIso(visit.visit_date).toLocaleDateString(undefined, { weekday: "short" })}</b><span>{dateLabel(visit.visit_date)}</span>{visit._draft || visit._dirty ? <small>Unsaved</small> : null}</div><div className="visit-schedule-fields">{visit.purpose !== "Other" && <label>Store<select value={visit.store_id ?? ""} onChange={(event) => editVisit(visit.id, { store_id: event.target.value })}>{storesForVisit(visit.purpose, visit.store_id).map((store) => <option key={store.id} value={store.id}>{store.name} {store.store_number}</option>)}</select></label>}<label>Start<select value={visit.start_time.slice(0, 5)} onChange={(event) => editVisit(visit.id, { start_time: event.target.value })}>{timeOptions.map((time) => <option key={time} value={time}>{timeLabel(time)}</option>)}</select></label><label>End<select value={visit.end_time.slice(0, 5)} onChange={(event) => editVisit(visit.id, { end_time: event.target.value })}>{timeOptions.map((time) => <option key={time} value={time}>{timeLabel(time)}</option>)}</select></label><label>Type<select value={visit.purpose} onChange={(event) => selectVisitType(visit, event.target.value)}>{visitOptions.map((option) => <option key={option}>{option}</option>)}</select></label><label className="visit-notes">{visit.purpose === "Other" ? "What is the activity?" : "Notes"}<input value={visit.notes ?? ""} onChange={(event) => editVisit(visit.id, { notes: event.target.value })}/></label></div><div className="visit-schedule-actions">{visit.edited_from_original && <small>Edited from original{visit.last_change_reason ? ` · ${visit.last_change_reason}` : ""}</small>}{isTrainingVisit(visit.purpose) && <button type="button" className="timeline-log-button" aria-label="Training photo" title="Training photo" onClick={() => visit._draft || visit._dirty ? setMessage("Save the Training visit before adding its photo.") : setTrainingPhotoVisit(visit)}><Camera size={16}/></button>}{connectedLogTypes.has(visit.purpose) && (visit._draft || visit._dirty ? <small>Visit log available after save</small> : <button className="button secondary compact" onClick={() => openScheduledVisitLog(visit)}><ClipboardCheck size={14}/>Complete visit log</button>)}<button className="icon-button danger" aria-label="Remove visit" onClick={() => cancelVisit(visit)}><Trash2 size={16}/></button></div></article>)}</div> : <div className="activity-empty compact">No visits are scheduled yet. Drag a required visit onto a day or use Add visit.</div>}</section>

      <section className="panel store-weekly-checklist"><div className="table-toolbar"><div><p className="eyebrow">Per-store checklist</p><h2>Complete for every assigned store</h2><p>One cut test is required per store each week. Add as many additional tests as coaching requires.</p></div></div><div className="responsive-table"><table><thead><tr><th>Store</th><th>Cut tests</th>{storeChecks.map(([, label]) => <th key={label}>{label}</th>)}</tr></thead><tbody>{assignedStores.map((store) => { const storeCutTests = cutTests.filter((test) => test.store_id === store.id); const latest = storeCutTests[0]; return <tr key={store.id}><td><b>{store.name}</b><small>{store.store_number}</small></td><td><div className="cut-test-cell"><span className={storeCutTests.length ? "cut-test-status complete" : "cut-test-status required"}>{storeCutTests.length ? `${storeCutTests.length} complete` : "Required"}</span>{latest && <small><b>{latest.result === "great" ? "Great" : "Remake"}</b> · {latest.made_by}</small>}{storeCutTests.length > 0 && <CutTestPhotos tests={storeCutTests}/>}<button className="button secondary compact" onClick={() => openCutTest(store)}><Camera size={14}/>{storeCutTests.length ? "Add another" : "Add cut test"}</button></div></td>{storeChecks.map(([key]) => <td key={key}><input aria-label={`${store.name} ${key}`} type="checkbox" checked={Boolean(draft.store_checklist[store.id]?.[key])} onChange={(event) => changeDraft({ store_checklist: { ...draft.store_checklist, [store.id]: { ...(draft.store_checklist[store.id] ?? {}), [key]: event.target.checked } } })}/></td>)}</tr>; })}</tbody></table></div></section>

      <section className="panel supervisor-week-notes"><label>Weekly notes<textarea rows={5} value={draft.notes} onChange={(event) => changeDraft({ notes: event.target.value })} placeholder="Changes, outcomes, follow-up, or context for the Director…"/></label><div><small>{plan ? `Last saved ${new Date(plan.updated_at).toLocaleString()} by ${planUpdatedBy}` : "This week has not been saved yet."}</small><div className="button-row"><button className="button secondary" disabled={busy || draft.status === "live"} onClick={() => void savePlan("live")}><RotateCcw size={16}/>Return to live</button><button className="button secondary" disabled={busy} onClick={() => void savePlan("complete")}><CheckCircle2 size={16}/>Mark week complete</button><button className="button primary" disabled={busy || (!dirty && !visitDirty)} onClick={() => void saveVisitUpdates()}><Save size={16}/>{busy ? "Saving…" : "Save all updates"}</button></div></div></section>
    </>}

    {editorOpen && <div className="modal-backdrop" onClick={() => { setEditorOpen(false); setEditingVisitId(null); }}><section className="ticket-modal supervisor-visit-editor" onClick={(event) => event.stopPropagation()}>
      <p className="eyebrow">Weekly visit schedule</p><h2>{editingVisitId ? "Edit planned visit" : "Add an Area Supervisor visit"}</h2>
      <div className="calendar-form-row"><label>Date<input type="date" min={weekStart} max={weekEnd} value={newVisit.visit_date} onChange={(event) => setNewVisit({ ...newVisit, visit_date: event.target.value })}/></label>{newVisit.purpose !== "Other" && <label>Store<select value={newVisit.store_id} onChange={(event) => setNewVisit({ ...newVisit, store_id: event.target.value })}>{storesForVisit(newVisit.purpose, newVisit.store_id).map((store) => <option key={store.id} value={store.id}>{store.name} {store.store_number}</option>)}</select></label>}</div>
      <div className="calendar-form-row"><label>Start<select value={newVisit.start_time} onChange={(event) => setNewVisit({ ...newVisit, start_time: event.target.value })}>{timeOptions.map((time) => <option key={time} value={time}>{timeLabel(time)}</option>)}</select></label><label>End<select value={newVisit.end_time} onChange={(event) => setNewVisit({ ...newVisit, end_time: event.target.value })}>{timeOptions.map((time) => <option key={time} value={time}>{timeLabel(time)}</option>)}</select></label></div>
      <label>Visit type<select value={newVisit.purpose} onChange={(event) => { const purpose = event.target.value; const eligible = storesForVisit(purpose, newVisit.store_id); setNewVisit({ ...newVisit, purpose, store_id: eligible.some((store) => store.id === newVisit.store_id) ? newVisit.store_id : (eligible[0]?.id ?? "") }); }}>{!visitOptions.includes(newVisit.purpose) && <option disabled>{newVisit.purpose}</option>}{visitOptions.map((option) => <option key={option}>{option}</option>)}</select></label>
      <small>Only stores assigned to this Area Supervisor are available.</small>
      <label>{newVisit.purpose === "Other" ? "What is the activity?" : <>Notes <small>(optional)</small></>}<textarea rows={3} value={newVisit.notes} onChange={(event) => setNewVisit({ ...newVisit, notes: event.target.value })}/></label><p className="visit-editor-preview">{newVisit.visit_date ? `${dateLabel(newVisit.visit_date)} · ${timeLabel(newVisit.start_time)}–${timeLabel(newVisit.end_time)}` : "Choose a date and time"}</p>
      <div className="button-row"><button className="button secondary" onClick={() => { setEditorOpen(false); setEditingVisitId(null); }}>Cancel</button><button className="button primary" disabled={!visitHasDetails || scheduleMinutes(newVisit.end_time) <= scheduleMinutes(newVisit.start_time)} onClick={addVisit}>{editingVisitId ? <Save size={16}/> : <Plus size={16}/>} {editingVisitId ? "Save visit changes" : "Add to weekly board"}</button></div>
    </section></div>}
    {trainingPhotoVisit && <div className="modal-backdrop" onClick={() => setTrainingPhotoVisit(null)}><section className="ticket-modal" role="dialog" aria-modal="true" aria-label="Training photo" onClick={event => event.stopPropagation()}>
      <h2>Training · {storeMap.get(trainingPhotoVisit.store_id ?? "")?.name ?? "Store"}</h2>
      <p>{dateLabel(trainingPhotoVisit.visit_date)}</p>
      <TrainingVisitPhoto key={trainingPhotoVisit.id} visitId={trainingPhotoVisit.id}/>
      <div className="button-row"><button type="button" className="button secondary" onClick={() => setTrainingPhotoVisit(null)}>Close</button></div>
    </section></div>}
    {cutTestStore && <div className="modal-backdrop" onClick={() => !cutTestBusy && setCutTestStore(null)}><section className="ticket-modal cut-test-editor" onClick={(event) => event.stopPropagation()}>
      <p className="eyebrow">Per-store weekly checklist</p><h2>Add cut test · {cutTestStore.name} {cutTestStore.store_number}</h2><p>Record the result, who made it, and attach photos.</p>
      <fieldset><legend>Result</legend><div className="cut-test-result-options"><label className={cutTestDraft.result === "great" ? "selected great" : "great"}><input type="radio" name="cut-test-result" value="great" checked={cutTestDraft.result === "great"} onChange={() => setCutTestDraft({ ...cutTestDraft, result: "great" })}/><CheckCircle2/>Great</label><label className={cutTestDraft.result === "remake" ? "selected remake" : "remake"}><input type="radio" name="cut-test-result" value="remake" checked={cutTestDraft.result === "remake"} onChange={() => setCutTestDraft({ ...cutTestDraft, result: "remake" })}/><RotateCcw/>Remake</label></div></fieldset>
      <label>Who made it?<input value={cutTestDraft.made_by} maxLength={160} onChange={(event) => setCutTestDraft({ ...cutTestDraft, made_by: event.target.value })} placeholder="Team member name"/></label>
      <label className="cut-test-photo"><span><Camera size={18}/>Choose photos</span>
        <input type="file" accept={photoAccept} multiple disabled={cutTestBusy || cutTestDraft.photos.length >= maxPhotoAttachments} onChange={event => chooseCutTestPhotos(event.currentTarget)}/>
        <small>At least one photo is required. You can attach up to {maxPhotoAttachments}.</small>
      </label>
      <label className="button secondary receipt-camera"><Camera size={16}/> Take a photo
        <input type="file" aria-label="Take a cut test photo" accept={photoAccept} capture="environment" disabled={cutTestBusy || cutTestDraft.photos.length >= maxPhotoAttachments} onChange={event => chooseCutTestPhotos(event.currentTarget)}/>
      </label>
      {cutTestDraft.photos.length > 0 && <div className="ticket-selected-photos">{cutTestDraft.photos.map((photo, index) => <div key={`${index}-${photo.name}`}>
        <span>{photo.name}</span><button type="button" className="text-button" disabled={cutTestBusy} onClick={() => {
          setCutTestDraft(current => ({ ...current, photos: current.photos.filter((_, i) => i !== index) }));
          setCutTestError("");
        }}>Remove</button>
      </div>)}</div>}
      {cutTestError && <p className="form-error" role="alert">{cutTestError}</p>}
      <div className="button-row"><button className="button secondary" disabled={cutTestBusy} onClick={() => setCutTestStore(null)}>Cancel</button><button className="button primary" disabled={cutTestBusy || !cutTestDraft.result || !cutTestDraft.made_by.trim() || !cutTestDraft.photos.length} onClick={() => void saveCutTest()}><Save size={16}/>{cutTestBusy ? "Saving…" : "Save cut test"}</button></div>
    </section></div>}
    {followupEditor && (() => { const regionalPlan = regionalPlans.find((item) => item.id === followupEditor.planId); const action = regionalPlan?.actions.find((item) => item.id === followupEditor.actionId); const snapshotStore = regionalPlan?.snapshot.stores.find((store) => store.id === action?.store_id); if (!regionalPlan || !action) return null; return <div className="modal-backdrop" onClick={() => !followupBusy && setFollowupEditor(null)}><section className="ticket-modal regional-field-followup" onClick={(event) => event.stopPropagation()}><button className="icon-button modal-close" aria-label="Close KPI follow-up" disabled={followupBusy} onClick={() => setFollowupEditor(null)}>×</button><p className="eyebrow">Area focus · field follow-up</p><h2>{snapshotStore?.name ?? "Assigned store"} · {regionalMetricLabels[action.metric] ?? action.metric}</h2><p className="regional-field-instruction">{action.action || action.note || "Review this KPI concern with the store."}</p><div className="regional-field-meta"><span>Results week ending <b>{dateLabel(regionalPlan.week_end)}</b></span><span>Follow-up due <b>{dateLabel(action.due_date)}</b></span>{action.owner && <span>Owner <b>{action.owner}</b></span>}</div><label>Progress<select value={followupEditor.status} onChange={(event) => setFollowupEditor({ ...followupEditor, status: event.target.value as RegionalAction["status"] })}><option value="open">Open</option><option value="in_progress">In progress</option><option value="done">Done</option></select></label><label>Outcome / field evidence<textarea rows={5} value={followupEditor.outcome} onChange={(event) => setFollowupEditor({ ...followupEditor, outcome: event.target.value })} placeholder="What was completed, observed, coached, or still needs attention?"/></label><small>This updates the same Regional KPI Plan used by the Director—no separate form or duplicate entry.</small><div className="button-row"><button className="button secondary" disabled={followupBusy} onClick={() => setFollowupEditor(null)}>Cancel</button><button className="button primary" disabled={followupBusy} onClick={() => void saveRegionalFollowup()}><Save size={16}/>{followupBusy ? "Saving…" : "Save follow-up"}</button></div></section></div>; })()}
  </div>;
}


function CutTestPhotos({ tests }: { tests: CutTest[] }) {
  const [links, setLinks] = useState<{ path: string; label: string; url: string }[]>([]);
  const [message, setMessage] = useState("");
  async function openPhotos() {
    if (!supabase) return;
    const storage = supabase.storage.from("supervisor-visit-photos");
    const photos = tests.flatMap((test, index) =>
      [test.image_path, ...test.additional_image_paths].map((path, photoIndex) => ({
        path, label: `Test ${tests.length - index}, photo ${photoIndex + 1}`,
      })));
    setMessage("Opening photos…");
    const signed = await Promise.all(photos.map(async ({ path, label }) => {
      const { data } = await storage.createSignedUrl(path, 900);
      return { path, label, url: data?.signedUrl ?? "" };
    }));
    setLinks(signed);
    setMessage("");
  }
  return <details onToggle={event => {
    if (event.currentTarget.open) void openPhotos();
  }}><summary>View photos</summary>
    {message && <small role="status">{message}</small>}
    {links.map(({ path, label, url }) => <div key={path}>{url ?
      <a href={url} target="_blank" rel="noreferrer">{label}</a> : <small>{label} unavailable</small>}
    </div>)}
  </details>;
}
