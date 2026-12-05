import { FormEvent, useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, FileSpreadsheet, RefreshCw, UploadCloud } from "lucide-react";
import { isSupabaseConfigured, supabase } from "../lib/supabase";
import type { Profile } from "../types";
import { companyToday } from "../../supabase/functions/kpi-dashboard/period-calendar";
import { FiscalCalendarStatus, useFiscalCalendar } from "../lib/fiscalCalendar";

type Store = { id: string; name: string };
type Family = "kpi_weekly" | "kpi_period" | "labor_sales" | "labor_oven_items" | "labor_deliveries" | "labor_baseline_bundle" | "auto_detect";
type Batch = {
  id: string; report_family: Family; period_end: string; original_filename: string;
  status: string; row_count: number; error_message: string | null; created_at: string;
  stores?: { name?: string } | Array<{ name?: string }> | null;
};

const familyLabels: Record<Family, string> = {
  kpi_weekly: "Weekly KPI report",
  kpi_period: "Official fiscal-period KPI report",
  labor_sales: "Labor · Royalty Sales",
  labor_oven_items: "Labor · All Oven Items",
  labor_deliveries: "Labor · Delivery Orders",
  labor_baseline_bundle: "Labor · Historical ZIP (all stores)",
  auto_detect: "Automatic weekly import",
};

type BulkResult = { name: string; status: "ready" | "needs_review" | "failed" | "duplicate"; detail: string };

function latestSunday() {
  const date = new Date();
  date.setHours(12, 0, 0, 0);
  date.setDate(date.getDate() - date.getDay());
  return date.toISOString().slice(0, 10);
}

