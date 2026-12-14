type ShiftTiming = { start_time: string; end_time: string };
type ScheduledShift = ShiftTiming & { id: string; day_of_week: number; source: string };
type ShiftChange = {
  day_of_week: number;
  shift_id: string | null;
  change_type: string;
  before_state: Record<string, unknown> | null;
};

export type GeneratedScheduleDay = { hours: number; projected_sales: number };

export function shiftHours(shift: ShiftTiming) {
  const [startHour, startMinute] = shift.start_time.split(":").map(Number);
  const [endHour, endMinute] = shift.end_time.split(":").map(Number);
  let minutes = endHour * 60 + endMinute - (startHour * 60 + startMinute);
  if (minutes <= 0) minutes += 24 * 60;
  return minutes / 60;
}

// Legacy weeks have no forecast snapshot. The audit log still contains the
// first time change and the last state of a deleted shift, including its ID.
export function estimateGeneratedSchedule(
  shifts: ScheduledShift[],
  newestFirstChanges: ShiftChange[],
  projections: { day_of_week: number; projected_sales: number }[],
): GeneratedScheduleDay[] {
  const original = new Map<string, { day: number; timing: ShiftTiming }>();
  for (const shift of shifts) {
    if (shift.source === "suggested") original.set(shift.id, { day: shift.day_of_week, timing: shift });
  }
  for (const change of [...newestFirstChanges].reverse()) {
    const state = change.before_state;
    if (state?.source !== "suggested" || typeof state.start_time !== "string" || typeof state.end_time !== "string") continue;
    const id = typeof state.id === "string" ? state.id : change.shift_id;
    if (!id || original.has(id)) continue;
    original.set(id, { day: change.day_of_week, timing: { start_time: state.start_time, end_time: state.end_time } });
  }
  return Array.from({ length: 7 }, (_, index) => ({
    hours: Array.from(original.values()).filter(({ day }) => day === index).reduce((sum, { timing }) => sum + shiftHours(timing), 0),
    projected_sales: Number(projections.find((day) => day.day_of_week === index)?.projected_sales ?? 0),
  }));
}
