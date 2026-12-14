import { createClient } from "npm:@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const forecastMethod = "demand-v12";
type MetricName = "sales" | "oven" | "deliveries";
type ForecastRequest = {
  action?: "generate" | "get";
  store_id?: string;
  week_start?: string;
  weekly_sales_target?: number | null;
  reset_to_default?: boolean;
};
type BaselineSet = { id: string; weeks_count: number; period_end: string; season: "daylight" | "non_daylight" };
type BaselineInterval = {
  baseline_set_id: string;
  day_of_week: number;
  interval_start: string;
  avg_sales: number;
  avg_oven_items: number;
  avg_deliveries: number;
};
type RecentInterval = {
  business_date: string;
  interval_start: string;
  royalty_sales: number;
  oven_items: number;
  delivery_orders: number;
  sales_source_batch_id: string | null;
  oven_source_batch_id: string | null;
  delivery_source_batch_id: string | null;
};
type SchedulingEvent = {
  id: string;
  name: string;
  category: string;
  start_date: string;
  end_date: string;
  all_day: boolean;
  start_time: string | null;
  end_time: string | null;
  impact_mode: "learning" | "manual";
  sales_lift_percent: number | null;
  order_count_lift_percent: number | null;
  oven_items_lift_percent: number | null;
  delivery_lift_percent: number | null;
  historical_demand_weight?: number;
};
type IntervalProjection = {
  business_date: string;
  day_of_week: number;
  interval_start: string;
  projected_sales: number;
  projected_orders: number;
  projected_oven_items: number;
  projected_deliveries: number;
  required_managers: number;
  required_insiders: number;
  required_drivers: number;
  oven_outlier_candidate: boolean;
  oven_outlier_status: "none" | "unreviewed" | "timed_order_week" | "timed_order_recurring" | "ignored_week" | "ignored_recurring" | "keep_full";
  oven_outlier_original: number | null;
  oven_outlier_baseline: number | null;
  oven_prep_minutes: number | null;
};
type IntervalAdjustment = {
  scope: "week" | "recurring";
  week_start: string | null;
  day_of_week: number;
  interval_start: string;
  handling: "timed_order" | "ignore_staffing" | "keep_full";
  prep_minutes: number;
};
type ForecastSettings = Record<string, unknown>;
type SuggestedShift = {
  week_plan_id: string;
  day_of_week: number;
  role: "manager" | "insider" | "driver";
  start_time: string;
  end_time: string;
  assigned_member_id: null;
  source: "suggested";
  notes: string;
};
type FixedShiftCoverage = Pick<SuggestedShift, "day_of_week" | "role" | "start_time" | "end_time">;

