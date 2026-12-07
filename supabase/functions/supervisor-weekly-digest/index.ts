import { createClient } from "npm:@supabase/supabase-js@2.110.9";
import { resendConfig, sendResendMessage } from "../payroll/resend.ts";
import { digestEmail, type DigestPayload } from "./model.ts";

const recipient = "daustin@powerspizza.com";
const cc = ["btramont@powerspizza.com"];
type Job = { week_start: string; payload: DigestPayload; attempts: number };

Deno.serve(async req => {
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });
  const token = req.headers.get("X-Payroll-Worker");
  if (!token || !/^[a-f0-9]{64}$/.test(token)) return new Response("Unauthorized", { status: 401 });
  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const authorized = await db.rpc("payroll_worker_authorized", { token });
  if (authorized.error || authorized.data !== true) return new Response("Unauthorized", { status: 401 });
  const email = resendConfig();
  if (!email) return Response.json({ error: "DASH email is unavailable." }, { status: 503 });

  const claimed = await db.rpc("claim_supervisor_weekly_digest");
  if (claimed.error) return Response.json({ error: "Weekly recap queue is unavailable." }, { status: 503 });
  const job = (claimed.data as Job[] | null)?.[0];
  if (!job) return Response.json({ sent: false });

  const update = (values: Record<string, unknown>) => db.from("supervisor_weekly_digests")
    .update(values).eq("week_start",job.week_start).eq("attempts",job.attempts);
  try {
    const portal = Deno.env.get("DASH_OS_URL")?.trim() || "https://team-powers-portal.daustin-15d.workers.dev/";
    const copy = digestEmail(job.week_start, job.payload, portal);
    const providerId = await sendResendMessage({ ...email, fromName: "DASH Notifications" }, {
      id: `supervisor-weekly-digest-${job.week_start}`, to: recipient, cc, ...copy,
    });
    const result = await update({ sent_at: new Date().toISOString(), provider_id: providerId, last_error: null });
    if (result.error) return Response.json({ error: "Could not record delivery confirmation." }, { status: 503 });
    return Response.json({ sent: true });
  } catch (error) {
    // The weekly key and frozen snapshot make Monday retries safe.
    const message = error instanceof Error ? error.message : "Weekly recap delivery failed.";
    await update({ last_error: message });
    return Response.json({ error: "Weekly recap delivery failed." }, { status: 503 });
  }
});
