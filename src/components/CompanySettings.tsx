import { useState, type FormEvent } from 'react';
import { CalendarDays, Save } from 'lucide-react';
import { addDays } from '../../supabase/functions/kpi-dashboard/goals';
import { companyToday, findFiscalPeriod } from '../../supabase/functions/kpi-dashboard/period-calendar';
import { FiscalCalendarStatus, useFiscalCalendar } from '../lib/fiscalCalendar';
import { supabase } from '../lib/supabase';

const dateLabel = (date: string) => new Intl.DateTimeFormat('en-US', {
  month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC',
}).format(new Date(date));

export default function CompanySettings() {
  const { periods, error, loading, reload } = useFiscalCalendar();
  const today = companyToday();
  const current = findFiscalPeriod(periods, today);
  const [selectedYear, setYear] = useState<number>();
  const [selectedNumber, setNumber] = useState<number>();
  const [length, setLength] = useState<number>();
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const [saveError, setSaveError] = useState('');
  const years = [...new Set(periods.map(period => period.year))];
  const year = selectedYear ?? current?.year ?? years[0];
  const yearPeriods = periods.filter(period => period.year === year);
  const number = selectedNumber ?? (current && year === current.year ? current.number : 1);
  const selected = yearPeriods.find(period => period.number === number);
  const weeks = length ?? selected?.weeks.length ?? 4;
  const newEnd = selected ? addDays(selected.start, weeks * 7 - 1) : '';
  const closed = Boolean(selected && selected.end < today);
  const canSave = Boolean(supabase && selected && !closed && selected.weeks.length !== weeks && newEnd >= today && !saving);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!supabase || !selected || !canSave) return;
    if (!window.confirm(`Set ${selected.label} to ${weeks} weeks? Later fiscal periods will shift by one week.`)) return;
    setSaving(true);
    setMessage('');
    setSaveError('');
    try {
      const { error } = await supabase.rpc('set_fiscal_period_length', {
        p_year: selected.year, p_number: selected.number, p_expected_start: selected.start,
        p_expected_weeks: selected.weeks.length, p_weeks: weeks,
      });
      if (error) { setSaveError(error.message); return; }
      setLength(undefined);
      setMessage(`${selected.label} now ends ${dateLabel(newEnd)}.`);
      reload();
    } catch {
      setSaveError('The save could not be confirmed. Reload the fiscal calendar before trying again.');
    } finally { setSaving(false); }
  };

  return <div className="page">
    <div className="page-heading"><h1>Company Settings</h1></div>
    <section className="panel">
      <h2><CalendarDays size={20} aria-hidden="true" /> Fiscal Calendar</h2>
      {message && <p role="status">{message}</p>}
      {loading || error || !selected ? <FiscalCalendarStatus /> : <>
        {current && <p>Current period <strong>{current.label} · {dateLabel(current.start)}–{dateLabel(current.end)} · {current.weeks.length} weeks</strong></p>}
        <p>DASH uses 13 four-week periods by default. Use a five-week period when your fiscal calendar calls for an extra week.</p>
        <form className="period-form" onSubmit={submit}>
          <div className="period-controls">
            <label>Fiscal year<select value={year} disabled={saving} onChange={event => { setYear(Number(event.target.value)); setNumber(undefined); setLength(undefined); setMessage(''); setSaveError(''); }}>
              {years.map(option => <option value={option} key={option}>{option}</option>)}
            </select></label>
            <label>Fiscal period<select value={selected.number} disabled={saving} onChange={event => { setNumber(Number(event.target.value)); setLength(undefined); setMessage(''); setSaveError(''); }}>
              {yearPeriods.map(period => <option value={period.number} key={period.number}>P{period.number} · starts {dateLabel(period.start)}</option>)}
            </select></label>
            <label>Period length<select value={weeks} disabled={saving || closed} onChange={event => { setLength(Number(event.target.value)); setSaveError(''); }}>
              <option value={4}>4 weeks</option><option value={5}>5 weeks</option>
            </select></label>
            <button className="button primary" disabled={!canSave}><Save size={16} /> {saving ? 'Saving…' : 'Save period length'}</button>
          </div>
          <p>Period ends <strong>{dateLabel(newEnd)}</strong>. The next period starts <strong>{dateLabel(addDays(newEnd, 1))}</strong>.</p>
          {closed ? <p>Closed periods are locked.</p> : newEnd < today && <p role="status">Choose an end date of today or later.</p>}
          {saveError && <p role="alert">{saveError}</p>}
        </form>
        <details><summary>View fiscal year {selected.year}</summary>
          <div className="responsive-table"><table><thead><tr><th>Period</th><th>Starts</th><th>Ends</th><th>Weeks</th></tr></thead>
            <tbody>{periods.filter(period => period.year === selected.year).map(period => <tr key={period.number}><td>{period.label}</td><td>{dateLabel(period.start)}</td><td>{dateLabel(period.end)}</td><td>{period.weeks.length}</td></tr>)}</tbody>
          </table></div>
        </details>
      </>}
    </section>
  </div>;
}
