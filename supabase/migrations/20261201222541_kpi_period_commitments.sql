create table public.kpi_period_results (
  store_id uuid not null references public.stores(id),
  period_start date not null check ((period_start - date '2026-11-30') % 28 = 0),
  metrics jsonb not null,
  source_batch_id uuid not null references public.report_import_batches(id),
  updated_at timestamptz not null default now(),
  primary key (period_start, store_id)
);

create table public.kpi_period_goals (
  store_id uuid not null references public.stores(id),
  period_start date not null check ((period_start - date '2026-11-30') % 28 = 0),
  goals jsonb not null,
  suggested jsonb,
  original_goals jsonb,
  confirmed_at timestamptz,
  history jsonb not null default '[]',
  reason text not null default '',
  version integer not null default 1,
  primary key (period_start, store_id)
);

create table public.kpi_period_actions (
  id uuid primary key default gen_random_uuid(),
  period_start date not null check ((period_start - date '2026-11-30') % 28 = 0),
  supervisor_id uuid not null references public.profiles(id),
  store_id uuid not null references public.stores(id),
  metric text not null check (metric in ('sales','labor','food','splh','load','adt','extreme')),
  note text not null check (length(trim(note)) between 1 and 1200),
  baseline numeric,
  goal numeric,
  result_through date,
  outcome text not null default '' check (length(outcome) <= 1200),
  schedule_id uuid references public.supervisor_visit_schedules(id) on delete set null,
  created_by uuid not null default auth.uid() references public.profiles(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version integer not null default 1,
  unique (period_start, supervisor_id, store_id, metric)
);
create index kpi_period_action_schedule_idx on public.kpi_period_actions(schedule_id) where schedule_id is not null;

alter table public.kpi_period_results enable row level security;
alter table public.kpi_period_goals enable row level security;
alter table public.kpi_period_actions enable row level security;
revoke all on public.kpi_period_results, public.kpi_period_goals, public.kpi_period_actions from anon, authenticated;
grant select on public.kpi_period_results, public.kpi_period_goals, public.kpi_period_actions to authenticated;
grant select, insert, update on public.kpi_period_results to service_role;
grant insert (store_id, period_start, goals, confirmed_at) on public.kpi_period_goals to authenticated;
grant update (goals, confirmed_at, reason) on public.kpi_period_goals to authenticated;
grant insert (period_start, supervisor_id, store_id, metric, note, baseline, goal, result_through) on public.kpi_period_actions to authenticated;
grant update (outcome, schedule_id) on public.kpi_period_actions to authenticated;
-- The import service is the source of the measurements used for period comparisons.
revoke insert, update, delete on public.kpi_weekly_results from anon, authenticated;
grant select, insert, update on public.kpi_weekly_results to service_role;

create policy "Assigned leaders read period results" on public.kpi_period_results for select to authenticated
using ((select public.current_portal_role()) in ('admin','supervisor','manager') and public.can_access_store(store_id));
create policy "Assigned leaders read period goals" on public.kpi_period_goals for select to authenticated
using ((select public.current_portal_role()) in ('admin','supervisor','manager') and public.can_access_store(store_id));
create policy "Assigned leaders add period goals" on public.kpi_period_goals for insert to authenticated
with check ((select public.current_portal_role()) in ('admin','supervisor','manager') and public.can_access_store(store_id));
create policy "Assigned leaders update period goals" on public.kpi_period_goals for update to authenticated
using (public.can_access_store(store_id) and ((select public.current_portal_role()) in ('admin','supervisor') or ((select public.current_portal_role()) = 'manager' and confirmed_at is null)))
with check (public.can_access_store(store_id) and ((select public.current_portal_role()) in ('admin','supervisor') or ((select public.current_portal_role()) = 'manager' and confirmed_at is null)));
create policy "Area leads read their field actions" on public.kpi_period_actions for select to authenticated
using ((select public.current_portal_role()) = 'admin' or ((select public.current_portal_role()) = 'supervisor' and supervisor_id = (select auth.uid()) and public.can_access_store(store_id)));
create policy "Admins assign field actions" on public.kpi_period_actions for insert to authenticated
with check ((select public.current_portal_role()) = 'admin' and exists (
  select 1 from public.profiles p where p.id = supervisor_id and p.active and p.role = 'supervisor'
  and (p.store_id = kpi_period_actions.store_id or exists (
    select 1 from public.profile_store_assignments a where a.profile_id = p.id and a.store_id = kpi_period_actions.store_id
  ))
));
create policy "Area leads record follow-up" on public.kpi_period_actions for update to authenticated
using ((select public.current_portal_role()) = 'admin' or ((select public.current_portal_role()) = 'supervisor' and supervisor_id = (select auth.uid()) and public.can_access_store(store_id)))
with check ((select public.current_portal_role()) = 'admin' or ((select public.current_portal_role()) = 'supervisor' and supervisor_id = (select auth.uid()) and public.can_access_store(store_id)));

create function public.kpi_period_suggestions(period date, store_ids uuid[])
returns table(store_id uuid, metric text, suggested numeric, baseline numeric, trend numeric)
language sql stable security invoker set search_path = '' as $$
  with definitions(metric, source, lower_better, scale, step, digits) as (
    values ('sales','royalty_sales',false,1,.01,0),
           ('labor','labor_percent',true,100,.2,2),
           ('food','food_difference_percent',true,100,.1,2),
           ('splh','splh',false,1,.25,2),
           ('load','avg_load',true,1,.1,2),
           ('adt','avg_adt',true,1,.25,2),
           ('extreme','extreme_order_percent',true,100,.1,2)
  ), raw as (
    select r.store_id, d.*, r.week_end, trim(r.metrics->>d.source) as value
    from public.kpi_weekly_results r cross join definitions d
    where r.store_id = any(store_ids) and r.week_end < period and r.week_end >= period - 84
      and public.current_portal_role() in ('admin','supervisor','manager')
  ), observations as (
    select *, case when right(value,1) = '%' then rtrim(value,'%')::numeric else value::numeric * scale end as actual,
      row_number() over (partition by store_id, metric order by week_end desc) as recency
    from raw where value ~ '^-?[0-9]+([.][0-9]+)?([eE][+-]?[0-9]+)?%?$'
  ), projected as (
    select store_id, metric, lower_better, step, digits,
      sum(actual*(9-recency))/sum(9-recency) as recent,
      coalesce(regr_slope(actual::double precision, -recency::double precision),0)::numeric as slope,
      sum(actual*(7-recency)) filter (where recency <= 6) / sum(7-recency) filter (where recency <= 6) as baseline,
      min(actual) filter (where recency <= 6) as low, max(actual) filter (where recency <= 6) as high,
      max(actual)-min(actual) as spread
    from observations where recency <= 8
    group by store_id, metric, lower_better, step, digits
  ), trajectory as (
    select *, recent + greatest(-greatest(abs(recent)*.12,spread),least(greatest(abs(recent)*.12,spread),slope*.65)) as projected
    from projected
  )
  select store_id, metric,
    case when metric='sales' then greatest(0,round((greatest(projected,baseline) + abs(baseline)*.01)/100)*100)
         when lower_better then round(least(projected,greatest(least(projected,baseline)-greatest(abs(baseline)*.01,step),low-abs(low)*.02)),digits)
         else round(greatest(projected,least(greatest(projected,baseline)+greatest(abs(baseline)*.01,step),high+abs(high)*.02)),digits)
    end,
    round(baseline,2),round(slope,3)
  from trajectory;
$$;
revoke all on function public.kpi_period_suggestions(date,uuid[]) from public, anon;
grant execute on function public.kpi_period_suggestions(date,uuid[]) to authenticated;

create function public.guard_kpi_period_goal() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare portal_role text := public.current_portal_role();
declare actor text;
begin
  if portal_role is null or portal_role not in ('admin','supervisor','manager') then raise exception 'Period goals require store leadership access.'; end if;
  if new.period_start + 27 < (now() at time zone 'America/Chicago')::date then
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
create trigger guard_kpi_period_goal before insert or update on public.kpi_period_goals
for each row execute function public.guard_kpi_period_goal();

create function public.guard_kpi_period_action() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if new.schedule_id is not null and not exists (
    select 1 from public.supervisor_visit_schedules v where v.id=new.schedule_id
      and v.supervisor_id=new.supervisor_id and v.store_id=new.store_id and v.status <> 'cancelled'
  ) then raise exception 'Choose a scheduled visit for the same store and Area Supervisor.'; end if;
  new.version := old.version+1;
  new.updated_at := now();
  return new;
end;
$$;
create trigger guard_kpi_period_action before update on public.kpi_period_actions
for each row execute function public.guard_kpi_period_action();

alter table public.report_import_batches drop constraint report_import_batches_report_family_check;
alter table public.report_import_batches add constraint report_import_batches_report_family_check
check (report_family in ('kpi_weekly','kpi_period','labor_sales','labor_oven_items','labor_deliveries','labor_baseline_bundle','auto_detect'));
create unique index kpi_official_report_fingerprint_idx on public.report_import_batches(period_end,file_hash)
where report_family='kpi_period' and file_hash is not null;
