create table public.company_fiscal_periods (
  fiscal_year integer not null,
  period_number integer not null check (period_number between 1 and 13),
  period_start date not null unique check (extract(isodow from period_start) = 1),
  week_count integer not null default 4 check (week_count in (4, 5)),
  period_end date generated always as (period_start + (week_count * 7 - 1)) stored unique,
  primary key (fiscal_year, period_number)
);

alter table public.company_fiscal_periods enable row level security;
revoke all on public.company_fiscal_periods from public, anon, authenticated;
grant select on public.company_fiscal_periods to authenticated, service_role;
create policy "Active portal users read fiscal calendar"
on public.company_fiscal_periods for select to authenticated
using ((select public.current_portal_role()) is not null);

-- Keep existing period identities. The extra week shifts all later periods by seven days.
insert into public.company_fiscal_periods (fiscal_year, period_number, period_start, week_count)
select 2020 + n / 13, 1 + n % 13,
  date '2026-11-30' + ((n - 90) * 28) + case when n > 90 then 7 else 0 end,
  case when n = 90 then 5 else 4 end
from generate_series(0, 987) as periods(n);

alter table public.kpi_period_results drop constraint kpi_period_results_period_start_check,
  add foreign key (period_start) references public.company_fiscal_periods(period_start);
alter table public.kpi_period_goals drop constraint kpi_period_goals_period_start_check,
  add foreign key (period_start) references public.company_fiscal_periods(period_start);
alter table public.kpi_period_actions drop constraint kpi_period_actions_period_start_check,
  add foreign key (period_start) references public.company_fiscal_periods(period_start);

create schema if not exists company_settings_private;
revoke all on schema company_settings_private from public;
grant usage on schema company_settings_private to authenticated;

create function company_settings_private.set_fiscal_period_length(
  p_year integer, p_number integer, p_expected_start date, p_expected_weeks integer, p_weeks integer
)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  selected public.company_fiscal_periods%rowtype;
  today date := (now() at time zone 'America/Chicago')::date;
  shift_days integer;
begin
  if auth.uid() is null or public.current_portal_role() is distinct from 'admin' then
    raise sqlstate '42501' using message = 'Only DASH administrators can change the fiscal calendar.';
  end if;
  if p_weeks is null or p_weeks not in (4,5) then
    raise sqlstate 'PT400' using message = 'Choose four or five weeks.';
  end if;

  lock table public.company_fiscal_periods in share row exclusive mode;
  select * into selected from public.company_fiscal_periods
  where fiscal_year = p_year and period_number = p_number;
  if not found or selected.period_start is distinct from p_expected_start
    or selected.week_count is distinct from p_expected_weeks then
    raise sqlstate 'PT409' using message = 'The fiscal calendar changed. Reload Company Settings and try again.';
  end if;
  if selected.week_count = p_weeks then return; end if;
  if least(selected.period_end, selected.period_start + (p_weeks * 7 - 1)) < today then
    raise sqlstate 'PT409' using message = 'Closed periods are locked.';
  end if;
  if exists(select 1 from public.kpi_period_results where period_start = selected.period_start) then
    raise sqlstate 'PT409' using message = 'This period already has official KPI results.';
  end if;
  if p_weeks < selected.week_count and exists (
    select 1 from public.kpi_period_actions
    where period_start = selected.period_start and result_through > selected.period_start + (p_weeks * 7 - 1)
  ) then
    raise sqlstate 'PT409' using message = 'A saved Area Focus note references the fifth week.';
  end if;

  shift_days := (p_weeks - selected.week_count) * 7;
  update public.company_fiscal_periods set week_count = p_weeks
  where fiscal_year = p_year and period_number = p_number;
  update public.company_fiscal_periods set period_start = period_start + shift_days
  where period_start > selected.period_start;

  insert into public.audit_events (actor_id, action, resource_type, resource_id, metadata)
  values (auth.uid(),'fiscal_period_length_changed','company_fiscal_period',
    format('%s-P%s',p_year,p_number),
    jsonb_build_object('start',selected.period_start,'old_weeks',selected.week_count,'new_weeks',p_weeks,
      'old_end',selected.period_end,'new_end',selected.period_end + shift_days));
exception when foreign_key_violation then
  raise sqlstate 'PT409' using message = 'A later period already has saved KPI commitments, results, or Area Focus notes. Its dates are protected.';
end;
$$;

create function public.set_fiscal_period_length(
  p_year integer, p_number integer, p_expected_start date, p_expected_weeks integer, p_weeks integer
) returns void
language sql security invoker set search_path = ''
as $$ select company_settings_private.set_fiscal_period_length(p_year,p_number,p_expected_start,p_expected_weeks,p_weeks); $$;

revoke all on function company_settings_private.set_fiscal_period_length(integer,integer,date,integer,integer) from public, anon, authenticated;
revoke all on function public.set_fiscal_period_length(integer,integer,date,integer,integer) from public, anon, authenticated;
grant execute on function company_settings_private.set_fiscal_period_length(integer,integer,date,integer,integer) to authenticated;
grant execute on function public.set_fiscal_period_length(integer,integer,date,integer,integer) to authenticated;

create or replace function public.guard_kpi_period_goal() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare portal_role text := public.current_portal_role();
declare actor text;
declare closeout date;
begin
  if portal_role is null or portal_role not in ('admin','supervisor','manager') then raise exception 'Period goals require store leadership access.'; end if;
  select period_end into closeout from public.company_fiscal_periods where period_start = new.period_start;
  if closeout is null then raise exception 'Choose a valid fiscal period.'; end if;
  if closeout < (now() at time zone 'America/Chicago')::date then
    raise exception 'This period has ended. Its commitments are locked.';
  end if;
  if jsonb_typeof(new.goals) <> 'object' then raise exception 'Goals must be a set of metric values.'; end if;
  if exists(select 1 from jsonb_each(new.goals) as entry(key,value)
      where entry.key not in ('sales','labor','food','splh','load','adt','extreme')
      or jsonb_typeof(entry.value) <> 'number'
      or (entry.value::numeric < 0 and entry.key <> 'food')
      or abs(entry.value::numeric) > 100000000) then raise exception 'One or more goal values are invalid.'; end if;
  if new.confirmed_at is not null and (portal_role = 'manager' or new.goals = '{}'::jsonb) then
    raise exception 'A supervisor must confirm at least one target.';
  end if;
  if tg_op = 'UPDATE' and old.confirmed_at is not null then
    if new.confirmed_at is null then raise exception 'A confirmed commitment cannot be unlocked.'; end if;
    new.confirmed_at := old.confirmed_at;
    if old.goals <> new.goals then
      if length(trim(new.reason)) not between 1 and 1200 then raise exception 'Enter a reason for revising the commitment.'; end if;
      select coalesce(p.full_name,p.email) into actor from public.profiles p where p.id=auth.uid();
      new.history := old.history || jsonb_build_array(jsonb_build_object('at',now(),'actor',coalesce(actor,auth.uid()::text),'reason',trim(new.reason),'before',old.goals,'after',new.goals));
    end if;
  elsif new.confirmed_at is not null then
    new.confirmed_at := now();
    new.original_goals := new.goals;
    select coalesce(jsonb_object_agg(s.metric,s.suggested),'{}'::jsonb) into new.suggested
    from public.kpi_period_suggestions(new.period_start,array[new.store_id]) s;
  end if;
  if tg_op='UPDATE' then new.version := old.version+1; end if;
  new.reason := '';
  return new;
end;
$$;
