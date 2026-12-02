import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";

const read = file => readFileSync(new URL(file, import.meta.url), "utf8");
const model = { exports: {} };
vm.runInNewContext(ts.transpileModule(read("../supabase/functions/_shared/leadershipPromotions.ts"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, model);

test("a leadership review comes due 60 or 90 calendar days after the effective date", () => {
  const { promotionDueDate, promotionReviewStatus } = model.exports;
  assert.equal(promotionDueDate("2026-12-02", 60), "2027-01-31");
  assert.equal(promotionDueDate("2026-12-02", 90), "2027-03-02");
  assert.equal(promotionDueDate("2026-09-08", 60), "2026-11-07");
  assert.equal(promotionReviewStatus("2027-01-31", null, "2027-01-30"), "Upcoming");
  assert.equal(promotionReviewStatus("2027-01-31", null, "2027-01-31"), "Due today");
  assert.equal(promotionReviewStatus("2027-01-31", null, "2027-02-01"), "Past due");
  assert.equal(promotionReviewStatus("2027-01-31", "2027-02-01T12:00:00Z", "2027-02-01"), "Completed");
});

test("promotion email claims are service-only and private payroll notes aren't selected for delivery", () => {
  const migration = read("../supabase/migrations/20261202160217_leadership_promotion_followups.sql");
  const worker = read("../supabase/functions/evaluation-reminders/index.ts");
  assert.match(migration, /grant execute on function public\.claim_leadership_promotion_reminders\(date\) to service_role/);
  const claim = migration.slice(migration.indexOf("create function public.claim_leadership_promotion_reminders"));
  assert.doesNotMatch(claim, /promotion_notes|outcome/);
  assert.match(claim, /p\.completed_at is null/);
  assert.match(worker, /eq\("due_date",reminder\.due_date\).*\.is\("completed_at",null\)/);
  assert.match(worker, /searchParams\.set\("evaluations","promotions"\)/);
});

test("promotion reminders use an active admin reviewer or the recording admin", () => {
  const migration = read("../supabase/migrations/20261202161732_restrict_promotion_reminders_to_admins.sql");
  const worker = read("../supabase/functions/evaluation-reminders/index.ts");
  assert.match(migration, /profile\.id in \(p\.reviewer_id,p\.created_by\).*profile\.active.*profile\.role='admin'/);
  assert.match(migration, /order by \(profile\.id=p\.reviewer_id\) desc/);
  assert.match(worker, /\.eq\("role","admin"\)\.eq\("active",true\)/);
  assert.match(worker, /to:recipient\.email\.trim\(\)/);
});
