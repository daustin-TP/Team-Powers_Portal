import { useEffect, useState } from "react";
import { CalendarDays } from "lucide-react";
import { supabase } from "../lib/supabase";
import type { Profile } from "../types";
import "./GoogleCalendarConnection.css";

type Status = {
  configured: boolean; connected: boolean; can_manage: boolean; last_synced_at: string | null;
  error: string | null; disconnecting: boolean; ready: boolean;
};
const notices: Record<string,string> = {
  connected: "Google account connected. DASH will create the calendar and start syncing.",
  expired: "The connection link expired. Open Connect Google Calendar again.",
  cancelled: "Google Calendar connection was cancelled.",
  permission: "Google Calendar permission was declined or incomplete. Try connecting again.",
  account: "Choose the Google account with the same email as your DASH account.",
  setup: "Google Calendar setup is incomplete.",
  failed: "Google Calendar could not connect. Try again or contact your DASH administrator.",
};

export default function GoogleCalendarConnection({ role }: { role: Profile["role"] }) {
  const [status,setStatus] = useState<Status>();
  const [message,setMessage] = useState(() => notices[new URLSearchParams(location.search).get("calendar_connection") ?? ""] ?? "");
  const [busy,setBusy] = useState(false);
  const [revision,setRevision] = useState(0);
  const company = role === "admin";
  useEffect(() => {
    if (!supabase) return;
    const client = supabase;
    let active = true;
    const url = new URL(location.href);
    if (url.searchParams.has("calendar_connection")) {
      url.searchParams.delete("calendar_connection");
      history.replaceState(history.state,"",url);
    }
    async function load() {
      const {data,error} = await client.functions.invoke("google-calendar",{body:{action:"status"}});
      if (!active) return;
      if (!error) setStatus(data as Status);
      else setMessage("Google Calendar connection status is unavailable.");
    }
    void load();
    const timer = window.setInterval(load,30_000);
    return () => {active=false;window.clearInterval(timer);};
  },[revision]);
  async function run(action: "connect" | "disconnect") {
    if (!supabase || busy) return;
    if (action === "disconnect" && !confirm("Disconnect Google Calendar and remove the DASH events from it?")) return;
    setBusy(true);setMessage("");
    const {data,error}=await supabase.functions.invoke("google-calendar",{body:{action}});
    if (error) {
      const payload = error.context instanceof Response ? await error.context.json().catch(()=>null) : null;
      setMessage(payload?.error ?? "Could not update the Google Calendar connection.");
    } else if (action === "connect") {
      const url = new URL(data.url);
      if (url.origin === "https://accounts.google.com") {location.assign(url);return;}
      setMessage("The Google sign-in link could not be opened.");
    } else {
      setMessage("DASH is removing synced events before disconnecting.");
      setRevision(value=>value+1);
    }
    setBusy(false);
  }
  return <details className="panel calendar-google-settings" open={message ? true : undefined}>
    <summary><CalendarDays size={16} aria-hidden="true"/> Google Calendar</summary>
    <div className="calendar-google-controls">
      <p>{company ? "Sync eligible events to one Team Powers calendar. Share that calendar with your team from Google Calendar."
        : "Sync your DASH visits to a private calendar in your Google account."}</p>
      <p>Synced events have no reminders. Make changes in DASH.</p>
      <p role="status">{message || status?.error || (status?.disconnecting ? "Disconnecting…" : status?.connected
        ? status.ready ? "Connected" : "Creating the Google calendar…" : status?.configured === false
          ? "Google Calendar is awaiting administrator setup." : status ? "Not connected" : "Checking connection…")}</p>
      <div className="button-row">
        {status?.configured && status.can_manage && (!status.connected || status.error) && <button type="button" className="button primary"
          disabled={busy} onClick={()=>void run("connect")}>{status.connected ? "Reconnect Google Calendar" : "Connect Google Calendar"}</button>}
        {status?.connected && status.can_manage && !status.disconnecting && <button type="button" className="button secondary"
          disabled={busy} onClick={()=>void run("disconnect")}>Disconnect</button>}
        {status?.ready && <a className="button secondary" href="https://calendar.google.com/" target="_blank" rel="noreferrer">Open Google Calendar</a>}
      </div>
    </div>
  </details>;
}
