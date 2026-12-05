import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { addDays } from '../../supabase/functions/kpi-dashboard/goals';
import { companyToday, kpiPeriod, toFiscalPeriod, type FiscalPeriod, type FiscalPeriodRow } from '../../supabase/functions/kpi-dashboard/period-calendar';
import { supabase } from './supabase';

type CalendarState = { periods: readonly FiscalPeriod[]; error: string; loading: boolean };
const Calendar = createContext<CalendarState & { reload: () => void }>({ periods: [], error: '', loading: true, reload: () => {} });

function demoCalendar() {
  const periods: FiscalPeriod[] = [];
  for (let date = kpiPeriod(addDays(companyToday(), -365 * 3)).start; periods.length < 75;) {
    const period = kpiPeriod(date);
    periods.push(period);
    date = addDays(period.end, 1);
  }
  return periods;
}

export function FiscalCalendarProvider({ children }: { children: ReactNode }) {
  const [revision, setRevision] = useState(0);
  const [state, setState] = useState<CalendarState>(() => supabase ?
    { periods: [], error: '', loading: true } : { periods: demoCalendar(), error: '', loading: false });
  useEffect(() => {
    if (!supabase) return;
    let active = true;
    setState({ periods: [], error: '', loading: true });
    async function load() {
      try {
        const { data, error } = await supabase!.from('company_fiscal_periods')
          .select('fiscal_year,period_number,period_start,period_end,week_count').order('period_start').limit(1000);
        if (error || !data?.length) throw error ?? new Error('Empty fiscal calendar');
        if (active) setState({ periods: (data as FiscalPeriodRow[]).map(toFiscalPeriod), error: '', loading: false });
      } catch {
        if (active) setState({ periods: [], error: 'The company fiscal calendar could not be loaded.', loading: false });
      }
    }
    void load();
    return () => { active = false; };
  }, [revision]);

  return <Calendar.Provider value={{ ...state, reload: () => setRevision(value => value + 1) }}>{children}</Calendar.Provider>;
}

export const useFiscalCalendar = () => useContext(Calendar);

export function FiscalCalendarStatus() {
  const { error, loading, reload } = useFiscalCalendar();
  if (loading) return <p role="status">Loading fiscal calendar…</p>;
  if (!error) return <p role="status">This date is outside the company fiscal calendar.</p>;
  return <div role="alert"><p>{error}</p><button className="button secondary" onClick={reload}>Reload fiscal calendar</button></div>;
}