const round = (value: number, decimals = 2) => {
  const scale = 10 ** decimals;
  return Math.round((value + Number.EPSILON) * scale) / scale;
};
const clamp = (value: number, minimum: number, maximum: number) => Math.min(maximum, Math.max(minimum, value));
const addDays = (iso: string, days: number) => {
  const date = new Date(`${iso}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};
const daysBetween = (start: string, end: string) => Math.round((new Date(`${end}T12:00:00Z`).getTime() - new Date(`${start}T12:00:00Z`).getTime()) / 86_400_000);
const mondayIndex = (iso: string) => (new Date(`${iso}T12:00:00Z`).getUTCDay() + 6) % 7;
const isCentralDaylight = (iso: string) => {
  const label = new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", timeZoneName: "short" }).format(new Date(`${iso}T18:00:00Z`));
  return label.includes("CDT");
};
const keyFor = (day: number, interval: string) => `${day}|${interval.slice(0, 5)}`;
const timeMinutes = (value: string) => {
  const [hour, minute] = value.slice(0, 5).split(":").map(Number);
  return hour * 60 + minute;
};
const isWithinBusinessHours = (interval: string, open: string, close: string) => {
  const value = timeMinutes(interval);
  const start = timeMinutes(open);
  const end = timeMinutes(close);
  return end <= start ? value >= start || value < end : value >= start && value < end;
};
const metricValue = (row: BaselineInterval | RecentInterval, metric: MetricName) => {
  if (metric === "sales") return Number("avg_sales" in row ? row.avg_sales : row.royalty_sales) || 0;
  if (metric === "oven") return Number("avg_oven_items" in row ? row.avg_oven_items : row.oven_items) || 0;
  return Number("avg_deliveries" in row ? row.avg_deliveries : row.delivery_orders) || 0;
};
const eventIncludesInterval = (event: SchedulingEvent, date: string, interval: string) => {
  if (date < event.start_date || date > event.end_date) return false;
  if (event.all_day || !event.start_time || !event.end_time) return true;
  return isWithinBusinessHours(interval, event.start_time, event.end_time);
};
const isFullDayClosure = (event: SchedulingEvent) =>
  event.impact_mode === "manual" && Number(event.sales_lift_percent) <= -100
  && (event.all_day || !event.start_time || !event.end_time);

type HourlySalesTarget = { business_date: string; hour_start: string; target_sales: number };

export function applyHourlySalesTarget(
  rows: IntervalProjection[],
  sales: number,
  fallback: { orders: number; oven: number; deliveries: number },
) {
  const modeledSales = rows.reduce((sum, row) => sum + row.projected_sales, 0);
  const targetCents = Math.round(sales * 100);
  let cumulativeShare = 0;
  let allocatedCents = 0;
  rows.forEach((row, index) => {
    const baseSales = row.projected_sales;
    cumulativeShare += modeledSales > 0 ? baseSales / modeledSales : 1 / rows.length;
    const cumulativeCents = index === rows.length - 1 ? targetCents : Math.round(targetCents * cumulativeShare);
    const projectedSales = (cumulativeCents - allocatedCents) / 100;
    allocatedCents = cumulativeCents;
    const scale = baseSales > 0 ? projectedSales / baseSales : 0;
    row.projected_sales = projectedSales;
    row.projected_orders = baseSales > 0 ? row.projected_orders * scale : projectedSales * fallback.orders;
    row.projected_oven_items = baseSales > 0 ? row.projected_oven_items * scale : projectedSales * fallback.oven;
    row.projected_deliveries = baseSales > 0 ? row.projected_deliveries * scale : projectedSales * fallback.deliveries;
  });
}

export function unusableDemandDates(
  rows: RecentInterval[],
  historyWeeks: string[],
  expectedSalesDays: Set<number>,
  events: SchedulingEvent[],
) {
  const salesByDate = new Map<string, number>();
  for (const row of rows) {
    if (!row.sales_source_batch_id) continue;
    salesByDate.set(row.business_date, (salesByDate.get(row.business_date) ?? 0) + metricValue(row, "sales"));
  }
  const excludedDates = new Set<string>();
  const excludedWeekEnds = new Set<string>();
  const closures = events.filter(isFullDayClosure);
  for (const week of historyWeeks) {
    const dates = Array.from({ length: 7 }, (_, day) => addDays(week, day));
    const hasSalesUpload = dates.some((date) => salesByDate.has(date));
    for (const day of expectedSalesDays) {
      const date = dates[day];
      const closed = closures.some((event) => date >= event.start_date && date <= event.end_date);
      if (closed || (hasSalesUpload && (salesByDate.get(date) ?? 0) === 0)) {
        excludedDates.add(date);
        excludedWeekEnds.add(dates[6]);
      }
    }
  }
  return { excludedDates, excludedWeekEnds };
}
export function historicalDemandWeight(date: string, events: SchedulingEvent[]) {
  let weight = 1;
  for (const event of events) {
    if (date >= event.start_date && date <= event.end_date) {
      weight = Math.min(weight, Number(event.historical_demand_weight ?? 1));
    }
  }
  return weight;
}
const coefficientOfVariation = (values: number[]) => {
  if (values.length < 2) return null;
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  if (!mean) return null;
  const variance = values.reduce((sum, value) => sum + ((value - mean) ** 2), 0) / values.length;
  return Math.sqrt(variance) / mean;
};
const confidenceLevel = (score: number) => score >= 80 ? "high" : score >= 60 ? "moderate" : "low";
const average = (values: number[]) => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0;
const weightedAverage = (components: Array<{ value: number; weight: number }>) => {
  const usable = components.filter((component) => component.value > 0 && component.weight > 0);
  const weight = usable.reduce((sum, component) => sum + component.weight, 0);
  return weight ? usable.reduce((sum, component) => sum + component.value * component.weight, 0) / weight : 0;
};
const clockTime = (minutes: number) => {
  const normalized = ((Math.round(minutes / 15) * 15) % 1440 + 1440) % 1440;
  return `${String(Math.floor(normalized / 60)).padStart(2, "0")}:${String(normalized % 60).padStart(2, "0")}:00`;
};
const businessMinute = (time: string, openMinute: number) => {
  const minute = timeMinutes(time);
  return minute < openMinute ? minute + 1440 : minute;
};

export function seasonalTransitionWeight(iso: string) {
  const daylight = isCentralDaylight(iso);
  for (let daysBack = 1; daysBack <= 35; daysBack += 1) {
    if (isCentralDaylight(addDays(iso, -daysBack)) !== daylight) {
      const weekAfterChange = Math.floor((daysBack - 1) / 7);
      return weekAfterChange < 4 ? [4, 3.25, 2.5, 1.75][weekAfterChange] : 1;
    }
  }
  return 1;
}

export function shiftedSeasonalInterval(interval: string, targetSeason: "daylight" | "non_daylight") {
  const shiftMinutes = targetSeason === "non_daylight" ? -45 : 45;
  return clockTime(timeMinutes(interval) + shiftMinutes).slice(0, 5);
}

function applySeasonalClockShift(baseline: Map<string, { sales: number; oven: number; deliveries: number; weight: number }>, targetSeason: "daylight" | "non_daylight") {
  for (let day = 0; day < 7; day += 1) {
    const entries = Array.from(baseline.entries()).filter(([key]) => key.startsWith(`${day}|`)).sort(([left], [right]) => left.localeCompare(right));
    if (!entries.length) continue;
    const intervalOffset = targetSeason === "non_daylight" ? -3 : 3;
    for (const metric of ["sales", "oven", "deliveries"] as MetricName[]) {
      const original = entries.map(([, value]) => value[metric]);
      const shifted = original.map((value, index) => {
        const sourceIndex = index - intervalOffset;
        return value * 0.25 + (sourceIndex >= 0 && sourceIndex < original.length ? original[sourceIndex] * 0.75 : 0);
      });
      const originalTotal = original.reduce((sum, value) => sum + value, 0);
      const shiftedTotal = shifted.reduce((sum, value) => sum + value, 0);
      const scale = shiftedTotal > 0 ? originalTotal / shiftedTotal : 1;
      entries.forEach(([, value], index) => { value[metric] = shifted[index] * scale; });
    }
  }
}

export function resolveOvenOutlierDecision(
  handling: IntervalAdjustment["handling"],
  scope: IntervalAdjustment["scope"],
  original: number,
  localBaseline: number,
  recipientCount: number,
) {
  if (handling === "keep_full") return { status: "keep_full" as const, adjustedOven: original, distributedPerRecipient: 0 };
  if (handling === "ignore_staffing") {
    return {
      status: scope === "week" ? "ignored_week" as const : "ignored_recurring" as const,
      adjustedOven: localBaseline,
      distributedPerRecipient: 0,
    };
  }
  if (recipientCount < 1) return { status: "unreviewed" as const, adjustedOven: original, distributedPerRecipient: 0 };
  return {
    status: scope === "week" ? "timed_order_week" as const : "timed_order_recurring" as const,
    adjustedOven: localBaseline,
    distributedPerRecipient: Math.max(0, original - localBaseline) / recipientCount,
  };
}

export function requiredInsidersForOvenDemand(
  projectedOvenItems: number,
  managerCapacity: number,
  insiderCapacity: number,
  useMorningNearThreshold = false,
) {
  const excessItems = Math.max(0, Number(projectedOvenItems) - Math.max(0, Number(managerCapacity) || 0));
  if (excessItems <= Number.EPSILON) return 0;

  const safeInsiderCapacity = Math.max(Number.EPSILON, Number(insiderCapacity) || 1);
  const rawInsiders = excessItems / safeInsiderCapacity;
  const wholeInsiders = Math.floor(rawInsiders);

  // Once oven demand exceeds the manager's configured capacity, an insider is
  // required even when the remaining work is less than one full capacity block.
  // Additional insiders still round down to protect labor, with the existing
  // morning near-threshold rule retained for the next whole person.
  let required = Math.max(1, wholeInsiders);
  if (useMorningNearThreshold && rawInsiders - wholeInsiders >= 0.75) {
    required = Math.max(required, wholeInsiders + 1);
  }
  return required;
}

function applyDriverRunTimeCoverage(
  rows: IntervalProjection[],
  hours: Map<number, { open: string; close: string }>,
  runTimeMinutes: number,
) {
  const intervalMinutes = 15;
  for (let day = 0; day < 7; day += 1) {
    const storeHours = hours.get(day);
    if (!storeHours) continue;
    const openMinute = timeMinutes(storeHours.open);
    const dayRows = rows
      .filter((row) => row.day_of_week === day && isWithinBusinessHours(row.interval_start, storeHours.open, storeHours.close))
      .sort((left, right) => businessMinute(left.interval_start, openMinute) - businessMinute(right.interval_start, openMinute));

    for (const row of dayRows) {
      const currentMinute = businessMinute(row.interval_start, openMinute);
      const activeDriverLoad = dayRows.reduce((sum, dispatchRow) => {
        const dispatchMinute = businessMinute(dispatchRow.interval_start, openMinute);
        const elapsedMinutes = currentMinute - dispatchMinute;
        if (elapsedMinutes < 0 || elapsedMinutes >= runTimeMinutes) return sum;
        const intervalShareStillOut = clamp((runTimeMinutes - elapsedMinutes) / intervalMinutes, 0, 1);
        return sum + dispatchRow.projected_deliveries * intervalShareStillOut;
      }, 0);
      row.required_drivers = Math.max(1, Math.ceil(activeDriverLoad - Number.EPSILON));
    }
  }
}

function buildCoverageShifts(
  planId: string,
  day: number,
  role: "manager" | "insider" | "driver",
  points: Array<{ minute: number; need: number }>,
  windowStart: number,
  windowEnd: number,
  minimum: number,
  maximum: number,
  note: string,
): SuggestedShift[] {
  type Draft = { start: number; end?: number };
  const active: Draft[] = [];
  const finished: Draft[] = [];
  for (const point of points) {
    for (let index = active.length - 1; index >= 0; index -= 1) {
      if (point.minute - active[index].start >= maximum) finished.push({ ...active.splice(index, 1)[0], end: point.minute });
    }
    while (active.length > point.need) {
      const eligible = active
        .map((shift, index) => ({ shift, index }))
        .filter(({ shift }) => point.minute - shift.start >= minimum)
        .sort((left, right) => left.shift.start - right.shift.start)[0];
      if (!eligible) break;
      finished.push({ ...active.splice(eligible.index, 1)[0], end: point.minute });
    }
    while (active.length < point.need) {
      const latestStart = Math.max(windowStart, windowEnd - minimum);
      active.push({ start: Math.min(point.minute, latestStart) });
    }
  }
  for (const shift of active) finished.push({ ...shift, end: Math.min(windowEnd, shift.start + maximum) });
  return finished
    .map((shift) => ({ ...shift, end: Math.max(shift.end ?? windowEnd, shift.start + minimum) }))
    .filter((shift) => shift.end > shift.start)
    .sort((left, right) => left.start - right.start || left.end - right.end)
    .map((shift) => ({
      week_plan_id: planId,
      day_of_week: day,
      role,
      start_time: clockTime(shift.start),
      end_time: clockTime(shift.end),
      assigned_member_id: null,
      source: "suggested",
      notes: note,
    }));
}

function remainingCoverageNeed(
  points: Array<{ minute: number; need: number }>,
  fixedShifts: FixedShiftCoverage[],
  openMinute: number,
) {
  if (!fixedShifts.length) return points;
  const shiftMinute = (value: string) => {
    const raw = timeMinutes(value);
    // A time shortly before opening belongs to the same business day (manager
    // prep); a much earlier clock time is an after-midnight close.
    return raw < openMinute && openMinute - raw > 360 ? raw + 1440 : raw;
  };
  const fixedWindows = fixedShifts.map((shift) => {
    const start = shiftMinute(shift.start_time);
    let end = shiftMinute(shift.end_time);
    if (end <= start) end += 1440;
    return { start, end };
  });
  return points.map((point) => ({
    ...point,
    need: Math.max(0, point.need - fixedWindows.filter((shift) => point.minute >= shift.start && point.minute < shift.end).length),
  }));
}

// Each merge saves the overlap of two shifts. Accept it only when the
// remaining shifts still cover every required quarter-hour in that overlap.
export function consolidateShortShifts(
  shifts: SuggestedShift[],
  points: Array<{ minute: number; need: number }>,
  windowStart: number,
  windowEnd: number,
  minimum: number,
  maximum: number,
) {
  const drafts = shifts.map((shift) => {
    const start = businessMinute(shift.start_time, windowStart);
    const end = businessMinute(shift.end_time, windowStart);
    return { shift, start, end };
  });
  while (drafts.length > 1) {
    let best: { first: number; second: number; start: number; end: number; savings: number } | undefined;
    const coverage = points.map(({ minute, need }) => ({
      minute,
      spare: drafts.filter((shift) => shift.start <= minute && minute < shift.end).length - need,
    }));
    for (let first = 0; first < drafts.length - 1; first += 1) {
      const left = drafts[first];
      for (let second = first + 1; second < drafts.length; second += 1) {
        const right = drafts[second];
        if (Math.min(left.end - left.start, right.end - right.start) > minimum) continue;
        const start = Math.min(left.start, right.start);
        const end = Math.max(left.end, right.end);
        if (end - start > maximum || start < windowStart || end > windowEnd) continue;
        // Keep the driver openers and closers selected by the existing rules.
        if (left.shift.role === "driver" && (start === windowStart || end === windowEnd)) continue;
        const overlapStart = Math.max(left.start, right.start);
        const overlapEnd = Math.min(left.end, right.end);
        const savings = overlapEnd - overlapStart;
        if (savings <= (best?.savings ?? 0)) continue;
        if (coverage.some(({ minute, spare }) => minute >= overlapStart && minute < overlapEnd && spare < 1)) continue;
        best = { first, second, start, end, savings };
      }
    }
    if (!best) break;
    const { first, second, start, end } = best;
    drafts[first] = {
      start,
      end,
      shift: {
        ...drafts[first].shift,
        start_time: clockTime(start),
        end_time: clockTime(end),
        notes: "Short shifts consolidated · required coverage preserved",
      },
    };
    drafts.splice(second, 1);
  }
  return drafts.sort((left, right) => left.start - right.start || left.end - right.end).map(({ shift }) => shift);
}

function optimizeDriverShifts(
  shifts: SuggestedShift[],
  points: Array<{ minute: number; need: number }>,
  openMinute: number,
  windowStart: number,
  windowEnd: number,
  maximum: number,
  allowOpeningThroughRush: boolean,
) {
  type DriverDraft = { start: number; end: number; note: string };
  const toBusinessMinute = (time: string) => {
    const minute = timeMinutes(time);
    return minute < windowStart ? minute + 1440 : minute;
  };
  let drafts: DriverDraft[] = shifts.map((shift) => {
    const start = toBusinessMinute(shift.start_time);
    let end = toBusinessMinute(shift.end_time);
    if (end <= start) end += 1440;
    return { start, end, note: shift.notes };
  });
  const preferredLatestStart = 18 * 60 + 30;
  const preferredMinimumClosingLength = Math.min(360, maximum);
  const preferredMaximumClosingLength = Math.min(480, maximum);
  const preferredMinimumDayLength = Math.min(360, maximum);
  const rushStart = businessMinute("16:00", openMinute);
  const rushEnd = businessMinute("20:00", openMinute);

  const safelyCoversDemand = (remove: number[], start: number, end: number) => points.every((point) => {
    const existing = drafts.reduce((count, shift) => count + (point.minute >= shift.start && point.minute < shift.end ? 1 : 0), 0);
    const removed = remove.reduce((count, index) => count + (point.minute >= drafts[index].start && point.minute < drafts[index].end ? 1 : 0), 0);
    const replacement = point.minute >= start && point.minute < end ? 1 : 0;
    return existing - removed + replacement >= point.need;
  });

  const combineClosingCoverage = () => {
    while (true) {
      const candidates: Array<{ left: number; right: number; start: number; end: number; added: number }> = [];
      for (let left = 0; left < drafts.length; left += 1) {
        for (let right = left + 1; right < drafts.length; right += 1) {
          const start = Math.min(drafts[left].start, drafts[right].start);
          const end = Math.max(drafts[left].end, drafts[right].end);
          const length = end - start;
          if (end < windowEnd - 15 || length < preferredMinimumClosingLength || length > preferredMaximumClosingLength || start > preferredLatestStart) continue;
          if (!safelyCoversDemand([left, right], start, end)) continue;
          const previous = drafts[left].end - drafts[left].start + drafts[right].end - drafts[right].start;
          candidates.push({ left, right, start, end, added: length - previous });
        }
      }
      const best = candidates.sort((a, b) => a.added - b.added || a.start - b.start)[0];
      if (!best) break;
      drafts = drafts.filter((_, index) => index !== best.left && index !== best.right);
      drafts.push({ start: best.start, end: best.end, note: "Closing driver coverage · two shifts consolidated" });
    }
  };

  const combineOpeningCoverage = () => {
    if (!allowOpeningThroughRush) return;
    while (true) {
      const earlyOrder = [...drafts.keys()]
        .filter((index) => drafts[index].start <= openMinute + 240)
        .sort((left, right) => drafts[left].start - drafts[right].start || left - right);
      const candidates: Array<{ early: number; later: number; start: number; end: number; savings: number; preference: number }> = [];
      for (const early of earlyOrder) {
        for (let later = 0; later < drafts.length; later += 1) {
          if (early === later || drafts[later].start < drafts[early].start || drafts[later].start > preferredLatestStart) continue;
          const start = drafts[early].start;
          const end = Math.max(drafts[early].end, drafts[later].end);
          const length = end - start;
          if (length < preferredMinimumDayLength || length > maximum || end <= rushStart || start >= rushEnd) continue;
          const previous = drafts[early].end - drafts[early].start + drafts[later].end - drafts[later].start;
          const savings = previous - length;
          if (savings < 15 || !safelyCoversDemand([early, later], start, end)) continue;
          const earlyPosition = earlyOrder.indexOf(early);
          // When coverage permits, the second daytime driver is the preferred
          // through-rush shift; FIFO lets the first driver leave first.
          const preference = earlyPosition === 1 ? 0 : earlyPosition === 0 ? 1 : earlyPosition + 1;
          candidates.push({ early, later, start, end, savings, preference });
        }
      }
      const best = candidates.sort((left, right) => right.savings - left.savings || left.preference - right.preference || left.start - right.start)[0];
      if (!best) break;
      drafts = drafts.filter((_, index) => index !== best.early && index !== best.later);
      drafts.push({ start: best.start, end: best.end, note: "Day driver through rush · later short shift consolidated" });
    }
  };

  combineOpeningCoverage();
  combineClosingCoverage();
  drafts = drafts.map((shift) => {
    const isClosing = shift.end >= windowEnd - 15;
    let start = shift.start;
    if (isClosing && (shift.end - start < preferredMinimumClosingLength || start > preferredLatestStart)) {
      const sixHourStart = shift.end - preferredMinimumClosingLength;
      start = Math.min(start, preferredLatestStart, sixHourStart);
    } else if (start > preferredLatestStart) {
      start = preferredLatestStart;
    }
    start = Math.max(windowStart, shift.end - maximum, start);
    return start === shift.start ? shift : { ...shift, start, note: isClosing ? "Closing driver coverage · extended to avoid a late start" : "Driver coverage · start moved before 6:30 PM" };
  });
  combineClosingCoverage();

  return drafts
    .sort((left, right) => left.start - right.start || left.end - right.end)
    .map((shift) => ({
      week_plan_id: shifts[0]?.week_plan_id ?? "",
      day_of_week: shifts[0]?.day_of_week ?? 0,
      role: "driver" as const,
      start_time: clockTime(shift.start),
      end_time: clockTime(shift.end),
      assigned_member_id: null,
      source: "suggested" as const,
      notes: shift.note,
    }));
}

function optimizeInsiderClosingShifts(
  shifts: SuggestedShift[],
  points: Array<{ minute: number; need: number }>,
  openMinute: number,
  windowStart: number,
  minimum: number,
  maximum: number,
) {
  type InsiderDraft = { start: number; end: number; note: string };
  const toBusinessMinute = (time: string) => {
    const minute = timeMinutes(time);
    return minute < openMinute ? minute + 1440 : minute;
  };
  let drafts: InsiderDraft[] = shifts.map((shift) => {
    const start = toBusinessMinute(shift.start_time);
    let end = toBusinessMinute(shift.end_time);
    if (end <= start) end += 1440;
    return { start, end, note: shift.notes };
  });
  const preferredLatestStart = businessMinute("18:00", openMinute);

  const safelyCoversDemand = (remove: number[], start: number, end: number) => points.every((point) => {
    const existing = drafts.reduce((count, shift) => count + (point.minute >= shift.start && point.minute < shift.end ? 1 : 0), 0);
    const removed = remove.reduce((count, index) => count + (point.minute >= drafts[index].start && point.minute < drafts[index].end ? 1 : 0), 0);
    const replacement = point.minute >= start && point.minute < end ? 1 : 0;
    return existing - removed + replacement >= point.need;
  });

  while (true) {
    const lateCloserIndexes = [...drafts.keys()].filter((index) => drafts[index].start > preferredLatestStart);
    const candidates: Array<{ earlier: number; closer: number; start: number; end: number; added: number }> = [];
    for (const closer of lateCloserIndexes) {
      for (let earlier = 0; earlier < drafts.length; earlier += 1) {
        if (earlier === closer || drafts[earlier].start > preferredLatestStart || drafts[earlier].start >= drafts[closer].start) continue;
        const start = drafts[earlier].start;
        const end = Math.max(drafts[earlier].end, drafts[closer].end);
        if (end - start > maximum || !safelyCoversDemand([earlier, closer], start, end)) continue;
        const previous = drafts[earlier].end - drafts[earlier].start + drafts[closer].end - drafts[closer].start;
        candidates.push({ earlier, closer, start, end, added: end - start - previous });
      }
    }
    const best = candidates.sort((left, right) => left.added - right.added || right.start - left.start)[0];
    if (!best) break;
    drafts = drafts.filter((_, index) => index !== best.earlier && index !== best.closer);
    drafts.push({ start: best.start, end: best.end, note: "Closing insider coverage · existing shift extended" });
  }

  drafts = drafts.map((shift) => {
    if (shift.start <= preferredLatestStart) return shift;
    const start = Math.max(windowStart, preferredLatestStart);
    return { ...shift, start, note: shift.end - start <= maximum ? "Closing insider coverage · start moved to 6:00 PM" : "Closing insider coverage · extended from the latest standard start" };
  });

  // A short late demand increase can create a new minimum-length shift. When that
  // shift is merged into an earlier rush shift, retaining its original ending
  // leaves hours of coverage after the final interval that actually needs it.
  // Trim FIFO (earliest start first) while preserving every required interval and
  // the store's minimum shift length.
  const trimOrder = [...drafts.keys()].sort((left, right) => drafts[left].start - drafts[right].start || drafts[left].end - drafts[right].end);
  for (const index of trimOrder) {
    const originalEnd = drafts[index].end;
    const minimumEnd = drafts[index].start + minimum;
    for (let candidateEnd = minimumEnd; candidateEnd <= originalEnd; candidateEnd += 15) {
      const coversDemand = points.every((point) => {
        const coverage = drafts.reduce((count, shift, shiftIndex) => {
          const end = shiftIndex === index ? candidateEnd : shift.end;
          return count + (point.minute >= shift.start && point.minute < end ? 1 : 0);
        }, 0);
        return coverage >= point.need;
      });
      if (!coversDemand) continue;
      drafts[index].end = candidateEnd;
      if (candidateEnd < originalEnd) drafts[index].note = `${drafts[index].note} · trimmed after final required interval`;
      break;
    }
  }

  // If the final increase only needs a minimum-length shift, trimming cannot
  // shorten it. Slide those same paid hours earlier so the shift ends with the
  // final required interval instead of leaving an idle tail late at night.
  const finalRequiredEnd = points.reduce((latest, point) => point.need > 0 ? Math.max(latest, point.minute + 15) : latest, windowStart);
  for (const index of trimOrder) {
    const shift = drafts[index];
    if (shift.end <= finalRequiredEnd) continue;
    const duration = shift.end - shift.start;
    const candidateEnd = finalRequiredEnd;
    const candidateStart = Math.max(windowStart, candidateEnd - duration);
    if (candidateEnd - candidateStart < minimum) continue;
    const coversDemand = points.every((point) => {
      const coverage = drafts.reduce((count, current, shiftIndex) => {
        const start = shiftIndex === index ? candidateStart : current.start;
        const end = shiftIndex === index ? candidateEnd : current.end;
        return count + (point.minute >= start && point.minute < end ? 1 : 0);
      }, 0);
      return coverage >= point.need;
    });
    if (!coversDemand) continue;
    shift.start = candidateStart;
    shift.end = candidateEnd;
    shift.note = `${shift.note} · repositioned to end with final required interval`;
  }

  return drafts
    .sort((left, right) => left.start - right.start || left.end - right.end)
    .map((shift) => ({
      week_plan_id: shifts[0]?.week_plan_id ?? "",
      day_of_week: shifts[0]?.day_of_week ?? 0,
      role: "insider" as const,
      start_time: clockTime(shift.start),
      end_time: clockTime(shift.end),
      assigned_member_id: null,
      source: "suggested" as const,
      notes: shift.note,
    }));
}

function buildManagerShifts(planId: string, day: number, openMinute: number, closeMinute: number, settings: ForecastSettings): SuggestedShift[] {
  const start = openMinute - (Number(settings.manager_preopen_minutes) || 60);
  const end = closeMinute + (Number(settings.manager_postclose_minutes) || 60);
  const crossover = clamp(Number(settings.manager_crossover_minutes) || 60, 15, 120);
  const minimum = Math.max(180, (Number(settings.minimum_shift_hours) || 3) * 60);
  const maximum = Math.max(minimum, (Number(settings.max_shift_hours) || 9) * 60);
  const combinedMinutes = end - start + crossover;
  let openingLength = clamp(Math.ceil(combinedMinutes / 30) * 15, minimum, maximum);
  let closingLength = combinedMinutes - openingLength;
  if (closingLength > maximum) { closingLength = maximum; openingLength = combinedMinutes - closingLength; }
  if (closingLength < minimum) { closingLength = minimum; openingLength = combinedMinutes - closingLength; }

  if (openingLength <= maximum && closingLength <= maximum) {
    const openingEnd = start + openingLength;
    return [
      { week_plan_id: planId, day_of_week: day, role: "manager", start_time: clockTime(start), end_time: clockTime(openingEnd), assigned_member_id: null, source: "suggested", notes: "Opening manager" },
      { week_plan_id: planId, day_of_week: day, role: "manager", start_time: clockTime(openingEnd - crossover), end_time: clockTime(end), assigned_member_id: null, source: "suggested", notes: `${crossover}-minute manager crossover` },
    ];
  }

  const points = Array.from({ length: Math.ceil((end - start) / 15) }, (_, index) => ({ minute: start + index * 15, need: 1 }));
  return buildCoverageShifts(planId, day, "manager", points, start, end, minimum, maximum, "Required management coverage");
}

export function buildSuggestedShifts(
  planId: string,
  intervals: IntervalProjection[],
  hours: Map<number, { open: string; close: string }>,
  settings: ForecastSettings,
  fixedShifts: FixedShiftCoverage[] = [],
  consolidate = false,
) {
  const minimum = Math.max(180, (Number(settings.minimum_shift_hours) || 3) * 60);
  const maximum = Math.max(minimum, (Number(settings.max_shift_hours) || 9) * 60);
  const shifts: SuggestedShift[] = [];
  for (let day = 0; day < 7; day += 1) {
    const storeHours = hours.get(day);
    if (!storeHours) continue;
    const openMinute = timeMinutes(storeHours.open);
    let closeMinute = businessMinute(storeHours.close, openMinute);
    if (closeMinute === openMinute) closeMinute += 1440;
    const fixedManagers = fixedShifts.filter((shift) => shift.day_of_week === day && shift.role === "manager");
    if (!fixedManagers.length) {
      shifts.push(...buildManagerShifts(planId, day, openMinute, closeMinute, settings));
    } else {
      const managerStart = openMinute - (Number(settings.manager_preopen_minutes) || 60);
      const managerEnd = closeMinute + (Number(settings.manager_postclose_minutes) || 60);
      const managerPoints = Array.from({ length: Math.ceil((managerEnd - managerStart) / 15) }, (_, index) => ({ minute: managerStart + index * 15, need: 1 }));
      const residualManagers = remainingCoverageNeed(managerPoints, fixedManagers, openMinute);
      shifts.push(...buildCoverageShifts(planId, day, "manager", residualManagers, managerStart, managerEnd, minimum, maximum, "Management coverage around preserved shifts"));
    }

    const rows = intervals.filter((row) => row.day_of_week === day && isWithinBusinessHours(row.interval_start, storeHours.open, storeHours.close));
    for (const role of ["insider", "driver"] as const) {
      let points = rows.map((row) => ({ minute: businessMinute(row.interval_start, openMinute), need: role === "insider" ? row.required_insiders : row.required_drivers }));
      const windowStart = role === "driver" ? openMinute - (Number(settings.driver_preopen_minutes) || 0) : openMinute;
      let windowEnd = closeMinute;
      if (role === "driver") {
        // The final driver always covers cleanup. The late-driver rule applies
        // only to the second-to-last driver, never to the whole driver window.
        windowEnd = closeMinute + Math.max(0, Number(settings.driver_postclose_minutes) || 0);
        const lateDriverEnd = settings.late_driver_rule === "hour_before_close" ? closeMinute - 60
          : settings.late_driver_rule === "second_closer" ? windowEnd : closeMinute;
        const lateDriverStart = settings.late_driver_rule === "none" ? lateDriverEnd : Math.max(openMinute, lateDriverEnd - minimum);
        for (let minute = windowStart; minute < windowEnd; minute += 15) {
          const minimumDrivers = minute >= lateDriverStart && minute < lateDriverEnd ? 2 : 1;
          const existing = points.find((point) => point.minute === minute);
          if (existing) existing.need = Math.max(existing.need, minimumDrivers);
          else points.push({ minute, need: minimumDrivers });
        }
        points.sort((left, right) => left.minute - right.minute);
      }
      const fixedRoleShifts = fixedShifts.filter((shift) => shift.day_of_week === day && shift.role === role);
      points = remainingCoverageNeed(points, fixedRoleShifts, openMinute);
      const roleMaximum = role === "driver" && !settings.opening_driver_through_rush ? Math.min(maximum, 360) : maximum;
      let roleShifts = buildCoverageShifts(planId, day, role, points, windowStart, windowEnd, minimum, roleMaximum, role === "insider" ? "Oven demand coverage · rounded down except near-threshold mornings" : "Delivery demand coverage");
      if (role === "insider" && roleShifts.length) roleShifts = optimizeInsiderClosingShifts(roleShifts, points, openMinute, windowStart, minimum, maximum);
      if (role === "driver" && roleShifts.length) roleShifts = optimizeDriverShifts(roleShifts, points, openMinute, windowStart, windowEnd, maximum, Boolean(settings.opening_driver_through_rush));
      if (consolidate) {
        roleShifts = consolidateShortShifts(roleShifts, points, windowStart, windowEnd, minimum, Math.max(minimum, roleMaximum));
      }
      if (role === "driver" && settings.late_driver_rule === "second_closer") roleShifts.forEach((shift) => { if (shift.end_time === clockTime(windowEnd)) shift.notes = "Second closing driver coverage"; });
      shifts.push(...roleShifts);
    }
  }
  return shifts;
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  const headers = { ...corsHeaders, "Content-Type": "application/json" };
  if (request.method !== "POST") return new Response(JSON.stringify({ error: "Method not allowed." }), { status: 405, headers });

  try {
    const authHeader = request.headers.get("Authorization") ?? "";
    if (!authHeader) throw new HttpError(401, "Sign in is required.");
    const url = Deno.env.get("SUPABASE_URL")!;
    const anon = Deno.env.get("SUPABASE_ANON_KEY")!;
    const service = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const userClient = createClient(url, anon, { global: { headers: { Authorization: authHeader } } });
    const { data: { user } } = await userClient.auth.getUser();
    if (!user) throw new HttpError(401, "Your sign-in session is no longer valid.");
    const admin = createClient(url, service, { auth: { persistSession: false, autoRefreshToken: false } });
    const { data: profile, error: profileError } = await admin.from("profiles").select("id,role,active,store_id").eq("id", user.id).maybeSingle();
    if (profileError || !profile?.active) throw new HttpError(403, "Forecast access is not active for this account.");
    if (!["manager", "supervisor", "admin"].includes(profile.role)) throw new HttpError(403, "Forecasts require manager, District Manager, or administrator access.");

    const body = await request.json() as ForecastRequest;
    const action = body.action ?? "generate";
    if (!body.store_id) throw new HttpError(400, "A store is required.");
    if (!body.week_start || !/^\d{4}-\d{2}-\d{2}$/.test(body.week_start)) throw new HttpError(400, "A valid Monday week_start is required.");
    if (mondayIndex(body.week_start) !== 0) throw new HttpError(400, "Forecast weeks must begin on Monday.");
    await requireStoreAccess(admin, user.id, profile, body.store_id);

    if (action === "get") {
      const result = await loadForecast(admin, body.store_id, body.week_start);
      return new Response(JSON.stringify({ ok: true, result }), { headers });
    }
    if (action !== "generate") throw new HttpError(400, "A valid forecast action is required.");
    const result = await generateForecast(admin, user.id, body.store_id, body.week_start, body.weekly_sales_target ?? null, body.reset_to_default === true);
    return new Response(JSON.stringify({ ok: true, result }), { headers });
  } catch (error) {
    console.error(error);
    const status = error instanceof HttpError ? error.status : 400;
    const message = error instanceof Error ? error.message : String(error);
    return new Response(JSON.stringify({ error: message }), { status, headers });
  }
});

async function requireStoreAccess(admin: ReturnType<typeof createClient>, userId: string, profile: { role: string; store_id: string | null }, storeId: string) {
  if (profile.role === "admin") return;
  if (profile.store_id === storeId) return;
  const { data, error } = await admin.from("profile_store_assignments").select("store_id").eq("profile_id", userId).eq("store_id", storeId).maybeSingle();
  if (error || !data) throw new HttpError(403, "This store is not assigned to your account.");
}

async function loadForecast(admin: ReturnType<typeof createClient>, storeId: string, weekStart: string) {
  const { data: run, error } = await admin.from("demand_forecast_runs").select("*").eq("store_id", storeId).eq("week_start", weekStart).eq("is_current", true).maybeSingle();
  if (error) throw error;
  if (!run) return null;
  const [{ data: daily, error: dailyError }, { data: intervals, error: intervalError }] = await Promise.all([
    admin.from("demand_forecast_daily").select("*").eq("forecast_run_id", run.id).order("day_of_week"),
    admin.from("demand_forecast_intervals").select("*").eq("forecast_run_id", run.id).order("day_of_week").order("interval_start"),
  ]);
  if (dailyError || intervalError) throw dailyError ?? intervalError;
  return { run, daily: daily ?? [], intervals: intervals ?? [] };
}

async function generateForecast(admin: ReturnType<typeof createClient>, userId: string, storeId: string, weekStart: string, manualWeeklySales: number | null, resetToDefault = false) {
  const weekEnd = addDays(weekStart, 6);
  const season = isCentralDaylight(addDays(weekStart, 3)) ? "daylight" : "non_daylight";
  const historyStart = addDays(weekStart, -84);
  const historyWeeks = Array.from({ length: 12 }, (_, index) => addDays(historyStart, index * 7));
  const kpiHistoryStart = addDays(weekStart, -420);

  const [setsResult, recentResults, kpiResult, eventsResult, historicalEventsResult, settingsResult, hoursResult, storeResult, adjustmentsResult, targetsResult] = await Promise.all([
    admin.from("labor_baseline_sets").select("id,weeks_count,period_end,season").eq("store_id", storeId).eq("active", true).order("period_end", { ascending: false }),
    // Each week has at most 672 quarter-hours, below the API's row limit.
    Promise.all(historyWeeks.map((week) => admin.from("labor_metric_intervals")
      .select("business_date,interval_start,royalty_sales,oven_items,delivery_orders,sales_source_batch_id,oven_source_batch_id,delivery_source_batch_id")
      .eq("store_id", storeId).gte("business_date", week).lt("business_date", addDays(week, 7)))),
    admin.from("kpi_weekly_results").select("week_end,metrics").eq("store_id", storeId).gte("week_end", kpiHistoryStart).lt("week_end", weekStart).order("week_end", { ascending: false }),
    admin.from("labor_scheduling_events").select("id,name,category,start_date,end_date,all_day,start_time,end_time,impact_mode,sales_lift_percent,order_count_lift_percent,oven_items_lift_percent,delivery_lift_percent").eq("status", "active").lte("start_date", weekEnd).gte("end_date", weekStart).or(`scope.eq.company,store_id.eq.${storeId}`),
    admin.from("labor_scheduling_events").select("id,name,category,start_date,end_date,all_day,start_time,end_time,impact_mode,sales_lift_percent,order_count_lift_percent,oven_items_lift_percent,delivery_lift_percent,historical_demand_weight").eq("status", "active").lt("start_date", weekStart).gte("end_date", historyStart).or(`scope.eq.company,store_id.eq.${storeId}`),
    admin.from("labor_store_settings").select("*").eq("store_id", storeId).maybeSingle(),
    admin.from("labor_store_hours").select("day_of_week,open_time,close_time").eq("store_id", storeId),
    admin.from("stores").select("id,name,store_number").eq("id", storeId).single(),
    admin.from("labor_interval_adjustments").select("scope,week_start,day_of_week,interval_start,handling,prep_minutes").eq("store_id", storeId).or(`scope.eq.recurring,and(scope.eq.week,week_start.eq.${weekStart})`),
    admin.from("labor_hourly_sales_targets").select("business_date,hour_start,target_sales").eq("store_id", storeId).gte("business_date", weekStart).lte("business_date", weekEnd),
  ]);
  const firstError = setsResult.error || recentResults.find((result) => result.error)?.error || kpiResult.error || eventsResult.error || historicalEventsResult.error || settingsResult.error || hoursResult.error || storeResult.error || adjustmentsResult.error || targetsResult.error;
  if (firstError) throw firstError;
  const targets = (targetsResult.data ?? []) as HourlySalesTarget[];
  const targetsByDate = new Map<string, Map<number, number>>();
  for (const target of targets) {
    const dateTargets = targetsByDate.get(target.business_date) ?? new Map<number, number>();
    dateTargets.set(timeMinutes(target.hour_start), Number(target.target_sales));
    targetsByDate.set(target.business_date, dateTargets);
  }

  const allBaselineSets = (setsResult.data ?? []) as BaselineSet[];
  const seasonalBaselineSets = allBaselineSets.filter((set) => set.season === season);
  const baselineFallbackUsed = seasonalBaselineSets.length === 0;
  const baselineSets = baselineFallbackUsed ? allBaselineSets.filter((set) => set.season !== season) : seasonalBaselineSets;
  if (!baselineSets.length) throw new HttpError(422, "No active labor baseline is available for this store.");
  const setIds = baselineSets.map((set) => set.id);
  const { data: baselineData, error: baselineError } = await admin.from("labor_baseline_intervals").select("baseline_set_id,day_of_week,interval_start,avg_sales,avg_oven_items,avg_deliveries").in("baseline_set_id", setIds);
  if (baselineError) throw baselineError;
  const baselineRows = (baselineData ?? []) as BaselineInterval[];
  if (!baselineRows.length) throw new HttpError(422, "The active seasonal baseline does not contain interval data.");

  const setWeeks = new Map(baselineSets.map((set) => [set.id, Number(set.weeks_count) || 1]));
  const baseline = new Map<string, { sales: number; oven: number; deliveries: number; weight: number }>();
  for (const row of baselineRows) {
    const key = keyFor(Number(row.day_of_week), row.interval_start);
    const current = baseline.get(key) ?? { sales: 0, oven: 0, deliveries: 0, weight: 0 };
    const weight = setWeeks.get(row.baseline_set_id) ?? 1;
    current.sales += Number(row.avg_sales || 0) * weight;
    current.oven += Number(row.avg_oven_items || 0) * weight;
    current.deliveries += Number(row.avg_deliveries || 0) * weight;
    current.weight += weight;
    baseline.set(key, current);
  }
  for (const value of baseline.values()) {
    value.sales /= value.weight || 1;
    value.oven /= value.weight || 1;
    value.deliveries /= value.weight || 1;
  }
  if (baselineFallbackUsed) applySeasonalClockShift(baseline, season);

  const historicalEvents = (historicalEventsResult.data ?? []) as SchedulingEvent[];
  const reducedHistoryEvents = historicalEvents.filter((event) => Number(event.historical_demand_weight) < 1);
  const historyWeightByDate = new Map(historyWeeks.flatMap((week) => Array.from({ length: 7 }, (_, day) => {
    const date = addDays(week, day);
    return [date, historicalDemandWeight(date, reducedHistoryEvents)] as const;
  })));
  const expectedSalesDays = new Set(baselineRows.filter((row) => metricValue(row, "sales") > 0).map((row) => Number(row.day_of_week)));
  const historyRows = recentResults.flatMap((result) => result.data ?? []) as RecentInterval[];
  const { excludedDates, excludedWeekEnds } = unusableDemandDates(historyRows, historyWeeks, expectedSalesDays, historicalEvents);
  const recentRows = historyRows.filter((row) => !excludedDates.has(row.business_date));
  const recent = new Map<string, { sales: number; salesWeight: number; oven: number; ovenWeight: number; deliveries: number; deliveryWeight: number }>();
  const recentWeekKeys = new Set<string>();
  const seasonalWeights = new Map<string, { matches: boolean; weight: number }>();
  let transitionRowsUsed = 0;
  for (const row of recentRows) {
    const ageWeeks = Math.max(0, daysBetween(row.business_date, weekStart) / 7);
    if (ageWeeks > 4.5) continue;
    let seasonal = seasonalWeights.get(row.business_date);
    if (!seasonal) {
      const matches = isCentralDaylight(row.business_date) === (season === "daylight");
      seasonal = { matches, weight: matches ? seasonalTransitionWeight(row.business_date) : 1 };
      seasonalWeights.set(row.business_date, seasonal);
    }
    if (!seasonal.matches && !baselineFallbackUsed) continue;
    const weight = seasonal.weight * (historyWeightByDate.get(row.business_date) ?? 1);
    if (!weight) continue;
    if (weight > 1) transitionRowsUsed += 1;
    const interval = seasonal.matches ? row.interval_start : shiftedSeasonalInterval(row.interval_start, season);
    const key = keyFor(mondayIndex(row.business_date), interval);
    if (!baseline.has(key)) continue;
    const current = recent.get(key) ?? { sales: 0, salesWeight: 0, oven: 0, ovenWeight: 0, deliveries: 0, deliveryWeight: 0 };
    if (row.sales_source_batch_id) { current.sales += Number(row.royalty_sales || 0) * weight; current.salesWeight += weight; }
    if (row.oven_source_batch_id) { current.oven += Number(row.oven_items || 0) * weight; current.ovenWeight += weight; }
    if (row.delivery_source_batch_id) { current.deliveries += Number(row.delivery_orders || 0) * weight; current.deliveryWeight += weight; }
    recent.set(key, current);
    recentWeekKeys.add(addDays(row.business_date, -mondayIndex(row.business_date)));
  }

  const kpiRows = (kpiResult.data ?? []).filter((row) => !excludedWeekEnds.has(String(row.week_end))).map((row) => ({
    week_end: String(row.week_end),
    sales: Number((row.metrics as Record<string, unknown>)?.royalty_sales) || 0,
    orders: Number((row.metrics as Record<string, unknown>)?.order_count) || 0,
    weight: average(Array.from({ length: 7 }, (_, offset) => historyWeightByDate.get(addDays(String(row.week_end), -offset)) ?? 1)),
  })).filter((row) => row.sales > 0 && row.weight > 0);
  const weightedKpi = (metric: "orders") => {
    let total = 0; let weightTotal = 0;
    for (const row of kpiRows) {
      const value = row[metric];
      if (!value) continue;
      const age = Math.max(0, daysBetween(row.week_end, weekEnd) / 7);
      const weight = 0.82 ** age * row.weight;
      total += value * weight; weightTotal += weight;
    }
    return weightTotal ? total / weightTotal : 0;
  };
  const averageSales = (rows: typeof kpiRows) => weightedAverage(rows.map((row) => ({ value: row.sales, weight: row.weight })));
  const recentFourSales = averageSales(kpiRows.slice(0, 4));
  const thirteenWeekSales = averageSales(kpiRows.slice(0, 13));
  const priorFourSales = averageSales(kpiRows.slice(4, 8));
  const lastYearTarget = addDays(weekEnd, -364);
  const lastYearMatch = kpiRows
    .map((row) => ({ ...row, distance: Math.abs(daysBetween(row.week_end, lastYearTarget)) }))
    .filter((row) => row.distance <= 10)
    .sort((left, right) => left.distance - right.distance)[0];
  const momentum = priorFourSales > 0 ? clamp(((recentFourSales / priorFourSales) - 1) * 0.25, -0.10, 0.10) : 0;

  const keys = new Set(baseline.keys());
  for (const [date, dateTargets] of targetsByDate) {
    for (const hour of dateTargets.keys()) {
      for (let offset = 0; offset < 60; offset += 15) {
        keys.add(keyFor(daysBetween(weekStart, date), clockTime(hour + offset)));
      }
    }
  }
  const intervalKeys = Array.from(keys).sort((left, right) => {
    const [leftDay, leftTime] = left.split("|"); const [rightDay, rightTime] = right.split("|");
    return Number(leftDay) - Number(rightDay) || leftTime.localeCompare(rightTime);
  });
  const events = (eventsResult.data ?? []) as SchedulingEvent[];
  const normalizeEventName = (value: string) => value.trim().toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const learnedEventLifts = new Map<string, { sales: number; orders: number; oven: number; deliveries: number; occurrences: number }>();
  for (const event of events.filter((item) => item.impact_mode === "learning")) {
    const matches = historicalEvents.filter((prior) => prior.end_date < weekStart && prior.category === event.category && normalizeEventName(prior.name) === normalizeEventName(event.name));
    if (!matches.length) continue;
    const totals = { salesActual: 0, salesBase: 0, ovenActual: 0, ovenBase: 0, deliveryActual: 0, deliveryBase: 0 };
    let occurrences = 0;
    for (const prior of matches) {
      let used = false;
      for (const row of recentRows) {
        if (!eventIncludesInterval(prior, row.business_date, row.interval_start)) continue;
        const expected = baseline.get(keyFor(mondayIndex(row.business_date), row.interval_start));
        if (!expected) continue;
        if (row.sales_source_batch_id && expected.sales > 0) { totals.salesActual += Number(row.royalty_sales || 0); totals.salesBase += expected.sales; used = true; }
        if (row.oven_source_batch_id && expected.oven > 0) { totals.ovenActual += Number(row.oven_items || 0); totals.ovenBase += expected.oven; used = true; }
        if (row.delivery_source_batch_id && expected.deliveries > 0) { totals.deliveryActual += Number(row.delivery_orders || 0); totals.deliveryBase += expected.deliveries; used = true; }
      }
      if (used) occurrences += 1;
    }
    if (!occurrences) continue;
    const lift = (actual: number, expected: number) => expected > 0 ? clamp((actual / expected) - 1, -0.9, 4) : 0;
    const sales = lift(totals.salesActual, totals.salesBase);
    const oven = lift(totals.ovenActual, totals.ovenBase);
    const deliveries = lift(totals.deliveryActual, totals.deliveryBase);
    learnedEventLifts.set(event.id, { sales, oven, deliveries, orders: totals.ovenBase > 0 ? oven : sales, occurrences });
  }
  const eventAdjustments = events.map((event) => ({
    id: event.id, name: event.name, category: event.category, mode: event.impact_mode,
    dates: `${event.start_date}:${event.end_date}`,
    sales_lift_percent: event.sales_lift_percent,
    order_count_lift_percent: event.order_count_lift_percent,
    oven_items_lift_percent: event.oven_items_lift_percent,
    delivery_lift_percent: event.delivery_lift_percent,
    learned_lift: learnedEventLifts.has(event.id) ? {
      sales_lift_percent: round((learnedEventLifts.get(event.id)?.sales ?? 0) * 100, 1),
      order_count_lift_percent: round((learnedEventLifts.get(event.id)?.orders ?? 0) * 100, 1),
      oven_items_lift_percent: round((learnedEventLifts.get(event.id)?.oven ?? 0) * 100, 1),
      delivery_lift_percent: round((learnedEventLifts.get(event.id)?.deliveries ?? 0) * 100, 1),
      prior_occurrences: learnedEventLifts.get(event.id)?.occurrences ?? 0,
    } : null,
  }));

  const rawIntervals: IntervalProjection[] = intervalKeys.map((key) => {
    const [dayText, interval] = key.split("|");
    const day = Number(dayText);
    const date = addDays(weekStart, day);
    const base = baseline.get(key);
    const fresh = recent.get(key);
    const blend = (metric: MetricName) => {
      const baselineValue = base?.[metric] ?? 0;
      if (!fresh) return baselineValue;
      const weight = metric === "sales" ? fresh.salesWeight : metric === "oven" ? fresh.ovenWeight : fresh.deliveryWeight;
      const total = metric === "sales" ? fresh.sales : metric === "oven" ? fresh.oven : fresh.deliveries;
      if (!weight) return baselineValue;
      const recentValue = total / weight;
      const recentShare = transitionRowsUsed > 0 ? 0.65 : 0.50;
      return base ? baselineValue * (1 - recentShare) + recentValue * recentShare : recentValue;
    };
    let sales = blend("sales");
    let oven = blend("oven");
    let deliveries = blend("deliveries");
    return {
      business_date: date, day_of_week: day, interval_start: `${interval}:00`,
      projected_sales: Math.max(0, sales), projected_orders: 0,
      projected_oven_items: Math.max(0, oven), projected_deliveries: Math.max(0, deliveries),
      required_managers: 0, required_insiders: 0, required_drivers: 0,
      oven_outlier_candidate: false, oven_outlier_status: "none",
      oven_outlier_original: null, oven_outlier_baseline: null, oven_prep_minutes: null,
    };
  });

  const modeledSales = rawIntervals.reduce((sum, row) => sum + row.projected_sales, 0);
  const componentSales = weightedAverage([
    { value: recentFourSales, weight: 0.50 },
    { value: thirteenWeekSales || modeledSales, weight: 0.25 },
    { value: lastYearMatch?.sales || 0, weight: 0.25 },
  ]);
  const recommendedSales = manualWeeklySales && manualWeeklySales > 0
    ? Number(manualWeeklySales)
    : componentSales > 0 ? componentSales * (1 + momentum) : modeledSales;
  const salesScale = modeledSales > 0 ? recommendedSales / modeledSales : 1;
  // A manager-entered sales target changes the demand workload, not revenue alone.
  // Keep oven production and delivery demand tied to the same scale unless an event
  // supplies a metric-specific lift.
  rawIntervals.forEach((row) => {
    row.projected_sales *= salesScale;
    row.projected_oven_items *= salesScale;
    row.projected_deliveries *= salesScale;
    // Day/time events are overlays on top of the approved weekly plan. Applying
    // them after weekly scaling means a two-hour event actually increases or
    // decreases those hours instead of being normalized out across the week.
    for (const event of events) {
      if (!eventIncludesInterval(event, row.business_date, row.interval_start)) continue;
      const learned = learnedEventLifts.get(event.id);
      if (event.impact_mode !== "manual" && !learned) continue;
      row.projected_sales *= 1 + (learned?.sales ?? Number(event.sales_lift_percent || 0) / 100);
      row.projected_oven_items *= 1 + (learned?.oven ?? Number(event.oven_items_lift_percent || 0) / 100);
      row.projected_deliveries *= 1 + (learned?.deliveries ?? Number(event.delivery_lift_percent || 0) / 100);
    }
  });

  const weeklyOrders = weightedKpi("orders");
  const orderBase = weeklyOrders > 0 ? weeklyOrders * salesScale : recommendedSales / 23;
  const salesTotal = rawIntervals.reduce((sum, row) => sum + row.projected_sales, 0) || 1;
  for (const row of rawIntervals) {
    row.projected_orders = orderBase * (row.projected_sales / salesTotal);
    for (const event of events) {
      if (!eventIncludesInterval(event, row.business_date, row.interval_start)) continue;
      const learned = learnedEventLifts.get(event.id);
      if (event.impact_mode === "manual") row.projected_orders *= 1 + Number(event.order_count_lift_percent || 0) / 100;
      else if (learned) row.projected_orders *= 1 + learned.orders;
    }
  }

  const settings = settingsResult.data ?? {};
  const averageRunTimeMinutes = Math.max(1, Number(settings.average_run_time_minutes) || 15);
  const hours = new Map<number, { open: string; close: string }>(
    (hoursResult.data ?? []).map((row) => [Number(row.day_of_week), { open: String(row.open_time), close: String(row.close_time) }]),
  );
  // A manual -100% window represents a known closure. When it covers the entire
  // day or reaches the normal close, also change the operating window so the
  // minimum manager/driver rules do not create coverage after the store closes.
  for (let day = 0; day < 7; day += 1) {
    const date = addDays(weekStart, day);
    const storeHours = hours.get(day);
    if (!storeHours) continue;
    const closures = events.filter((event) => event.impact_mode === "manual" && Number(event.sales_lift_percent) <= -100 && date >= event.start_date && date <= event.end_date);
    if (closures.some(isFullDayClosure)) { hours.delete(day); continue; }
    const openMinute = timeMinutes(storeHours.open);
    let closeMinute = businessMinute(storeHours.close, openMinute);
    if (closeMinute === openMinute) closeMinute += 1440;
    const earlyClose = closures
      .map((event) => ({ start: businessMinute(event.start_time!, openMinute), end: businessMinute(event.end_time!, openMinute) }))
      .filter((window) => window.end >= closeMinute - 15 && window.start > openMinute)
      .sort((left, right) => left.start - right.start)[0];
    if (earlyClose) hours.set(day, { ...storeHours, close: clockTime(earlyClose.start).slice(0, 5) });
  }

  if (targetsByDate.size) {
    const fallback = {
      orders: rawIntervals.reduce((sum, row) => sum + row.projected_orders, 0) / salesTotal,
      oven: rawIntervals.reduce((sum, row) => sum + row.projected_oven_items, 0) / salesTotal,
      deliveries: rawIntervals.reduce((sum, row) => sum + row.projected_deliveries, 0) / salesTotal,
    };
    for (const [date, dateTargets] of targetsByDate) {
      const window = hours.get(daysBetween(weekStart, date));
      const groups = new Map<number, IntervalProjection[]>();
      for (const row of rawIntervals.filter((item) => item.business_date === date)) {
        const hour = Math.floor(timeMinutes(row.interval_start) / 60) * 60;
        if (!window || !isWithinBusinessHours(row.interval_start, window.open, window.close) || !dateTargets.has(hour)) {
          row.projected_sales = row.projected_orders = row.projected_oven_items = row.projected_deliveries = 0;
          continue;
        }
        const group = groups.get(hour) ?? [];
        group.push(row);
        groups.set(hour, group);
      }
      for (const [hour, group] of groups) applyHourlySalesTarget(group, dateTargets.get(hour)!, fallback);
    }
  }

  // Detect isolated demand spikes before staffing is calculated. A confirmed timed order keeps
  // the week's total oven volume intact but moves the excess into an advance preparation window.
  const intervalAdjustments = (adjustmentsResult.data ?? []) as IntervalAdjustment[];
  const median = (values: number[]) => {
    const ordered = [...values].sort((left, right) => left - right);
    if (!ordered.length) return 0;
    const middle = Math.floor(ordered.length / 2);
    return ordered.length % 2 ? ordered[middle] : (ordered[middle - 1] + ordered[middle]) / 2;
  };
  let outlierCandidates = 0;
  let timedOrdersApplied = 0;
  let ignoredOutliersApplied = 0;
  for (let day = 0; day < 7; day += 1) {
    const dayOpenMinute = timeMinutes(hours.get(day)?.open ?? "10:00");
    const dayRows = rawIntervals.filter((row) => row.day_of_week === day).sort((left, right) => businessMinute(left.interval_start, dayOpenMinute) - businessMinute(right.interval_start, dayOpenMinute));
    const originalOven = dayRows.map((row) => row.projected_oven_items);
    const weekend = day === 4 || day === 5;
    const insiderCapacity = Number(weekend ? settings.weekend_insider_items_per_15 : settings.insider_items_per_15) || 1;
    dayRows.forEach((row, index) => {
      const neighborValues = [index - 2, index - 1, index + 1, index + 2]
        .filter((neighborIndex) => neighborIndex >= 0 && neighborIndex < dayRows.length)
        .map((neighborIndex) => originalOven[neighborIndex]);
      if (neighborValues.length < 2) return;
      const localBaseline = median(neighborValues);
      const original = originalOven[index];
      const candidate = original >= Math.max(1, localBaseline) * 2.5 && original - localBaseline >= insiderCapacity * 2;
      if (!candidate) return;
      outlierCandidates += 1;
      row.oven_outlier_candidate = true;
      row.oven_outlier_original = original;
      row.oven_outlier_baseline = localBaseline;
      const matching = intervalAdjustments
        .filter((adjustment) => adjustment.day_of_week === day && adjustment.interval_start.slice(0, 5) === row.interval_start.slice(0, 5))
        .sort((left, right) => (left.scope === "week" ? -1 : 1) - (right.scope === "week" ? -1 : 1))[0];
      if (!matching) { row.oven_outlier_status = "unreviewed"; return; }

      const prepMinutes = Math.max(15, Number(matching.prep_minutes) || 90);
      const prepIntervals = Math.max(1, Math.round(prepMinutes / 15));
      const recipients = dayRows.slice(Math.max(0, index - prepIntervals), index);
      const decision = resolveOvenOutlierDecision(matching.handling, matching.scope, original, localBaseline, recipients.length);
      row.oven_outlier_status = decision.status;
      row.projected_oven_items = decision.adjustedOven;
      if (decision.status.startsWith("timed_order")) {
        recipients.forEach((recipient) => { recipient.projected_oven_items += decision.distributedPerRecipient; });
        row.oven_prep_minutes = prepMinutes;
        timedOrdersApplied += 1;
      } else if (decision.status.startsWith("ignored")) {
        ignoredOutliersApplied += 1;
      }
    });
  }

  for (const row of rawIntervals) {
    const storeHours = hours.get(row.day_of_week);
    const open = Boolean(storeHours && isWithinBusinessHours(row.interval_start, storeHours.open, storeHours.close));
    if (!open) continue;
    const weekend = row.day_of_week === 4 || row.day_of_week === 5;
    const managerCapacity = Number(weekend ? settings.weekend_manager_items_per_15 : settings.manager_items_per_15) || 1;
    const insiderCapacity = Number(weekend ? settings.weekend_insider_items_per_15 : settings.insider_items_per_15) || 1;
    row.required_managers = 1;
    const intervalMinute = storeHours ? businessMinute(row.interval_start, timeMinutes(storeHours.open)) : timeMinutes(row.interval_start);
    const morningEnd = 14 * 60;
    row.required_insiders = requiredInsidersForOvenDemand(
      row.projected_oven_items,
      managerCapacity,
      insiderCapacity,
      intervalMinute < morningEnd,
    );
  }
  applyDriverRunTimeCoverage(rawIntervals, hours, averageRunTimeMinutes);

  const baselineWeeks = baselineSets.reduce((sum, set) => sum + Number(set.weeks_count || 0), 0);
  const metricCoverage = (["sales", "oven", "deliveries"] as MetricName[]).filter((metric) => baselineRows.some((row) => metricValue(row, metric) > 0)).length;
  const salesHistory = kpiRows.slice(0, 13).map((row) => row.sales);
  const volatility = coefficientOfVariation(salesHistory);
  const newestWeek = kpiRows[0]?.week_end;
  const freshnessDays = newestWeek ? Math.max(0, daysBetween(newestWeek, weekEnd)) : 999;
  let score = 0;
  score += Math.min(30, baselineWeeks * 2.5);
  score += metricCoverage * 5;
  score += Math.min(15, kpiRows.length * 2.5);
  score += Math.min(15, recentWeekKeys.size * 3);
  score += volatility === null ? 5 : 15 * (1 - clamp(volatility / 0.3, 0, 1));
  score += freshnessDays <= 14 ? 10 : freshnessDays <= 28 ? 6 : freshnessDays <= 56 ? 3 : 0;
  const learnedEvents = events.filter((event) => event.impact_mode === "learning" && learnedEventLifts.has(event.id));
  const learningEvents = events.filter((event) => event.impact_mode === "learning" && !learnedEventLifts.has(event.id)).length;
  score -= Math.min(15, learningEvents * 5);
  if (baselineFallbackUsed) score -= 20;
  score = round(clamp(score, 0, 100), 1);
  const reasons = [
    baselineFallbackUsed
      ? `No ${season.replace("_", "-")} baseline yet; ${baselineWeeks} ${baselineSets[0]?.season.replace("_", "-")} weeks were shifted ${season === "non_daylight" ? "45 minutes earlier" : "45 minutes later"}`
      : `${baselineWeeks} comparable ${season.replace("_", "-")} baseline weeks`,
    `${metricCoverage} of 3 interval demand metrics available`,
    `${kpiRows.length} recent KPI weeks used for trend`,
    `${recentWeekKeys.size} recent interval weeks used`,
    volatility === null ? "Not enough weekly history to measure volatility" : `Weekly sales variability is ${round(volatility * 100, 1)}%`,
    newestWeek ? `Latest KPI actual ends ${newestWeek}` : "No recent KPI actuals are available",
    `Sales blend uses 50% recent 4-week, 25% 13-week, and ${lastYearMatch ? "25% same week last year" : "normalized available history"}`,
    `Momentum adjustment is ${momentum >= 0 ? "+" : ""}${round(momentum * 100, 1)}% after the 25% factor and ±10% cap`,
    events.length ? `${events.length} event adjustment${events.length === 1 ? "" : "s"} reviewed` : "No special events overlap this week",
    `Driver coverage carries delivery demand forward for the store's ${averageRunTimeMinutes}-minute average run time`,
    outlierCandidates ? `${outlierCandidates} isolated oven spike${outlierCandidates === 1 ? "" : "s"} detected; ${timedOrdersApplied} handled as advance-prep timed orders and ${ignoredOutliersApplied} ignored for staffing` : "No isolated oven-item spikes detected",
  ];
  if (transitionRowsUsed) reasons.push("Current-year post-clock-change interval results receive extra weight during the first four transition weeks");
  if (excludedDates.size) reasons.push(`Skipped ${excludedDates.size} historical day(s) with closed, zero, or missing sales and ${excludedWeekEnds.size} affected weekly total(s)`);
  if (reducedHistoryEvents.length) reasons.push(`Reduced regular forecast weighting for ${reducedHistoryEvents.map((event) => event.name).join(", ")}`);
  if (baselineFallbackUsed) reasons.push("Seasonal fallback lowers confidence until this store records its own post-change history");
  if (learningEvents) reasons.push(`${learningEvents} event${learningEvents === 1 ? " has" : "s have"} no learned lift yet`);
  if (learnedEvents.length) reasons.push(`${learnedEvents.length} event${learnedEvents.length === 1 ? " uses" : "s use"} measured demand from prior matching occurrences`);
  if (manualWeeklySales) reasons.push("Manager-entered weekly sales target anchored the sales forecast");

  const uncertainty = clamp(0.05 + (100 - score) * 0.0025, 0.05, 0.3);
  const daily = Array.from({ length: 7 }, (_, day) => {
    const rows = rawIntervals.filter((row) => row.day_of_week === day);
    const projectedSales = rows.reduce((sum, row) => sum + row.projected_sales, 0);
    const applied = events.filter((event) => event.start_date <= addDays(weekStart, day) && event.end_date >= addDays(weekStart, day)).map((event) => ({ id: event.id, name: event.name, mode: event.impact_mode }));
    return {
      store_id: storeId, business_date: addDays(weekStart, day), day_of_week: day,
      projected_sales: round(projectedSales),
      projected_orders: round(rows.reduce((sum, row) => sum + row.projected_orders, 0)),
      projected_oven_items: round(rows.reduce((sum, row) => sum + row.projected_oven_items, 0)),
      projected_deliveries: round(rows.reduce((sum, row) => sum + row.projected_deliveries, 0)),
      low_sales: round(projectedSales * (1 - uncertainty)), high_sales: round(projectedSales * (1 + uncertainty)),
      applied_adjustments: targetsByDate.has(addDays(weekStart, day))
        ? [...applied, { name: "Imported hourly sales projections", mode: "hourly_sales_target" }]
        : applied,
    };
  });
  const weekly = {
    projected_sales: round(daily.reduce((sum, row) => sum + row.projected_sales, 0)),
    projected_orders: round(daily.reduce((sum, row) => sum + row.projected_orders, 0)),
    projected_oven_items: round(daily.reduce((sum, row) => sum + row.projected_oven_items, 0)),
    projected_deliveries: round(daily.reduce((sum, row) => sum + row.projected_deliveries, 0)),
    low_sales: round(daily.reduce((sum, row) => sum + row.low_sales, 0)),
    high_sales: round(daily.reduce((sum, row) => sum + row.high_sales, 0)),
  };
  // Keep the December holiday schedules on the existing staffing rules.
  const consolidateShifts = weekStart >= "2027-01-04";
  const generatedShifts = buildSuggestedShifts("", rawIntervals, hours, settings, [], consolidateShifts);
  const generatedSchedule = daily.map((day) => ({
    projected_sales: day.projected_sales,
    hours: generatedShifts.filter((shift) => shift.day_of_week === day.day_of_week).reduce((sum, shift) => {
      const minutes = (timeMinutes(shift.end_time) - timeMinutes(shift.start_time) + 1440) % 1440;
      return sum + (minutes || 1440) / 60;
    }, 0),
  }));

  await admin.from("demand_forecast_runs").update({ is_current: false, status: "superseded", updated_at: new Date().toISOString() }).eq("store_id", storeId).eq("week_start", weekStart).eq("is_current", true);
  const { data: run, error: runError } = await admin.from("demand_forecast_runs").insert({
    store_id: storeId, week_start: weekStart, week_end: weekEnd, season, method_version: forecastMethod,
    confidence_score: score, confidence_level: confidenceLevel(score), confidence_reasons: reasons,
    input_summary: {
      generated_schedule: generatedSchedule,
      baseline_sets: baselineSets.length, baseline_weeks: baselineWeeks, baseline_fallback_used: baselineFallbackUsed,
      baseline_source_season: baselineSets[0]?.season ?? season, transition_rows_used: transitionRowsUsed, recent_kpi_weeks: kpiRows.length,
      recent_interval_weeks: recentWeekKeys.size, volatility, store: storeResult.data,
      excluded_demand_dates: [...excludedDates].sort(), excluded_weekly_totals: [...excludedWeekEnds].sort(),
      reduced_weight_demand_dates: Array.from(historyWeightByDate).filter(([, weight]) => weight < 1).map(([date, weight]) => ({ date, weight })),
      sales_components: {
        recent_four_week: round(recentFourSales), thirteen_week: round(thirteenWeekSales),
        same_week_last_year: round(lastYearMatch?.sales || 0), momentum_percent: round(momentum * 100, 2),
      },
    },
    event_adjustments: eventAdjustments, weekly_projection: weekly, manual_weekly_sales: manualWeeklySales, generated_by: userId,
  }).select("*").single();
  if (runError || !run) throw runError ?? new Error("The forecast run could not be saved.");

  const dailyRows = daily.map((row) => ({ ...row, forecast_run_id: run.id }));
  const intervalRows = rawIntervals.map((row) => ({
    ...row, forecast_run_id: run.id, store_id: storeId,
    projected_sales: round(row.projected_sales), projected_orders: round(row.projected_orders),
    projected_oven_items: round(row.projected_oven_items), projected_deliveries: round(row.projected_deliveries),
  }));
  const [{ error: dailyError }, { error: intervalError }] = await Promise.all([
    admin.from("demand_forecast_daily").insert(dailyRows),
    admin.from("demand_forecast_intervals").insert(intervalRows),
  ]);
  if (dailyError || intervalError) throw dailyError ?? intervalError;

  const { data: existingPlan } = await admin.from("labor_week_plans").select("id,status").eq("store_id", storeId).eq("week_start", weekStart).maybeSingle();
  if (resetToDefault && existingPlan?.status === "published") throw new HttpError(409, "Published schedules cannot be reset. Return the schedule to draft first.");
  let planId: string | null = existingPlan?.id ?? null;
  let editedPlanPreserved = false;
  let rebuildSummary = { preserved_shifts: 0, replaced_system_shifts: 0, added_system_shifts: 0, deletion_protected_groups: 0 };
  if (!existingPlan || existingPlan.status !== "published") {
    const { data: plan, error: planError } = await admin.from("labor_week_plans").upsert({
      store_id: storeId, week_start: weekStart, status: existingPlan?.status ?? "draft", forecast_method: forecastMethod, forecast_run_id: run.id,
      created_by: userId, updated_at: new Date().toISOString(),
    }, { onConflict: "store_id,week_start" }).select("id").single();
    if (planError || !plan) throw planError ?? new Error("The labor week plan could not be prepared.");
    planId = plan.id;
    if (resetToDefault) {
      const { error: changeResetError } = await admin.from("labor_shift_changes").delete().eq("week_plan_id", plan.id);
      if (changeResetError) throw changeResetError;
      const { error: shiftResetError } = await admin.from("labor_shifts").delete().eq("week_plan_id", plan.id);
      if (shiftResetError) throw shiftResetError;
    }
    const planDaily = daily.map((row) => ({ week_plan_id: plan.id, day_of_week: row.day_of_week, projected_sales: row.projected_sales, projected_oven_items: Math.round(row.projected_oven_items), projected_deliveries: Math.round(row.projected_deliveries) }));
    const planIntervals = intervalRows.map((row) => ({
      week_plan_id: plan.id, day_of_week: row.day_of_week, interval_start: row.interval_start,
      projected_sales: row.projected_sales, projected_oven_items: row.projected_oven_items, projected_deliveries: row.projected_deliveries,
      required_managers: row.required_managers, required_insiders: row.required_insiders, required_drivers: row.required_drivers,
      oven_outlier_candidate: row.oven_outlier_candidate, oven_outlier_status: row.oven_outlier_status,
      oven_outlier_original: row.oven_outlier_original, oven_outlier_baseline: row.oven_outlier_baseline,
      oven_prep_minutes: row.oven_prep_minutes,
    }));
    const [{ error: planDailyError }, { error: planIntervalError }] = await Promise.all([
      admin.from("labor_daily_projections").upsert(planDaily, { onConflict: "week_plan_id,day_of_week" }),
      admin.from("labor_demand_intervals").upsert(planIntervals, { onConflict: "week_plan_id,day_of_week,interval_start" }),
    ]);
    if (planDailyError || planIntervalError) throw planDailyError ?? planIntervalError;

    const [{ data: existingShifts, error: existingShiftError }, { data: structuralChanges, error: structuralChangeError }] = await Promise.all([
      admin.from("labor_shifts").select("id,day_of_week,role,start_time,end_time,source,assigned_member_id").eq("week_plan_id", plan.id),
      admin.from("labor_shift_changes").select("id,shift_id,day_of_week,role,change_type,before_state").eq("week_plan_id", plan.id),
    ]);
    if (existingShiftError || structuralChangeError) throw existingShiftError ?? structuralChangeError;
    const groupKey = (day: number, role: string) => `${day}|${role}`;
    const changedShiftIds = new Set((structuralChanges ?? []).map((change) => change.shift_id).filter(Boolean));
    const fixedShifts = (existingShifts ?? []).filter((shift) => shift.source !== "suggested" || shift.assigned_member_id || changedShiftIds.has(shift.id));
    const deletionProtectedGroups = new Set((structuralChanges ?? []).filter((change) => change.change_type === "removed").map((change) => groupKey(change.day_of_week, change.role)));
    editedPlanPreserved = fixedShifts.length > 0 || deletionProtectedGroups.size > 0;

    const suggestedShifts = fixedShifts.length
      ? buildSuggestedShifts(plan.id, rawIntervals, hours, settings, fixedShifts, consolidateShifts)
      : generatedShifts.map((shift) => ({ ...shift, week_plan_id: plan.id }));
    let replacedSystemShifts = 0;
    let addedSystemShifts = 0;
    for (let day = 0; day < 7; day += 1) {
      for (const role of ["manager", "insider", "driver"] as const) {
        if (deletionProtectedGroups.has(groupKey(day, role))) continue;
        const fixedIds = new Set(fixedShifts.filter((shift) => shift.day_of_week === day && shift.role === role).map((shift) => shift.id));
        const replaceableIds = (existingShifts ?? []).filter((shift) => shift.day_of_week === day && shift.role === role && !fixedIds.has(shift.id)).map((shift) => shift.id);
        if (replaceableIds.length) {
          const { error: deleteShiftError } = await admin.from("labor_shifts").delete().in("id", replaceableIds);
          if (deleteShiftError) throw deleteShiftError;
          replacedSystemShifts += replaceableIds.length;
        }
        const replacements = suggestedShifts.filter((shift) => shift.day_of_week === day && shift.role === role);
        if (replacements.length) {
          const { error: insertShiftError } = await admin.from("labor_shifts").insert(replacements);
          if (insertShiftError) throw insertShiftError;
          addedSystemShifts += replacements.length;
        }
      }
    }
    rebuildSummary = {
      preserved_shifts: fixedShifts.length,
      replaced_system_shifts: replacedSystemShifts,
      added_system_shifts: addedSystemShifts,
      deletion_protected_groups: deletionProtectedGroups.size,
    };
  }

  const { data: savedShifts, error: savedShiftError } = planId
    ? await admin.from("labor_shifts").select("id,week_plan_id,day_of_week,role,start_time,end_time,assigned_member_id,notes,source").eq("week_plan_id", planId).order("day_of_week").order("role").order("start_time")
    : { data: [], error: null };
  if (savedShiftError) throw savedShiftError;

  await admin.from("audit_events").insert({
    actor_id: userId, action: "forecast.generated", resource_type: "demand_forecast", resource_id: run.id,
    metadata: { store_id: storeId, week_start: weekStart, confidence_score: score, method_version: forecastMethod, manual_weekly_sales: manualWeeklySales, reset_to_default: resetToDefault, baseline_fallback_used: baselineFallbackUsed, outlier_candidates: outlierCandidates, timed_orders_applied: timedOrdersApplied, ignored_outliers_applied: ignoredOutliersApplied },
  });

  return { run, daily: dailyRows, intervals: intervalRows, shifts: savedShifts ?? [], plan_id: planId, published_plan_preserved: Boolean(existingPlan?.status === "published"), edited_plan_preserved: editedPlanPreserved, rebuild_summary: rebuildSummary };
}

class HttpError extends Error {
  constructor(public status: number, message: string) { super(message); }
}