function addIsoDays(value: string, days: number) {
  const date = new Date(`${value}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

async function sha256(file: File) {
  const hash = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  return Array.from(new Uint8Array(hash)).map((value) => value.toString(16).padStart(2, "0")).join("");
}

async function refreshForecast(storeId: string, weekStart: string) {
  if (!supabase) return { data: null, error: new Error("Supabase is not connected.") };
  let lastResult = await supabase.functions.invoke("forecast-engine", { body: { action: "generate", store_id: storeId, week_start: weekStart } });
  for (let attempt = 1; attempt <= 2 && lastResult.error; attempt += 1) {
    const status = Number((lastResult.error as { context?: { status?: number } }).context?.status || 0);
    if (status >= 400 && status < 500) break;
    await new Promise((resolve) => window.setTimeout(resolve, attempt * 750));
    lastResult = await supabase.functions.invoke("forecast-engine", { body: { action: "generate", store_id: storeId, week_start: weekStart } });
  }
  return lastResult;
}

export default function ReportImportCenter({ profile }: { profile: Profile }) {
  const [stores, setStores] = useState<Store[]>([]);
  const [storeId, setStoreId] = useState("");
  const [family, setFamily] = useState<Family>("kpi_weekly");
  const [periodEnd, setPeriodEnd] = useState(latestSunday());
  const [selectedOfficialEnd, setOfficialEnd] = useState("");
  const { periods } = useFiscalCalendar();
  const today = companyToday();
  const closed = periods.filter(period => period.end < today).slice(-52).reverse();
  const official = closed.find(period => period.end === selectedOfficialEnd) ?? closed[0];
  const [file, setFile] = useState<File | null>(null);
  const [batches, setBatches] = useState<Batch[]>([]);
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [bulkFiles, setBulkFiles] = useState<File[]>([]);
  const [bulkUploading, setBulkUploading] = useState(false);
  const [bulkProgress, setBulkProgress] = useState({ complete: 0, total: 0 });
  const [bulkResults, setBulkResults] = useState<BulkResult[]>([]);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  const load = async () => {
    if (!isSupabaseConfigured || !supabase) { setLoading(false); return; }
    setLoading(true);
    const [storeResult, batchResult] = await Promise.all([
      supabase.from("stores").select("id,name").eq("active", true).order("name"),
      supabase.from("report_import_batches").select("id,report_family,period_end,original_filename,status,row_count,error_message,created_at,stores(name)").order("created_at", { ascending: false }).limit(50),
    ]);
    if (storeResult.error || batchResult.error) setError(storeResult.error?.message || batchResult.error?.message || "Imports could not be loaded. Apply the KPI + Labor migration first.");
    const nextStores = (storeResult.data ?? []) as Store[];
    setStores(nextStores); setStoreId((current) => current || nextStores[0]?.id || ""); setBatches((batchResult.data ?? []) as Batch[]); setLoading(false);
  };
  useEffect(() => { void load(); }, []);

  const processAutomaticFile = async (selectedFile: File): Promise<BulkResult> => {
    if (!supabase) return { name: selectedFile.name, status: "failed", detail: "Supabase is not connected." };
    try {
      const fingerprint = await sha256(selectedFile);
      const { data: duplicate, error: duplicateError } = await supabase.from("report_import_batches")
        .select("id,status,report_family").neq("report_family", "kpi_period").eq("period_end", periodEnd).eq("file_hash", fingerprint)
        .order("created_at", { ascending: false }).limit(1).maybeSingle();
      if (duplicateError) throw duplicateError;
      if (duplicate && duplicate.status !== "failed") {
        return { name: selectedFile.name, status: "duplicate", detail: `Already ${String(duplicate.status).replace("_", " ")}.` };
      }

      let batchId = duplicate?.id as string | undefined;
      if (batchId) {
        const { error: retryError } = await supabase.from("report_import_batches").update({
          report_family: "auto_detect", store_id: null, status: "uploaded", error_message: null, warnings: [], completed_at: null,
        }).eq("id", batchId);
        if (retryError) throw retryError;
      } else {
        const safeName = selectedFile.name.replace(/[^a-z0-9._-]+/gi, "-");
        const storagePath = `bulk/${periodEnd}/${crypto.randomUUID()}-${safeName}`;
        const { error: storageError } = await supabase.storage.from("operating-reports").upload(storagePath, selectedFile, { contentType: selectedFile.type || undefined, upsert: false });
        if (storageError) throw storageError;
        const { data: batch, error: insertError } = await supabase.from("report_import_batches").insert({
          store_id: null, report_family: "auto_detect", period_end: periodEnd, original_filename: selectedFile.name,
          storage_path: storagePath, file_hash: fingerprint, status: "uploaded", uploaded_by: profile.id,
        }).select("id").single();
        if (insertError) throw insertError;
        batchId = batch.id;
      }

      const { data, error: invokeError } = await supabase.functions.invoke("report-import", { body: { batch_id: batchId } });
      if (invokeError || !data?.ok) throw new Error(data?.error || invokeError?.message || "Automated processing failed.");
      const status = data.status === "needs_review" ? "needs_review" : "ready";
      const report = familyLabels[data.detectedFamily as Family] ?? "Wizardline report";
      const store = data.metadata?.storeNumber ? ` · Store ${data.metadata.storeNumber}` : "";
      return { name: selectedFile.name, status, detail: `${report}${store} · ${data.rowCount ?? 0} records` };
    } catch (cause) {
      return { name: selectedFile.name, status: "failed", detail: cause instanceof Error ? cause.message : String(cause) };
    }
  };

  const bulkUpload = async (event: FormEvent) => {
    event.preventDefault();
    if (!bulkFiles.length) { setError("Choose the weekly Wizardline Excel files first."); return; }
    setBulkUploading(true); setError(""); setMessage(""); setBulkResults([]); setBulkProgress({ complete: 0, total: bulkFiles.length });
    const results: BulkResult[] = [];
    for (let index = 0; index < bulkFiles.length; index += 3) {
      const groupResults = await Promise.all(bulkFiles.slice(index, index + 3).map(processAutomaticFile));
      results.push(...groupResults); setBulkResults([...results]); setBulkProgress({ complete: results.length, total: bulkFiles.length });
    }
    const ready = results.filter((result) => result.status === "ready").length;
    const review = results.filter((result) => result.status === "needs_review").length;
    const duplicates = results.filter((result) => result.status === "duplicate").length;
    const failed = results.filter((result) => result.status === "failed").length;
    let forecastsReady = 0;
    let forecastsFailed = 0;
    if (ready + review + duplicates > 0 && supabase) {
      const storeWeeks = stores.filter((store) => store.name !== "All Stores").flatMap((store) => [
        { storeId: store.id, weekStart: addIsoDays(periodEnd, 1) },
        { storeId: store.id, weekStart: addIsoDays(periodEnd, 8) },
      ]);
      for (let index = 0; index < storeWeeks.length; index += 3) {
        const group = await Promise.all(storeWeeks.slice(index, index + 3).map(({ storeId, weekStart }) => refreshForecast(storeId, weekStart)));
        forecastsReady += group.filter((result) => !result.error && result.data?.ok).length;
        forecastsFailed += group.filter((result) => result.error || !result.data?.ok).length;
      }
    }
    setMessage(`${ready + review} files processed${review ? ` (${review} need review)` : ""}${duplicates ? `, ${duplicates} already loaded` : ""}${failed ? `, ${failed} failed` : ""}. ${forecastsReady} current and advance store forecasts refreshed${forecastsFailed ? `; ${forecastsFailed} could not be generated` : ""}.`);
    if (failed) setError("Some files could not be processed. Their exact errors are shown below.");
    setBulkUploading(false); await load();
  };

  const upload = async (event: FormEvent) => {
    event.preventDefault();
    const isOfficial = family === "kpi_period";
    const reportEnd = isOfficial ? official?.end : periodEnd;
    if (!supabase || !file || (!isOfficial && !storeId)) { setError("Select the report details and file."); return; }
    if (!reportEnd) { setError("Choose a closed fiscal period."); return; }
    setUploading(true); setError(""); setMessage("");
    const fingerprint = await sha256(file);
    const findDuplicate = supabase.from("report_import_batches").select("id,status").eq("report_family", family).eq("period_end", reportEnd).eq("file_hash", fingerprint);
    const { data: duplicate, error: duplicateError } = await (isOfficial ? findDuplicate.is("store_id",null) : findDuplicate.eq("store_id",storeId)).order("created_at", { ascending: false }).limit(1).maybeSingle();
    if (duplicateError) { setError(duplicateError.message); setUploading(false); return; }

    let batchId: string;
    const retrying = duplicate?.status === "failed";
    if (duplicate) {
      if (!retrying) { setError(`This exact report was already uploaded and is currently ${duplicate.status.replace("_", " ")}.`); setUploading(false); return; }
      const { error: retryError } = await supabase.from("report_import_batches").update({
        status: "uploaded", error_message: null, warnings: [], completed_at: null,
      }).eq("id", duplicate.id);
      if (retryError) { setError(retryError.message); setUploading(false); return; }
      batchId = duplicate.id;
    } else {
      const safeName = file.name.replace(/[^a-z0-9._-]+/gi, "-");
      const storagePath = `${isOfficial ? "period" : storeId}/${reportEnd}/${crypto.randomUUID()}-${safeName}`;
      const { error: storageError } = await supabase.storage.from("operating-reports").upload(storagePath, file, { contentType: file.type || undefined, upsert: false });
      if (storageError) { setError(storageError.message); setUploading(false); return; }
      const { data: batch, error: insertError } = await supabase.from("report_import_batches").insert({
        store_id: isOfficial ? null : storeId, report_family: family, period_end: reportEnd, original_filename: file.name,
        storage_path: storagePath, file_hash: fingerprint, status: "uploaded", uploaded_by: profile.id,
      }).select("id").single();
      if (insertError) { setError(insertError.message); setUploading(false); return; }
      batchId = batch.id;
    }

    const { data: importResult, error: invokeError } = await supabase.functions.invoke("report-import", { body: { batch_id: batchId } });
    const importMode = isOfficial ? "official fiscal-period KPI results" : importResult?.metadata?.mode === "baseline_bundle" ? `${importResult.metadata.filesImported}-file historical bundle` : importResult?.metadata?.mode === "baseline" ? `${importResult.metadata.weeks}-week ${String(importResult.metadata.season).replace("_", "-")} baseline` : "weekly actual";
    setMessage(invokeError
      ? "Report is safely uploaded, but automated processing is not deployed or returned an error. Review the audit row below."
      : `${retrying ? "Report reprocessed" : "Report processed"} as ${importMode}: ${importResult?.rowCount ?? 0} records, status ${String(importResult?.status ?? "ready").replace("_", " ")}.`);
    setFile(null); setUploading(false); await load();
  };

  return (
    <div className="page import-page">
      <section className="page-heading"><p className="eyebrow">Monday workflow</p><h1>Weekly Data Imports</h1><p>Upload the original Wizardline reports directly to Dash-OS. The system keeps the source file, validates it, and writes clean historical records to Supabase—no spreadsheet copying required.</p></section>
      {error && <p className="inline-message labor-error"><AlertTriangle size={18} />{error}</p>}
      {message && <p className="inline-message labor-success"><CheckCircle2 size={18} />{message}</p>}
      <form className="panel bulk-import-panel" onSubmit={bulkUpload}>
        <div className="panel-heading"><div><p className="eyebrow">Recommended weekly workflow</p><h2>Upload every store at once</h2><p>Select all 36 labor reports plus the company KPI workbook. Dash-OS reads the store, report type, and dates from each original file.</p></div><UploadCloud size={27} /></div>
        <div className="bulk-import-controls">
          <label>Week ending<input type="date" value={periodEnd} onChange={(event) => setPeriodEnd(event.target.value)} required /></label>
          <label className="file-drop bulk-file-drop"><FileSpreadsheet /><span>{bulkFiles.length ? `${bulkFiles.length} files selected` : "Choose all weekly Excel files"}</span><input type="file" accept=".xlsx,.xls" multiple onChange={(event) => setBulkFiles(Array.from(event.target.files ?? []))} required /></label>
          <button className="button primary" disabled={bulkUploading || !isSupabaseConfigured}><UploadCloud size={17} />{bulkUploading ? `Processing ${bulkProgress.complete} of ${bulkProgress.total}…` : "Upload weekly packet"}</button>
        </div>
        {bulkResults.length > 0 && <div className="bulk-import-results">{bulkResults.map((result) => <div className={`bulk-import-result ${result.status}`} key={`${result.name}-${result.detail}`}><strong>{result.name}</strong><span>{result.detail}</span></div>)}</div>}
      </form>
      <div className="import-layout">
        <form className="panel import-form" onSubmit={upload}>
          <div className="panel-heading"><div><p className="eyebrow">Add a report</p><h2>Upload original file</h2></div><UploadCloud size={25} /></div>
          {family !== "kpi_period" && <label>Store<select value={storeId} onChange={(event) => setStoreId(event.target.value)} required><option value="">Select store</option>{stores.map((store) => <option key={store.id} value={store.id}>{store.name}</option>)}</select></label>}
          <label>Report type<select value={family} onChange={(event) => { const next = event.target.value as Family; setFamily(next); if (next === "labor_baseline_bundle") { const allStores = stores.find((store) => store.name === "All Stores"); if (allStores) setStoreId(allStores.id); } }}>{Object.entries(familyLabels).filter(([value]) => value !== "auto_detect" && (value !== "kpi_period" || profile.role === "admin")).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
          {family === "kpi_period" ? <label>Fiscal period<select value={official?.end ?? ""} onChange={event => setOfficialEnd(event.target.value)} disabled={!closed.length}>{closed.map(period => <option key={period.end} value={period.end}>{period.label} · {period.start} to {period.end} · {period.weeks.length} weeks</option>)}</select></label> : <label>{family === "kpi_weekly" ? "Week ending" : "Report period ending"}<input type="date" value={periodEnd} onChange={(event) => setPeriodEnd(event.target.value)} required /></label>}
          <label className="file-drop"><FileSpreadsheet /><span>{file ? file.name : family === "kpi_period" ? "Choose the full-period Excel report" : "Choose PDF, Excel, CSV, or ZIP report"}</span><input type="file" accept={family === "kpi_period" ? ".xlsx,.xls" : ".pdf,.xlsx,.xls,.csv,.zip"} onChange={(event) => setFile(event.target.files?.[0] ?? null)} required /></label>
          {family === "kpi_period" ? (official ? <div className="import-guidance">Export one all-store Keys report covering {official.start} through {official.end} ({official.weeks.length} weeks).</div> : <FiscalCalendarStatus />) : <div className="import-guidance"><strong>Wizardline report checklist</strong><span>Weekly Summary · 15-minute intervals · original Excel file</span><span>Labor requires Sales, All Oven Items, and Delivery Orders for each store.</span><span>For a historical backfill, choose Historical ZIP and upload every store report together.</span><span>One-week reports save actual results. Multi-week labor reports automatically become seasonal averages.</span><span>Keep daylight and non-daylight dates in separate ZIPs.</span><span>KPI uses the same weekly operations report currently provided on Monday.</span></div>}
          <button className="button primary full" disabled={uploading || !isSupabaseConfigured || (family === "kpi_period" && !official)}><UploadCloud size={17} />{uploading ? "Uploading…" : "Upload and process"}</button>
          {!isSupabaseConfigured && <p className="security-note">Connect Supabase to enable live imports.</p>}
        </form>
        <section className="panel table-panel import-history"><div className="table-toolbar"><div><p className="eyebrow">Audit trail</p><h2>Recent uploads</h2><p>Duplicate files are detected by store, report type, period, and file fingerprint.</p></div><button className="button secondary" onClick={() => void load()} disabled={loading}><RefreshCw size={17} />Refresh</button></div>
          {loading ? <div className="activity-empty">Loading import history…</div> : batches.length === 0 ? <div className="activity-empty">No reports uploaded yet.</div> : <div className="responsive-table"><table><thead><tr><th>Store</th><th>Report</th><th>Period</th><th>File</th><th>Status</th><th>Rows</th></tr></thead><tbody>{batches.map((batch) => { const store = Array.isArray(batch.stores) ? batch.stores[0]?.name : batch.stores?.name; return <tr key={batch.id}><td>{store || (batch.report_family === "kpi_weekly" ? "All Stores" : "—")}</td><td>{familyLabels[batch.report_family] ?? batch.report_family}</td><td>{batch.period_end}</td><td>{batch.original_filename}</td><td><span className={`import-status ${batch.status}`}>{batch.status.replace("_", " ")}</span>{batch.error_message && <small>{batch.error_message}</small>}</td><td>{batch.row_count || "—"}</td></tr>; })}</tbody></table></div>}
        </section>
      </div>
    </div>
  );
}
