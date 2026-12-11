import { createClient } from "npm:@supabase/supabase-js@2.110.9";
import { googleEvent, type DashEvent } from "./event.ts";

const project = Deno.env.get("SUPABASE_URL")!;
const db = createClient(project, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const portal = Deno.env.get("DASH_OS_URL")?.trim() || "https://team-powers-portal.daustin-15d.workers.dev/";
const callback = project + "/functions/v1/google-calendar/callback";
const scope = "https://www.googleapis.com/auth/calendar.app.created";
const headers = { "Access-Control-Allow-Origin": new URL(portal).origin,
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS", "Content-Type": "application/json" };
const json = (body: unknown, status = 200) => Response.json(body, { status, headers });
const config = () => ({
  client_id: Deno.env.get("GOOGLE_CALENDAR_CLIENT_ID")?.trim() || "",
  client_secret: Deno.env.get("GOOGLE_CALENDAR_CLIENT_SECRET")?.trim() || "",
});
const configured = (c: ReturnType<typeof config>) => Boolean(c.client_id && c.client_secret);
const redirect = (status: string) => {
  const url = new URL(portal);
  url.searchParams.set("calendar_connection", status);
  return new Response(null, { status: 303, headers: { Location: url.toString(), "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" } });
};
const base64 = (value: Uint8Array) => btoa(String.fromCharCode(...value));
const fromBase64 = (value: string) => Uint8Array.from(atob(value), char => char.charCodeAt(0));
const random = () => base64(crypto.getRandomValues(new Uint8Array(32))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const sha = async (data: string) => new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(data)));
const hash = async (data: string) => base64(await sha(data));
const challenge = async (data: string) => (await hash(data)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const aesKey = (key: string) => crypto.subtle.importKey("raw", Uint8Array.from(key.match(/../g)!, s => parseInt(s,16)), "AES-GCM", false, ["encrypt","decrypt"]);
async function encrypt(text: string, key: string, account: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: new TextEncoder().encode(account) },
    await aesKey(key), new TextEncoder().encode(text));
  return base64(iv) + "." + base64(new Uint8Array(ciphertext));
}
async function decrypt(text: string, key: string, account: string) {
  const [iv,ciphertext] = text.split(".").map(fromBase64);
  const clear = await crypto.subtle.decrypt({ name: "AES-GCM", iv, additionalData: new TextEncoder().encode(account) }, await aesKey(key), ciphertext);
  return new TextDecoder().decode(clear);
}

