import { createClient } from "npm:@supabase/supabase-js@2.110.9";
import { resendConfig, sendResendMessage } from "../payroll/resend.ts";

type Job = { id: string; interview_id: string; kind: "scheduled" | "rescheduled" | "reminder" | "completed"; recipient: string; starts_at: string; store_name: string; job_role: string; attempts: number };
const subjects = { scheduled: "Interview scheduled", rescheduled: "Interview rescheduled", reminder: "Interview in the next hour", completed: "Interview complete" };
const roles: Record<string, string> = { csr: "Customer Service Representative", driver: "Delivery Expert", manager: "Shift Manager / Potential GM" };
const escapeHtml = (s: string) => s.replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;");

Deno.serve(async (request) => {
  if (request.method !== "POST") return new Response(null, { status: 405 });
  const token = request.headers.get("X-Payroll-Worker");
  if (!token || !/^[a-f0-9]{64}$/.test(token)) return new Response(null, { status: 401 });
  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const authorization = await db.rpc("payroll_worker_authorized", { token });
  if (authorization.error || authorization.data !== true) return new Response(null, { status: 401 });
  const config = resendConfig();
  if (!config) return Response.json({ error: "DASH email is unavailable." }, { status: 503 });
  const claimed = await db.rpc("claim_interview_email");
  if (claimed.error) return Response.json({ error: "Interview email queue is unavailable." }, { status: 503 });
  let sent = 0;
  let failed = 0;
  // Keep sequential sends below the standard provider burst limit.
  for (const job of (claimed.data ?? []) as Job[]) {
    const target = db.from("interview_email_outbox");
    const current = await target.select("id").eq("id",job.id).is("cancelled_at",null).is("sent_at",null).eq("attempts",job.attempts).maybeSingle();
    if (current.error || !current.data || (job.kind!=="completed" && Date.parse(job.starts_at)<=Date.now())) continue;
    const subject = `${subjects[job.kind]} · ${job.store_name}`;
    const when = new Intl.DateTimeFormat("en-US",{dateStyle:"full",timeStyle:"short",timeZone:"America/Chicago"}).format(new Date(job.starts_at));
    const url = new URL(Deno.env.get("DASH_OS_URL")?.trim() || "https://team-powers-portal.daustin-15d.workers.dev/");
    url.searchParams.set("interview",job.interview_id);
    const description = job.kind === "completed" ? "The notes and recommendation are available in DASH." : `${when} Central`;
    const role = roles[job.job_role] ?? "Store interview";
    const text = `${role} · ${job.store_name}\n${description}\n\nOpen interview in DASH\n${url}`;
    const html = `<div style="max-width:580px;margin:auto;font:15px Arial;color:#10233d"><div style="padding:16px 20px;background:#092039;color:#fff;font-weight:bold">DASH · Team Powers</div><div style="padding:20px;border:1px solid #d7e4ed"><h1 style="font-size:21px">${escapeHtml(subject)}</h1><p>${escapeHtml(role)}</p><p>${escapeHtml(description)}</p><p><a style="color:#006b9b;font-weight:bold" href="${escapeHtml(url.href)}">Open interview in DASH</a></p></div></div>`;
    try {
      await sendResendMessage({ ...config, fromName: "DASH Interviews" },{id:job.id,to:job.recipient,subject,text,html});
      const saved = await target.update({sent_at:new Date().toISOString(),last_error:null}).eq("id",job.id).eq("attempts",job.attempts);
      if (saved.error) failed++; else sent++;
    } catch {
      await target.update({last_error:"Interview email delivery could not be confirmed."}).eq("id",job.id).eq("attempts",job.attempts);
      failed++;
    }
  }
  return Response.json({sent,failed},{status:failed?503:200});
});
