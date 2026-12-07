type Store = { id: string; name: string; store_number: string | null };
type Area = { id: string; name: string; stores: Store[] };
type Visit = { id: string; supervisor_id: string; store_id: string; visit_date: string; type: string; wins: unknown; schedule_id?: string | null };
type PlannedVisit = {
  id: string; supervisor_id: string; store_id: string; store_name: string; visit_date: string; start_time: string; type: string;
};
type Followup = {
  supervisor_id: string; store_id: string; store_name: string; metric: string; note: string;
  assigned_by: string; assigned_at: string; outcome: string | null; responded_at: string | null;
};
export type DigestPayload = {
  areas: Area[]; visits: Visit[]; planned?: PlannedVisit[]; notes: Record<string, string>; followups?: Followup[];
};

const requiredStoreVisits = ["General Supervisor Visit", "Game Day visit"];
const trackedVisitTypes = new Set(["Rush observation", "Opening visit", "Closed visit", "Closing visit"]);
const escape = (value: string) => value.replace(/[&<>"']/g, char => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" })[char]!);
const nameOf = (store: Store) => [store.name, store.store_number].filter(Boolean).join(" · ");
const label = (date: Date) => new Intl.DateTimeFormat("en-US", { month:"short", day:"numeric", year:"numeric", timeZone:"UTC" }).format(date);
const actionDate = (value: string) => new Date(value).toLocaleDateString("en-US", { month:"short", day:"numeric", timeZone:"America/Chicago" });
const metricLabels = new Map([
  ["sales","Sales"], ["labor","Labor"], ["food","Food variance"], ["splh","SPLH"],
  ["load","Load"], ["adt","ADT"], ["extreme","Extreme %"],
]);
const clean = (value: unknown, length = 180) => {
  const simplified = typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
  return simplified.length > length ? simplified.slice(0, length - 1).trimEnd() + "…" : simplified;
};

function missingPlannedVisits(planned: PlannedVisit[], submitted: Visit[]) {
  const unlinked = submitted.filter(visit => !visit.schedule_id);
  return planned.filter(plan => {
    const matches = (log: Visit) => log.store_id === plan.store_id && log.type === plan.type;
    if (submitted.some(log => log.schedule_id === plan.id && matches(log))) return false;
    const index = unlinked.findIndex(log => log.visit_date === plan.visit_date && matches(log));
    if (index < 0) return true;
    unlinked.splice(index, 1);
    return false;
  });
}

function plannedLabel(visit: PlannedVisit) {
  const [hour, minute] = visit.start_time.split(":").map(Number);
  const time = `${hour % 12 || 12}:${String(minute).padStart(2, "0")} ${hour < 12 ? "a.m." : "p.m."}`;
  const date = new Date(visit.visit_date + "T12:00:00Z")
    .toLocaleDateString("en-US", { weekday:"short", month:"short", day:"numeric", timeZone:"UTC" });
  return `${visit.store_name} · ${visit.type} · ${date}, ${time}`;
}

export function digestSummary(payload: DigestPayload) {
  const missingStores = new Set<string>();
  const allStores = new Set(payload.areas.flatMap(area => area.stores.map(store => store.id)));
  const submitted = payload.visits.filter(visit => allStores.has(visit.store_id));
  const areas = payload.areas.map(area => {
    const visits = submitted.filter(visit => visit.supervisor_id === area.id);
    const stores = area.stores.map(store => {
      const logs = visits.filter(visit => visit.store_id === store.id);
      const missing = requiredStoreVisits.filter(type => !logs.some(visit => visit.type === type));
      if (missing.length) missingStores.add(store.id);
      return { store, missing, submitted: logs.length };
    });
    const planned = (payload.planned ?? []).filter(visit =>
      visit.supervisor_id === area.id && allStores.has(visit.store_id) && trackedVisitTypes.has(visit.type));
    const missing = missingPlannedVisits(planned, visits);
    const totals = new Map<string, number>();
    for (const visit of visits) totals.set(visit.type, (totals.get(visit.type) ?? 0) + 1);
    const highlights = visits.flatMap(visit => {
      const win = Array.isArray(visit.wins) ? visit.wins.map(value => clean(value)).find(Boolean) : "";
      return win ? [{ id: visit.id, text: win, store: area.stores.find(store => store.id === visit.store_id)?.name }] : [];
    }).slice(0, 3);
    const areaStoreIds = new Set(area.stores.map(store => store.id));
    const followups = (payload.followups ?? [])
      .filter(action => action.supervisor_id === area.id && areaStoreIds.has(action.store_id))
      .sort((left,right) => Number(Boolean(left.outcome)) - Number(Boolean(right.outcome)));
    return { area, stores, missing, planned: planned.length, highlights, totals: [...totals],
      notes: clean(payload.notes[area.id], 280), submitted: visits.length, followups };
  });
  return { areas, total: submitted.length, storeCount: allStores.size, missingCount: missingStores.size };
}