class CalendarError extends Error {}
async function encryptionKey() {
  const {data,error}=await db.rpc("google_calendar_encryption_key");
  if (error || typeof data !== "string" || !/^[0-9a-f]{64}$/i.test(data)) {
    throw new CalendarError("Calendar credential storage is unavailable.");
  }
  return data;
}
async function system<T>(action: string, data: object = {}): Promise<T> {
  const result = await db.rpc("google_calendar_system", { p_action: action, p_data: data });
  if (result.error) throw new CalendarError(result.error.code === "23505"
    ? "The company calendar already has an owner." : result.error.message);
  return result.data as T;
}
async function exchange(body: Record<string,string>) {
  const result = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(body), signal: AbortSignal.timeout(8000),
  });
  if (!result.ok) throw new CalendarError(result.status === 400 || result.status === 401
    ? "Reconnect Google Calendar to restore access." : "Google Calendar is temporarily unavailable.");
  return await result.json() as { access_token: string; refresh_token?: string; scope?: string };
}
function google(id: string, access: string, method: string, body?: object, signal?: AbortSignal) {
  return fetch("https://www.googleapis.com/calendar/v3/" + id, {
    method, headers: { Authorization: "Bearer " + access, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
    signal: signal ? AbortSignal.any([signal,AbortSignal.timeout(8000)]) : AbortSignal.timeout(8000),
  });
}
async function check(response: Response) {
  if (!response.ok) throw new CalendarError(response.status === 401 || response.status === 403
    ? "Reconnect Google Calendar to restore access." : "Google Calendar could not apply the changes. DASH will retry.");
  return response;
}
type Connection = {
  id: string; lease: string; profile_id: string; google_subject: string; encrypted_refresh_token: string;
  calendar_id: string | null; scope: "company" | "visits"; disconnecting: boolean; events: DashEvent[];
};
type GoogleItem = { id: string; extendedProperties?: { private?: Record<string,string> } };

async function reconcile(conn: Connection, c: ReturnType<typeof config>, key: string, signal: AbortSignal) {
  if (conn.disconnecting && !conn.calendar_id) return;
  const refresh_token = await decrypt(conn.encrypted_refresh_token, key, conn.profile_id + ":" + conn.scope + ":" + conn.google_subject);
  const { access_token } = await exchange({ client_id: c.client_id, client_secret: c.client_secret, grant_type: "refresh_token", refresh_token });
  let calendarId = conn.calendar_id;
  if (!calendarId) {
    const made = await check(await google("calendars",access_token,"POST",{
      summary: conn.scope === "company" ? "DASH · Team Powers Events" : "DASH · My Area Supervisor Visits",
      timeZone: "America/Chicago",
    },signal));
    calendarId = (await made.json()).id as string;
    await system("save_calendar",{ id:conn.id,lease:conn.lease,calendar_id:calendarId });
  }
  const path = "calendars/" + encodeURIComponent(calendarId) + "/events";
  const current = new Map<string,GoogleItem>();
  let pageToken = "";
  do {
    const query = new URLSearchParams({ privateExtendedProperty: "dashManaged=true", showDeleted: "false", maxResults: "250" });
    if (pageToken) query.set("pageToken",pageToken);
    const result = await google(path + "?" + query,access_token,"GET",undefined,signal);
    // A calendar removed from Google has no DASH events to clean up.
    if (result.status === 404 && conn.disconnecting) return;
    if (result.status === 404) throw new CalendarError("The Google calendar was removed. Disconnect it and connect again.");
    const list = await (await check(result)).json() as { items?: GoogleItem[]; nextPageToken?: string };
    for (const item of list.items ?? []) {
      const id = item.extendedProperties?.private?.dashEvent;
      if (id) current.set(id,item);
    }
    pageToken = list.nextPageToken || "";
  } while(pageToken);
  // Remove cancellations, opt-outs, and access changes before publishing new events.
  const desired = new Set(conn.events.map(event => event.id));
  for (const [id,item] of current) {
    if (desired.has(id)) continue;
    const response = await google(path + "/" + encodeURIComponent(item.id) + "?sendUpdates=none",access_token,"DELETE",undefined,signal);
    if (response.status !== 404 && response.status !== 410) await check(response);
  }
  for (const event of conn.events) {
    const eventBody = googleEvent(event,portal);
    const signature = await hash(JSON.stringify(eventBody));
    const existing = current.get(event.id);
    if (existing?.extendedProperties?.private?.dashSignature === signature) continue;
    const body = { ...eventBody,extendedProperties: { private: { dashManaged: "true",dashEvent: event.id,dashSignature: signature } } };
    await check(await google(path + (existing ? "/" + encodeURIComponent(existing.id) : "") + "?sendUpdates=none",
      access_token,existing ? "PATCH" : "POST",body,signal));
  }
}

export async function handleCalendar(request: Request) {
  if (request.method === "OPTIONS") return new Response(null,{ status:204,headers });
  const c = config();
  const url = new URL(request.url);
  if (request.method === "GET" && url.pathname.endsWith("/callback")) {
    if (!configured(c)) return redirect("setup");
    try {
      const state = url.searchParams.get("state") || "";
      if (!/^[\w-]{43}$/.test(state)) return redirect("expired");
      const claim = await system<{profile_id:string;scope:string;verifier:string} | null>("consume",{ state_hash:await hash(state) });
      if (!claim?.profile_id) return redirect("expired");
      const code = url.searchParams.get("code");
      if (!code) return redirect("cancelled");
      const token = await exchange({ client_id:c.client_id,client_secret:c.client_secret,grant_type:"authorization_code",
        redirect_uri:callback,code,code_verifier:claim.verifier });
      if (!token.refresh_token || !token.scope?.split(" ").includes(scope)) return redirect("permission");
      const identity = await fetch("https://openidconnect.googleapis.com/v1/userinfo",{ headers:{ Authorization:"Bearer "+token.access_token },signal:AbortSignal.timeout(8000) });
      if (!identity.ok) return redirect("permission");
      const googleUser = await identity.json() as { sub:string; email:string; email_verified:boolean };
      const profile = await db.from("profiles").select("email").eq("id",claim.profile_id).eq("active",true).maybeSingle();
      if (!googleUser.sub || !googleUser.email_verified || !profile.data?.email ||
        profile.data.email.toLowerCase() !== googleUser.email?.toLowerCase()) return redirect("account");
      await system("connect",{ ...claim,google_subject:googleUser.sub,
        encrypted_refresh_token:await encrypt(token.refresh_token,await encryptionKey(),claim.profile_id+":"+claim.scope+":"+googleUser.sub) });
      return redirect("connected");
    } catch {
      return redirect("failed");
    }
  }
  if (request.method !== "POST") return json({ error:"Method not allowed." },405);
  try {
    const body = await request.json();
    if (body.action === "worker") {
      const token = request.headers.get("X-Payroll-Worker");
      if (!token || !/^[a-f0-9]{64}$/.test(token) || (await db.rpc("payroll_worker_authorized",{ token })).data !== true)
        return json({ error:"Unauthorized." },401);
      if (!configured(c)) return json({ configured:false });
      const deadline = AbortSignal.timeout(42_000);
      const key = await encryptionKey();
      let processed = 0;
      while (processed < 5 && !deadline.aborted) {
        const conn = await system<Connection | null>("claim");
        if (!conn?.id) break;
        let error: string | null = null;
        try { await reconcile(conn,c,key,deadline); }
        catch (failure) { error = failure instanceof CalendarError ? failure.message : "Calendar could not finish syncing. DASH will retry."; }
        await system("finish",{ id:conn.id,lease:conn.lease,disconnect:conn.disconnecting,error });
        processed++;
      }
      return json({ processed });
    }
    const access = request.headers.get("Authorization")?.replace(/^Bearer\s+/i,"");
    const auth = access ? await db.auth.getUser(access) : null;
    if (!auth?.data.user?.id) return json({ error:"Sign in to connect Google Calendar." },401);
    const profile = await db.from("profiles").select("email,role").eq("id",auth.data.user.id).eq("active",true).maybeSingle();
    const target = profile.data?.role === "admin" ? "company" : profile.data?.role === "supervisor" ? "visits" : null;
    if (!target) return json({ error:"Calendar sync is available to admins and Area Supervisors." },403);
    const params = { profile_id:auth.data.user.id,scope:target };
    if (body.action === "status") return json({ ...await system<object>("status",params),configured:configured(c) });
    if (!configured(c)) return json({ error:"Google Calendar is awaiting administrator setup." },503);
    if (body.action === "disconnect") { await system("disconnect",params); return json({ ok:true }); }
    if (body.action !== "connect") return json({ error:"Unknown calendar action." },400);
    const verifier = random(), state = random();
    await system("begin",{ ...params,state_hash:await hash(state),verifier });
    const consent = new URL("https://accounts.google.com/o/oauth2/v2/auth");
    consent.search = new URLSearchParams({
      client_id:c.client_id,redirect_uri:callback,response_type:"code",access_type:"offline",prompt:"consent",
      scope:"openid email " + scope,state,code_challenge:await challenge(verifier),code_challenge_method:"S256",
      login_hint:profile.data?.email ?? "",
    }).toString();
    return json({ url:consent.href });
  } catch (error) {
    return json({ error:error instanceof CalendarError ? error.message : "Google Calendar could not complete the request." },400);
  }
}

Deno.serve(handleCalendar);
