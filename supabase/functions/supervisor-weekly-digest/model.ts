type Store = { id: string; name: string; store_number: string | null };
type Area = { id: string; name: string; stores: Store[] };
type Visit = { id: string; supervisor_id: string; store_id: string; visit_date: string; type: string; wins: unknown };
export type DigestPayload = { areas: Area[]; unassigned: Store[]; visits: Visit[]; notes: Record<string, string> };

const requiredStoreVisits = ["General Supervisor Visit", "Game Day visit"];
const requiredAreaVisits = ["Opening visit", "Closing visit", "Closed visit", "Feel-good visit"];
const escape = (value: string) => value.replace(/[&<>"']/g, char => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" })[char]!);
const nameOf = (store: Store) => [store.name, store.store_number].filter(Boolean).join(" · ");
const label = (date: Date) => new Intl.DateTimeFormat("en-US", { month:"short", day:"numeric", year:"numeric", timeZone:"UTC" }).format(date);
const clean = (value: unknown, length = 180) => {
  const simplified = typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
  return simplified.length > length ? simplified.slice(0, length - 1).trimEnd() + "…" : simplified;
};

export function digestSummary(payload: DigestPayload) {
  const missingStores = new Set(payload.unassigned.map(store => store.id));
  const allStores = new Set(missingStores);
  const areas = payload.areas.map(area => {
    const visits = payload.visits.filter(visit => visit.supervisor_id === area.id);
    const stores = area.stores.map(store => {
      allStores.add(store.id);
      const logs = visits.filter(visit => visit.store_id === store.id);
      const missing = requiredStoreVisits.filter(type => !logs.some(visit => visit.type === type));
      if (missing.length) missingStores.add(store.id);
      return { store, missing, submitted: logs.length };
    });
    const missing = requiredAreaVisits.filter(type => !visits.some(visit => visit.type === type));
    const rushDays = visits.filter(visit => visit.type === "Rush observation")
      .map(visit => new Date(visit.visit_date + "T12:00:00Z").getUTCDay());
    if (!rushDays.some(day => day >= 1 && day <= 4)) missing.push("Weeknight rush observation (Mon–Thu)");
    if (!rushDays.some(day => day === 5 || day === 6)) missing.push("Weekend rush observation (Fri/Sat)");
    const totals = new Map<string, number>();
    for (const visit of visits) totals.set(visit.type, (totals.get(visit.type) ?? 0) + 1);
    const highlights = visits.flatMap(visit => {
      const win = Array.isArray(visit.wins) ? visit.wins.map(value => clean(value)).find(Boolean) : "";
      return win ? [{ id: visit.id, text: win, store: area.stores.find(store => store.id === visit.store_id)?.name }] : [];
    }).slice(0, 3);
    return { area, stores, missing, highlights, totals: [...totals], notes: clean(payload.notes[area.id], 280), submitted: visits.length };
  });
  return { areas, total: payload.visits.length, storeCount: allStores.size, missingCount: missingStores.size };
}

