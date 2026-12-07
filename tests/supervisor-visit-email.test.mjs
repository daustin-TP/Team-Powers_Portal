import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";
import * as model from "../supabase/functions/supervisor-visit-email/model.ts";
const { visitDocument, visitEmail } = model;
import { initialVisitTemplateData, templateForVisit } from "../supabase/functions/_shared/visitTemplates.ts";

const visit = {
  id: "60069645-76cd-4aa4-8e0a-05cdf1792045", store_id: "store", supervisor_name: "Sample Supervisor",
  visit_date: "2026-11-30", visit_time: "11:30:00", manager_name: "Sample Manager", completion_percent: 85,
  form_data: {
    visitType: "General Supervisor Visit",
    visitNotes: { systems: "A detailed systems note.", review: "Final coaching note." },
    checks: { prep_list: { rating: "yes", comment: "Reviewed as a team." } },
    keyWins: ["The makeline was stocked."],
    opportunities: ["Refresh the posted goals."],
    followUps: [{ item: "Update board", owner: "Manager", dueDate: "2026-12-02", completed: false }, { completed: false }],
  },
};

test("the closed-store checklist is separate from closing and preserves earlier closed visits", () => {
  const form = initialVisitTemplateData("Closed visit");
  const closed = templateForVisit("Closed visit");
  assert.equal(closed.title, "Closed Store Visit");
  assert.equal(templateForVisit("Closing visit").title, "Closing Visit Evaluation");
  assert.deepEqual(closed.sections.find(section => section.key === "closed_security").fields[0].options, ["Before open", "After close"]);
  assert.equal(closed.sections.find(section => section.key === "closed_variances").fields.length, 20);
  assert.equal(closed.sections.find(section => section.key === "closed_inventory").fields.length, 12);
  const fresh = visitDocument({ ...visit, form_data: { visitType: "Closed visit", templateData: {
    ...form, closed_timing: "Before open", closed_inventory_1_difference: "2", closed_condition: "Acceptable",
  } } }, "Example store");
  assert.equal(fresh.title, "Closed Store Visit");
  assert.equal(fresh.managerLabel, "Previous closing manager");
  assert.ok(fresh.sections.some(section => section.fields.some(field => field.label.includes("Difference") && field.value === "2")));
  const earlier = visitDocument({ ...visit, form_data: { ...visit.form_data, visitType: "Closed visit" } }, "Example store");
  assert.equal(earlier.title, "Closed visit");
  assert.ok(earlier.sections.some(section => section.fields.some(field => field.value === "Reviewed as a team.")));
});

test("store manager gets the attached-report copy without any DASH visit link", () => {
  const copy = visitEmail(visit, "Smithville 5491", "https://dash.example/", true, 2);
  assert.equal(copy.subject, "Visit submitted · Smithville 5491 · General Supervisor Visit");
  assert.match(copy.html, /complete visit report is attached as a PDF/);
  assert.doesNotMatch(copy.text + copy.html, /visit_log=|photos available in DASH/);
  assert.match(copy.text, /Due Dec 2, 2026/);
  const leader = visitEmail(visit, "Smithville 5491", "https://dash.example/", false, 2);
  assert.match(leader.html, /visit_log=60069645-76cd-4aa4-8e0a-05cdf1792045/);
  assert.match(leader.text, /2 photos available in DASH/);
});

test("complete manager report uses shared visit questions and includes all recorded notes", () => {
  const doc = visitDocument(visit, "Smithville 5491");
  const fields = doc.sections.flatMap(section => section.fields);
  assert.ok(fields.some(field => field.label === "Daily prep list in use" && field.value === "Yes"));
  assert.ok(fields.some(field => field.value === "Reviewed as a team."));
  assert.ok(fields.some(field => field.value === "A detailed systems note."));
  assert.ok(fields.some(field => field.value === "Final coaching note."));
  assert.equal(fields.filter(field => field.label === "Completed?").length, 1);
  const template = visitDocument({ ...visit, form_data: { visitType: "Game Day visit", templateData: { wtd_sales: "12000" } } }, "Smithville");
  assert.ok(template.sections.some(section => section.fields.some(field => field.label === "Week-to-date sales" && field.value === "12000")));
});

test("manager PDF paginates detailed notes and embeds compatible photo evidence", () => {
  const require = createRequire(import.meta.url);
  const context = { exports: {}, Uint8Array, require: (name) => name === "npm:jspdf@4.2.1" ? require("jspdf") : model };
  const source = readFileSync(new URL("../supabase/functions/supervisor-visit-email/pdf.ts", import.meta.url), "utf8");
  vm.runInNewContext(ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, context);
  const pdf = context.exports.visitAttachment({
    ...visit,
    form_data: { ...visit.form_data, visitNotes: { review: "Long follow-up note. ".repeat(600) } },
  }, "Smithville 5491", [{
    label: "Sample photo",
    format: "PNG",
    bytes: new Uint8Array(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAABAAAAAKCAIAAAAy3EnLAAAAGklEQVR4nGNkYPjPQApgIkk1w6gG4gDtgxUA+jYBEw7VJ9EAAAAASUVORK5CYII=", "base64")),
  }]);
  const encoding = Buffer.from(pdf).toString("latin1");
  assert.match(encoding, /^%PDF-/);
  assert.match(encoding, /\/Count [2-9]/);
  assert.ok(/\/Subtype \/Image/.test(encoding), "PDF should contain an embedded image");
});
