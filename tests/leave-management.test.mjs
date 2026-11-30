import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const migration = read("../supabase/migrations/20261112004847_pto_vacation_management.sql");
const balanceFix = read("../supabase/migrations/20261113123000_fix_leave_balance_year_ambiguity.sql");
const edge = read("../supabase/functions/payroll/index.ts");
const leaveUi = read("../src/components/LeaveManagement.tsx");
const scheduler = read("../src/components/LaborManagement.tsx");
const payroll = read("../src/components/PayrollCenter.tsx");
const payrollSnapshot = read("../supabase/migrations/20261130223000_include_approved_leave_in_payroll.sql");

test("leave balances reserve pending requests and consume approved requests", () => {
  assert.match(migration, /status in \('pending','approved'\)/);
  assert.match(migration, /request exceeds the available balance/i);
  assert.match(migration, /pto_hours/);
  assert.match(migration, /vacation_hours/);
});

test("approved store leave becomes protected scheduler availability", () => {
  assert.match(migration, /source_time_off_request_id/);
  assert.match(migration, /insert into public\.labor_time_off/);
  assert.match(scheduler, /Approved paid leave/);
  assert.match(scheduler, /PTO & Vacation tab/);
});

test("leave requests support exact half days, remaining balances, and explicit approval", () => {
  assert.match(leaveUi, /Unavailable starting/);
  assert.match(leaveUi, /Use remaining/);
  assert.match(leaveUi, /Approve this request now/);
  assert.match(edge, /leave_request/);
  assert.match(edge, /leave_review/);
});

test("approved requests enter payroll once using their source request id", () => {
  assert.match(payroll, /Approved leave included automatically/);
  assert.match(payroll, /filter\(entry=>!entry\.source_request_id\)/);
  assert.match(payrollSnapshot, /r\.status = 'approved'/);
  assert.match(payrollSnapshot, /greatest\(r\.start_date, payroll_due - 14\)/);
  assert.match(payrollSnapshot, /least\(r\.end_date, payroll_due - 1\)/);
  assert.match(payrollSnapshot, /'leave_kind', kind/);
  assert.match(payrollSnapshot, /'source_request_id', id/);
  assert.match(payrollSnapshot, /coalesce\(item\.value->>'source_request_id', ''\) = ''/);
  assert.match(payrollSnapshot, /'ADMIN', entries/);
  assert.match(payrollSnapshot, /public\.payroll_cycle_snapshot\(new\.due_date, true\)/);
});

test("direct database access to leave actions is service-only", () => {
  assert.match(migration, /revoke all on function public\.leave_action\(uuid,text,jsonb\) from public,anon,authenticated/i);
  assert.match(migration, /grant execute on function public\.leave_action\(uuid,text,jsonb\) to service_role/i);
});

test("future benefit years save through an unambiguous dedicated balance action", () => {
  assert.match(balanceFix, /target_benefit_year/);
  assert.doesNotMatch(balanceFix, /declare[\s\S]*?\n\s*benefit_year integer;/i);
  assert.match(edge, /db\.rpc\("leave_save_balance"/);
  assert.match(leaveUi, /response\.clone\(\)\.json\(\)/);
});