export function digestEmail(week: string, payload: DigestPayload, portal: string) {
  const start = new Date(week + "T12:00:00Z");
  const end = new Date(start);
  end.setUTCDate(start.getUTCDate() + 6);
  const range = `${label(start)} – ${label(end)}`;
  const summary = digestSummary(payload);
  const subject = `DASH · Area Supervisor weekly recap · ${range}`;
  const attention = `${summary.missingCount} of ${summary.storeCount} stores missing required submissions`;
  const headline = `${summary.total} submitted visit logs · ${summary.storeCount - summary.missingCount}/${summary.storeCount} stores met their per-store visit requirements`;
  const unassigned = payload.unassigned.map(nameOf);
  const status = (missing: string[]) => missing.length ? `Missing: ${missing.join(", ")}` : "Both required visits submitted";
  const mix = (area: typeof summary.areas[number]) => area.missing.length ? `Still due: ${area.missing.join(", ")}` : "Required area visit mix submitted";
  const completions = (area: typeof summary.areas[number]) => area.totals.length
    ? area.totals.map(([type, count]) => `${count} × ${type}`).join(" · ") : "No visit logs submitted.";
  const text = [subject, headline, attention,
    ...(unassigned.length ? [`No Area Supervisor assigned: ${unassigned.join(", ")}`] : []),
    ...summary.areas.map(area => [area.area.name, mix(area), completions(area),
      ...area.stores.map(item => `${nameOf(item.store)} — ${status(item.missing)}`),
      ...area.highlights.map(item => `${item.store ? item.store + ": " : ""}${item.text}`),
      area.notes ? `Weekly notes: ${area.notes}` : "",
    ].filter(Boolean).join("\n")),
    `Visit logs submitted by 8:00 a.m. Central Monday.\n${portal}`,
  ].join("\n\n");
  const color = summary.missingCount ? "#8a251d" : "#176647";
  const link = (id: string) => { const url = new URL(portal); url.searchParams.set("visit_log", id); return escape(url.toString()); };
  const html = `<!doctype html><html lang="en"><body style="margin:0;background:#eef3f8;color:#132943;font:15px/1.45 Arial,sans-serif">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr><td align="center" style="padding:16px 8px">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:670px;background:#fff;border:1px solid #d3dee9;border-radius:12px">
<tr><td style="padding:17px 24px;background:#0a1729;color:#edf5ff"><strong style="font-size:26px;font-style:italic"><span style="color:#ff5260">DA</span><span style="color:#52afff">SH</span>os</strong> &nbsp; <b style="font-size:12px">TEAM POWERS OPERATIONS SYSTEM</b></td></tr>
<tr><td style="padding:20px 24px"><h1 style="font-size:25px;margin:0">Area Supervisor weekly recap</h1><p style="margin:4px 0 16px;color:#536981">${escape(range)}</p>
<p style="padding:12px;background:#edf5fc"><strong>${escape(headline)}</strong><br><b style="color:${color}">${escape(attention)}</b></p>
${unassigned.length ? `<p style="padding:10px;background:#fff0ed;color:#8a251d"><strong>No Area Supervisor assigned</strong><br>${escape(unassigned.join(", "))}</p>` : ""}
${summary.areas.map(area => `<section style="margin-top:20px;padding-top:15px;border-top:1px solid #d9e3ee">
<h2 style="font-size:19px;margin:0 0 5px">${escape(area.area.name)} <span style="color:#536981;font-size:13px">· ${area.submitted} submitted</span></h2>
<p style="margin:0 0 8px;color:${area.missing.length ? "#8a251d" : "#176647"}"><strong>${escape(mix(area))}</strong></p>
<p style="margin:0 0 10px">${escape(completions(area))}</p>
<table width="100%" cellspacing="0" cellpadding="0" style="font-size:14px">
${[...area.stores].sort((a,b) => b.missing.length-a.missing.length).map(item => `<tr><td style="padding:7px;border-top:1px solid #e3eaf2"><strong>${escape(nameOf(item.store))}</strong></td><td style="padding:7px;border-top:1px solid #e3eaf2;color:${item.missing.length ? "#8a251d" : "#176647"}">${escape(status(item.missing))}</td></tr>`).join("")}
</table>
${area.highlights.length ? `<p style="margin:12px 0 3px"><strong>Visit highlights</strong></p><ul style="margin:0 0 8px;padding-left:18px">${area.highlights.map(item => `<li><a style="color:#075da7" href="${link(item.id)}">${escape(item.store ? item.store + ": " + item.text : item.text)}</a></li>`).join("")}</ul>` : ""}
${area.notes ? `<p style="margin:8px 0 0"><strong>Weekly notes</strong><br>${escape(area.notes)}</p>` : ""}
</section>`).join("")}
<p style="margin:22px 0 0"><a href="${escape(portal)}" style="display:inline-block;background:#075da7;color:#fff;padding:9px 14px;border-radius:7px;text-decoration:none;font-weight:bold">Open DASH</a></p>
</td></tr><tr><td style="padding:12px 24px;border-top:1px solid #d9e3ee;color:#536981;font-size:12px">Visit logs submitted by 8:00 a.m. Central Monday · Team Powers</td></tr>
</table></td></tr></table></body></html>`;
  return { subject, text, html };
}
