export type DashEvent = {
  id: string; title: string; store: string | null;
  start_date: string; end_date: string; start_time: string | null; end_time: string | null;
  all_day: boolean; annual: boolean;
};

function tomorrow(day: string) {
  const date = new Date(day + "T12:00:00Z");
  date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}

export function googleEvent(event: DashEvent, portal: string) {
  const allDay = event.all_day || !event.start_time || !event.end_time;
  const time = (date: string, clock: string) => ({
    dateTime: date + "T" + clock.slice(0, 5) + ":00", timeZone: "America/Chicago",
  });
  const endsNextDay = event.start_date === event.end_date && (event.end_time ?? "") <= (event.start_time ?? "");
  return {
    summary: [event.title, event.store].filter(Boolean).join(" · "),
    description: "Open Team Calendar in DASH: " + portal,
    start: allDay ? { date: event.start_date } : time(event.start_date, event.start_time!),
    end: allDay ? { date: tomorrow(event.end_date) } : time(endsNextDay ? tomorrow(event.end_date) : event.end_date, event.end_time!),
    recurrence: event.annual ? ["RRULE:FREQ=YEARLY"] : [],
    attendees: [],
    reminders: { useDefault: false, overrides: [] },
  };
}
