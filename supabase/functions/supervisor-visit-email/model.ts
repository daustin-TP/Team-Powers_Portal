import { visitPaperSections } from "../_shared/visitPaperSections.ts";
import { savedVisitTemplateType, templateForVisit } from "../_shared/visitTemplates.ts";

export type VisitRecord = {
  id: string;
  store_id: string;
  supervisor_name: string;
  visit_date: string;
  visit_time: string | null;
  manager_name: string | null;
  completion_percent: number;
  form_data: Record<string, unknown>;
};

const date = (value: string) => {
  const parsed = new Date(`${value}T12:00:00Z`);
  return Number.isFinite(parsed.valueOf())
    ? parsed.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }) : value;
};
const time = (value: string) => {
  if (!/^\d\d:\d\d/.test(value)) return value;
  const [hour, minute] = value.split(":").map(Number);
  return `${hour % 12 || 12}:${String(minute).padStart(2, "0")} ${hour >= 12 ? "p.m." : "a.m."} CT`;
};
const valueAt = (form: Record<string, unknown>, path: string) => path.split(".").reduce<unknown>((current, key) =>
  current && typeof current === "object" && Object.hasOwn(current, key) ? (current as Record<string, unknown>)[key] : undefined, form);
const string = (value: unknown) => typeof value === "string" ? value.trim() : "";
const strings = (value: unknown) => Array.isArray(value) ? value.map(string).filter(Boolean) : [];
const singleLine = (value: string) => value.replace(/\s+/g, " ").trim();
const shortNote = (value: string) => {
  const cleaned = singleLine(value);
  return cleaned.length > 320 ? `${cleaned.slice(0, 317)}…` : cleaned;
};
const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");

export function visitDocument(visit: VisitRecord, store: string) {
  const form = visit.form_data ?? {};
  const type = string(form.visitType) || "General Supervisor Visit";
  const templateType = savedVisitTemplateType(type, form.templateData);
  const template = templateForVisit(templateType);
  const title = template?.title ?? type;
  const when = [date(visit.visit_date), visit.visit_time ? time(visit.visit_time) : ""].filter(Boolean).join(" · ");
  const knownSections = visitPaperSections(templateType);
  const sections = knownSections.map(section => {
    const fields = section.fields.flatMap((field, index) => {
      if (["store_id", "visitDate", "visitTime", "managerName"].includes(field.key)) return [];
      const raw = valueAt(form, field.key);
      const answer = string(raw);
      let formatted = answer;
      if (typeof raw === "boolean" && field.key.endsWith(".completed")) {
        const item = string(valueAt(form, field.key.replace(/\.completed$/, ".item")));
        formatted = item ? (raw ? "Yes" : "No") : "";
      } else if (answer && field.type === "date") formatted = date(answer);
      else if (answer && field.type === "time") formatted = time(answer);
      else if (answer && field.options) formatted = field.options.find(option =>
        option.toLowerCase().replace("/", "") === answer.toLowerCase()) ?? answer;
      if (!formatted) return [];
      const label = field.label === "Comment" ? `${section.fields[index - 1]?.label ?? "Visit"} — comment` : field.label;
      return [{ label, value: formatted }];
    });
    const note = string(valueAt(form, `visitNotes.${section.key}`));
    if (note) fields.push({ label: "Visit notes", value: note });
    return { title: section.label, fields };
  }).filter(section => section.fields.length > 0);
  const notes = form.visitNotes;
  if (notes && typeof notes === "object" && !Array.isArray(notes)) {
    const additional = Object.entries(notes).flatMap(([key, value]) =>
      !knownSections.some(section => section.key === key) && string(value) ? [{ label: key.replace(/[_-]/g, " "), value: string(value) }] : []);
    if (additional.length) sections.push({ title: "Additional visit notes", fields: additional });
  }
  return { title, type, store, when, supervisor: visit.supervisor_name, manager: visit.manager_name,
    managerLabel: template?.managerLabel ?? "Manager on duty", complete: visit.completion_percent, sections };
}

export function visitEmail(visit: VisitRecord, store: string, portal: string, managerCopy: boolean, photoCount: number) {
  const doc = visitDocument(visit, store);
  const url = new URL(portal);
  url.searchParams.set("visit_log", visit.id);
  const summary = [
    { label: "What went well", value: strings(visit.form_data?.keyWins)[0] },
    { label: "Coaching opportunity", value: strings(visit.form_data?.opportunities)[0] },
  ];
  const followUps = visit.form_data?.followUps;
  const followUp = Array.isArray(followUps) ? followUps.find(item => string(item?.item)) : null;
  if (followUp) summary.push({ label: "Follow-up", value: [
    string(followUp.item), string(followUp.owner), string(followUp.dueDate) ? `Due ${date(followUp.dueDate)}` : "",
  ].filter(Boolean).join(" · ") });
  const visible = summary.filter(item => item.value);
  const action = managerCopy ? "The complete visit report is attached as a PDF." : "View full visit in DASH";
  const photoNote = !managerCopy && photoCount ? `${photoCount} ${photoCount === 1 ? "photo" : "photos"} available in DASH` : "";
  const subject = [ "Visit submitted", store, doc.type ].map(singleLine).join(" · ");
  const text = [doc.title, doc.store, doc.when, `Submitted by ${doc.supervisor}`,
    ...visible.map(item => `${item.label}\n${shortNote(item.value)}`),
    action, managerCopy ? "" : url.toString(), photoNote].filter(Boolean).join("\n\n");
  const html = `<!doctype html><html lang="en"><body style="margin:0;background:#eef3f8;font:15px/1.48 Arial,sans-serif;color:#132943">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr><td align="center" style="padding:18px 10px">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:640px;background:#fff;border:1px solid #d3dee9;border-radius:14px;overflow:hidden">
  <tr><td style="padding:15px 26px;background:#0a1729;color:#edf5ff"><strong style="font-size:25px;font-style:italic"><span style="color:#ff5260">DA</span><span style="color:#52afff">SH</span>os</strong> &nbsp; <span style="font-size:12px;font-weight:bold">TEAM POWERS OPERATIONS SYSTEM</span></td></tr>
  <tr><td style="padding:22px 26px"><h1 style="margin:0;font-size:25px">${escape(doc.title)}</h1><p style="margin:4px 0 16px;color:#536981">${escape(store)}</p>
  <p style="padding:12px 14px;margin:0 0 16px;background:#edf5fc"><strong>${escape(doc.when)}</strong><br>Submitted by ${escape(doc.supervisor)}</p>
  ${visible.map(item => `<p style="margin:0 0 12px"><strong>${escape(item.label)}</strong><br>${escape(shortNote(item.value))}</p>`).join("")}
  ${managerCopy ? `<p style="margin:16px 0 0"><strong>${escape(action)}</strong></p>` : `<p style="margin:18px 0 0"><a href="${escape(url.toString())}" style="background:#075da7;color:#fff;padding:8px 14px;border-radius:7px;text-decoration:none;font-weight:bold">${escape(action)}</a></p>`}
  ${photoNote ? `<p style="margin:8px 0 0;color:#536981">${escape(photoNote)}</p>` : ""}
  </td></tr><tr><td style="padding:10px 26px;border-top:1px solid #dfe8f1;color:#536981;font-size:12px">Team Powers · Area Supervisor Visit Logs</td></tr></table>
  </td></tr></table></body></html>`;
  return { subject, text, html };
}
