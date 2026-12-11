import { test } from "node:test";
import assert from "node:assert/strict";
import { googleEvent } from "../supabase/functions/google-calendar/event.ts";

const portal = "https://dash.example/";
const event = {
  id: "example", title: "School lunch", store: "Store 1234", start_date: "2026-12-31",
  end_date: "2026-12-31", start_time: "11:00:00", end_time: "12:15:00", all_day: false, annual: false,
};

test("copies schedule details only and disables Google reminders", () => {
  const result = googleEvent({ ...event, notes: "Sensitive employee details" }, portal);
  assert.equal(result.summary, "School lunch · Store 1234");
  assert.equal(result.start.timeZone, "America/Chicago");
  assert.equal(result.end.dateTime, "2026-12-31T12:15:00");
  assert.deepEqual(result.attendees, []);
  assert.deepEqual(result.reminders, { useDefault: false, overrides: [] });
  assert.doesNotMatch(JSON.stringify(result), /Sensitive employee details/);
});

test("Google receives the exclusive end date for all-day and overnight events", () => {
  const allDay = googleEvent({ ...event, all_day: true, annual: true }, portal);
  assert.deepEqual(allDay.start, { date: "2026-12-31" });
  assert.deepEqual(allDay.end, { date: "2027-01-01" });
  assert.deepEqual(allDay.recurrence, ["RRULE:FREQ=YEARLY"]);
  const overnight = googleEvent({ ...event, start_time: "23:30:00", end_time: "00:30:00" }, portal);
  assert.equal(overnight.end.dateTime, "2027-01-01T00:30:00");
});