export function digestEmail(week: string, payload: DigestPayload, portal: string) {
  const start = new Date(week + "T12:00:00Z");
  const end = new Date(start);
  end.setUTCDate(start.getUTCDate() + 6);
  const range = `${label(start)} – ${label(end)}`;
  const summary = digestSummary(payload);
  const subject = `DASH · Area Supervisor weekly recap · ${range}`;
  const attention = `${summary.missingCount} of ${summary.storeCount} stores missing required submissions`;
  const missingPlanned = summary.areas.reduce((total, area) => total + area.missing.length, 0);
  const plannedCount = summary.areas.reduce((total, area) => total + area.planned, 0);
  const planAttention = `${missingPlanned} of ${plannedCount} planned rush, opening, closed, or closing visits missing a submitted log`;
  const headline = `${summary.total} submitted visit logs · ${summary.storeCount - summary.missingCount}/${summary.storeCount} stores met their per-store visit requirements`;
  const status = (missing: string[]) => missing.length ? `Missing: ${missing.join(", ")}` : "Both required visits submitted";
  const mix = (area: typeof summary.areas[number]) => area.missing.length ? "Planned visits missing a submitted log" :
    area.planned ? "All tracked planned visits have submitted logs" : "No rush, opening, closed, or closing visits planned";
  const completions = (area: typeof summary.areas[number]) => area.totals.length
    ? area.totals.map(([type, count]) => `${count} × ${type}`).join(" · ") : "No visit logs submitted.";
  const actions = summary.areas.flatMap(area => area.followups);
  const completedActions = actions.filter(action => action.outcome).length;
  const actionSummary = actions.length
    ? `Area Focus follow-ups · ${actions.length - completedActions} awaiting action · ${completedActions} action taken` : "";
  const actionTitle = (action: Followup) => `${action.store_name} · ${metricLabels.get(action.metric) ?? action.metric}`;
  const assignment = (action: Followup) => `Assigned by ${action.assigned_by} · ${actionDate(action.assigned_at)}`;
  const response = (action: Followup) => action.responded_at ? `Action taken · ${actionDate(action.responded_at)}` : "Awaiting action";
  const text = [subject, headline, attention, planAttention, actionSummary,
    ...summary.areas.map(area => [area.area.name, mix(area), ...area.missing.map(plannedLabel), completions(area),
      ...area.stores.map(item => `${nameOf(item.store)} — ${status(item.missing)}`),
      ...(area.followups.length ? ["Area Focus follow-ups", ...area.followups.map(action => [
        actionTitle(action), assignment(action), `Requested: ${action.note}`,
        response(action), action.outcome ?? "",
      ].filter(Boolean).join("\n"))] : []),
      ...area.highlights.map(item => `${item.store ? item.store + ": " : ""}${item.text}`),
      area.notes ? `Weekly notes: ${area.notes}` : "",
    ].filter(Boolean).join("\n")),
    `Visit logs submitted by 8:00 a.m. Central Monday.\n${portal}`,
  ].filter(Boolean).join("\n\n");
  const color = summary.missingCount ? "#8a251d" : "#176647";
  const link = (id: string) => { const url = new URL(portal); url.searchParams.set("visit_log", id); return escape(url.toString()); };
  const html = `<!doctype html><html lang="en"><body style="margin:0;background:#eef3f8;color:#132943;font:15px/1.45 Arial,sans-serif">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr><td align="center" style="padding:16px 8px">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:670px;background:#fff;border:1px solid #d3dee9;border-radius:12px">
<tr><td style="padding:17px 24px;background:#0a1729;color:#edf5ff"><strong style="font-size:26px;font-style:italic"><span style="color:#ff5260">DA</span><span style="color:#52afff">SH</span>os</strong> &nbsp; <b style="font-size:12px">TEAM POWERS OPERATIONS SYSTEM</b></td></tr>
<tr><td style="padding:20px 24px"><h1 style="font-size:25px;margin:0">Area Supervisor weekly recap</h1><p style="margin:4px 0 16px;color:#536981">${escape(range)}</p>
<p style="padding:12px;background:#edf5fc"><strong>${escape(headline)}</strong><br><b style="color:${color}">${escape(attention)}</b><br><b style="color:${missingPlanned ? "#8a251d" : "#176647"}">${escape(planAttention)}</b></p>
${actionSummary ? `<p style="padding:10px 12px;background:#edf5fc;margin:0"><strong>${escape(actionSummary)}</strong></p>` : ""}
${summary.areas.map(area => `<section style="margin-top:20px;padding-top:15px;border-top:1px solid #d9e3ee">
<h2 style="font-size:19px;margin:0 0 5px">${escape(area.area.name)} <span style="color:#536981;font-size:13px">· ${area.submitted} submitted</span></h2>
<p style="margin:0 0 8px;color:${area.missing.length ? "#8a251d" : "#176647"}"><strong>${escape(mix(area))}</strong></p>
${area.missing.length ? `<ul style="margin:0 0 10px;padding-left:18px;color:#8a251d">${area.missing.map(visit => `<li>${escape(plannedLabel(visit))}</li>`).join("")}</ul>` : ""}
<p style="margin:0 0 10px">${escape(completions(area))}</p>
<table width="100%" cellspacing="0" cellpadding="0" style="font-size:14px">
${[...area.stores].sort((a,b) => b.missing.length-a.missing.length).map(item => `<tr><td style="padding:7px;border-top:1px solid #e3eaf2"><strong>${escape(nameOf(item.store))}</strong></td><td style="padding:7px;border-top:1px solid #e3eaf2;color:${item.missing.length ? "#8a251d" : "#176647"}">${escape(status(item.missing))}</td></tr>`).join("")}
</table>
${area.followups.length ? `<h3 style="font-size:15px;margin:14px 0 5px">Area Focus follow-ups</h3>
${area.followups.map(action => `<div style="margin:0 0 7px;padding:9px 11px;background:#f5f8fb;border-left:3px solid ${action.outcome ? "#176647" : "#b26b11"}">
<strong>${escape(actionTitle(action))}</strong> <span style="color:#536981;font-size:12px">· ${escape(assignment(action))}</span><br>
<b>Requested</b> ${escape(action.note)}<br><strong style="color:${action.outcome ? "#176647" : "#8a4c08"}">${escape(response(action))}</strong>${action.outcome ? `<br>${escape(action.outcome)}` : ""}
</div>`).join("")}` : ""}
${area.highlights.length ? `<p style="margin:12px 0 3px"><strong>Visit highlights</strong></p><ul style="margin:0 0 8px;padding-left:18px">${area.highlights.map(item => `<li><a style="color:#075da7" href="${link(item.id)}">${escape(item.store ? item.store + ": " + item.text : item.text)}</a></li>`).join("")}</ul>` : ""}
${area.notes ? `<p style="margin:8px 0 0"><strong>Weekly notes</strong><br>${escape(area.notes)}</p>` : ""}
</section>`).join("")}
<p style="margin:22px 0 0"><a href="${escape(portal)}" style="display:inline-block;background:#075da7;color:#fff;padding:9px 14px;border-radius:7px;text-decoration:none;font-weight:bold">Open DASH</a></p>
</td></tr><tr><td style="padding:12px 24px;border-top:1px solid #d9e3ee;color:#536981;font-size:12px">Visit logs submitted by 8:00 a.m. Central Monday · Team Powers</td></tr>
</table></td></tr></table></body></html>`;
  return { subject, text, html };
}
