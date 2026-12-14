import { createClient } from "npm:@supabase/supabase-js@2.110.9";
import { resendConfig, sendResendMessage } from "../payroll/resend.ts";

type Milestone = { store: string; person: string; kind: "Birthday" | "Anniversary"; day: number; years: number | null };
type Job = { month_start: string; profile_id: string; recipient: string; attempts: number; milestones: Milestone[] };
const escapeHtml = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");

Deno.serve(async (request) => {
  if (request.method !== "POST") return new Response(null, { status: 405 });
  const token = request.headers.get("X-Payroll-Worker");
  if (!token || !/^[a-f0-9]{64}$/.test(token)) return new Response(null, { status: 401 });
  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const authorized = await db.rpc("payroll_worker_authorized", { token });
  if (authorized.error || authorized.data !== true) return new Response(null, { status: 401 });
  const config = resendConfig();
  if (!config) return Response.json({ error: "DASH email is unavailable." }, { status: 503 });

  let sent = 0;
  let failed = 0;
  for (let index = 0; index < 20; index += 1) {
    const { data, error } = await db.rpc("claim_celebration_monthly_digest");
    if (error) return Response.json({ error: "Celebration email queue is unavailable." }, { status: 503 });
    const job = (data as Job[] | null)?.[0];
    if (!job) break;
    const monthDate = new Date(`${job.month_start}T12:00:00Z`);
    const month = monthDate.toLocaleDateString("en-US", { month: "long", timeZone: "UTC" });
    const update = (values: Record<string, unknown>) => db.from("celebration_monthly_digests")
      .update(values).eq("month_start", job.month_start).eq("profile_id", job.profile_id).eq("attempts", job.attempts);
    const subject = `${month} ${monthDate.getUTCFullYear()} birthdays and work anniversaries`;
    const sections = (["Birthday", "Anniversary"] as const).map((kind) => {
      const title = kind === "Birthday" ? "Birthdays" : "Work anniversaries";
      const matches = job.milestones.filter((item) => item.kind === kind);
      const rows = matches.map((item) => {
        const years = item.years == null ? "" : ` · ${item.years} ${item.years === 1 ? "year" : "years"}`;
        return `${month} ${item.day} · ${item.person} · ${item.store}${years}`;
      });
      return { title, rows: rows.length ? rows : ["None recorded."] };
    });
    const text = sections.map(({ title, rows }) => [title, ...rows].join("\n")).join("\n\n");
    const html = `<!doctype html><html><body style="background:#eef3f8;color:#10233d;margin:0;padding:24px 12px;font:15px Arial,sans-serif">
      <div style="max-width:640px;background:#fff;margin:auto;border:1px solid #dce5ef;border-radius:12px;overflow:hidden">
      <div style="background:#07111f;color:#fff;padding:20px 26px"><strong style="font-size:26px"><span style="color:#ff2828">DA</span><span style="color:#168fff">SH</span>-OS</strong></div>
      <div style="padding:12px 26px 24px"><h1 style="font-size:22px">${escapeHtml(subject)}</h1>
      ${sections.map(({ title, rows }) => `<h2 style="font-size:17px;color:#075aa6">${escapeHtml(title)}</h2><ul style="padding-left:20px;line-height:1.65">${rows.map((row) => `<li>${escapeHtml(row)}</li>`).join("")}</ul>`).join("")}
      </div></div></body></html>`;
    try {
      const providerId = await sendResendMessage({ ...config, fromName: "DASH Celebrations" }, {
        id: `celebrations-${job.month_start}-${job.profile_id}`,
        to: job.recipient, subject, text, html,
      });
      const result = await update({ sent_at: new Date().toISOString(), provider_id: providerId, milestones: [], last_error: null });
      if (result.error) return Response.json({ error: "Could not record delivery." }, { status: 503 });
      sent += 1;
    } catch {
      await update({ last_error: "Email delivery could not be confirmed." });
      failed += 1;
    }
  }
  return Response.json({ sent, failed }, { status: failed ? 503 : 200 });
});
