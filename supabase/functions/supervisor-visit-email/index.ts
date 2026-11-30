import { createClient } from "npm:@supabase/supabase-js@2.110.9";
import { emailConfig, emailDeliveryFailure, sendEmailMessage } from "../payroll/email.ts";
import { visitEmail, type VisitRecord } from "./model.ts";
import { visitAttachment, type VisitPhoto } from "./pdf.ts";

type DB = ReturnType<typeof createClient>;
type Job = { id: string; visit_id: string; recipient: string; manager_copy: boolean; attempts: number };
type PhotoRow = { original_name: string; caption: string | null; storage_path: string; section_key: string; uploaded_by: string };
const base64 = (bytes: Uint8Array) => {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  return btoa(binary);
};
const formats = new Map<string, VisitPhoto["format"]>([["image/jpeg", "JPEG"], ["image/png", "PNG"], ["image/webp", "WEBP"]]);

async function readVisit(db: DB, id: string) {
  const result = await db.from("supervisor_visit_logs")
    .select("id,store_id,supervisor_name,visit_date,visit_time,manager_name,completion_percent,form_data,stores(name,store_number)")
    .eq("id", id).eq("status", "submitted").maybeSingle();
  if (result.error || !result.data) throw new Error("The submitted visit could not be loaded.");
  const row = result.data as unknown as VisitRecord & { stores: { name: string; store_number: string | null } | null };
  const photos = await db.from("supervisor_visit_log_photos").select("original_name,caption,storage_path,section_key,uploaded_by").eq("visit_log_id", id).order("created_at");
  if (photos.error) throw new Error("Visit photo evidence could not be loaded.");
  const store = [row.stores?.name ?? "Store", row.stores?.store_number].filter(Boolean).join(" ");
  return { visit: row, store, photos: (photos.data ?? []) as PhotoRow[] };
}

async function pdfForManager(db: DB, { visit, store, photos }: Awaited<ReturnType<typeof readVisit>>) {
  const storage = db.storage.from("supervisor-visit-photos");
  const prepared: VisitPhoto[] = [];
  let bytesLeft = 8 * 1024 * 1024;
  for (const [index, photo] of photos.entries()) {
    const section = photo.section_key.replace(/[_-]/g, " ").replace(/^./, letter => letter.toUpperCase());
    const item: VisitPhoto = { label: `Photo ${index + 1} • ${section} • ${photo.caption || photo.original_name}` };
    prepared.push(item);
    const [owner, visitId, filename, extra] = photo.storage_path.split("/");
    if (owner !== photo.uploaded_by || visitId !== visit.id || !filename || extra !== undefined || !bytesLeft) continue;
    try {
      const { data } = await storage.download(photo.storage_path);
      const format = data && formats.get(data.type);
      if (data && format && data.size <= bytesLeft && data.size <= 3 * 1024 * 1024) {
        item.bytes = new Uint8Array(await data.arrayBuffer());
        item.format = format;
        bytesLeft -= data.size;
      }
    } catch { /* The full written report can still be delivered. */ }
  }
  let pdf = visitAttachment(visit, store, prepared);
  if (pdf.byteLength > 12 * 1024 * 1024) pdf = visitAttachment(visit, store, prepared.map(({ label }) => ({ label })));
  const safeStore = store.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  return { filename: `DASH-visit-${safeStore}-${visit.visit_date}.pdf`, content: base64(pdf) };
}

export async function deliverVisits(req: Request) {
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });
  const token = req.headers.get("X-Payroll-Worker");
  if (!token || !/^[a-f0-9]{64}$/.test(token)) return new Response("Unauthorized", { status: 401 });
  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false, autoRefreshToken: false } });
  const authorized = await db.rpc("payroll_worker_authorized", { token });
  if (authorized.error || authorized.data !== true) return new Response("Unauthorized", { status: 401 });
  const email = emailConfig();
  if (!email) return Response.json({ error: "DASH email is unavailable." }, { status: 503 });
  const claimed = await db.rpc("claim_supervisor_visit_emails");
  if (claimed.error) return Response.json({ error: "Visit email queue is unavailable." }, { status: 503 });
  const portal = Deno.env.get("DASH_OS_URL")?.trim() || "https://team-powers-portal.daustin-15d.workers.dev/";
  const visits = new Map<string, Awaited<ReturnType<typeof readVisit>>>();
  const attachments = new Map<string, Awaited<ReturnType<typeof pdfForManager>>>();
  let sent = 0, failed = 0, cancelled = 0;
  for (const job of (claimed.data ?? []) as Job[]) {
    const update = (values: Record<string, unknown>) => db.from("supervisor_visit_email_outbox").update(values).eq("id", job.id).eq("attempts", job.attempts);
    let deliveryStarted = false;
    try {
      const record = visits.get(job.visit_id) ?? await readVisit(db, job.visit_id);
      visits.set(job.visit_id, record);
      let attachment: Awaited<ReturnType<typeof pdfForManager>> | undefined;
      if (job.manager_copy) {
        const managers = await db.rpc("visit_email_store_managers", { target_store: record.visit.store_id });
        if (managers.error) throw new Error("Manager assignments could not be verified.");
        if (!(managers.data ?? []).some((manager: { email: string }) => manager.email === job.recipient)) {
          await update({ status: "cancelled", last_error: "Recipient no longer manages this store." });
          cancelled += 1;
          continue;
        }
        attachment = attachments.get(job.visit_id) ?? await pdfForManager(db, record);
        attachments.set(job.visit_id, attachment);
      }
      const copy = visitEmail(record.visit, record.store, portal, job.manager_copy, record.photos.length);
      deliveryStarted = true;
      const providerId = await sendEmailMessage(email, { id: job.id, to: job.recipient, ...copy,
        ...(attachment ? { attachments: [attachment] } : {}), fromName: "DASH Notifications" });
      await update({ status: "sent", sent_at: new Date().toISOString(), provider_id: providerId, last_error: null });
      sent += 1;
    } catch (error) {
      const failure = emailDeliveryFailure(error);
      const beforeDelivery = !deliveryStarted;
      const retry = (failure.retryable || beforeDelivery) && job.attempts < 5;
      await update({
        status: retry ? "queued" : "failed",
        next_attempt_at: new Date(Date.now() + job.attempts * 60000).toISOString(),
        last_error: beforeDelivery ? "A visit record or PDF could not be prepared." : failure.message,
      });
      failed += 1;
    }
  }
  return Response.json({ sent, failed, cancelled });
}

Deno.serve(deliverVisits);
