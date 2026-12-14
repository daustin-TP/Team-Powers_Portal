import assert from "node:assert/strict";
import test from "node:test";
import { estimateGeneratedSchedule } from "../src/lib/scheduleBaseline.ts";

test("legacy generated hours include deleted shifts and their original times", () => {
  const original = { id: "deleted", day_of_week: 0, source: "suggested", start_time: "19:00", end_time: "01:00" };
  const edited = { ...original, source: "manual", end_time: "02:00" };
  const shifts = [
    { id: "kept", day_of_week: 0, source: "suggested", start_time: "10:00", end_time: "14:00" },
    { id: "manual", day_of_week: 0, source: "manual", start_time: "12:00", end_time: "17:00" },
  ];
  const changes = [
    { change_type: "removed", day_of_week: 0, shift_id: null, before_state: edited },
    { change_type: "time_edited", day_of_week: 0, shift_id: null, before_state: original },
  ];
  const result = estimateGeneratedSchedule(shifts, changes, [{ day_of_week: 0, projected_sales: 400 }]);
  assert.deepEqual(result[0], { hours: 10, projected_sales: 400 });
  assert.deepEqual(result[1], { hours: 0, projected_sales: 0 });
});
