create table bonus_private.supervisor_payout_fallbacks (
  store_id uuid primary key references public.stores(id) on delete cascade,
  profile_id uuid not null references public.profiles(id) on delete cascade
);
alter table bonus_private.supervisor_payout_fallbacks enable row level security;

insert into bonus_private.supervisor_payout_fallbacks(store_id,profile_id)
select s.id,p.id
from (values ('5491','daustin@powerspizza.com'),('1443','btramont@powerspizza.com'),('5408','btramont@powerspizza.com')) v(store_number,email)
join public.stores s on s.store_number=v.store_number
join public.profiles p on lower(p.email)=v.email;

create function bonus_private.supervisor_payroll_recipient(p_store uuid)
returns jsonb language sql stable set search_path = '' as $$
  with assigned as (
    select p.id,p.full_name from public.profiles p where p.active and p.role='supervisor' and (
      p.store_id=p_store or exists (
        select 1 from public.profile_store_assignments a where a.profile_id=p.id and a.store_id=p_store
      )
    )
  ), candidates as (
    select id,full_name,'assigned' as source from assigned
    union all
    select p.id,p.full_name,'fallback'
    from bonus_private.supervisor_payout_fallbacks f join public.profiles p on p.id=f.profile_id
    where f.store_id=p_store and p.active and p.role='admin' and not exists (select 1 from assigned)
  )
  select case
    when count(*)>1 then jsonb_build_object('source','multiple')
    when count(*)=1 and max(length(trim(full_name))) between 1 and 160 and not bool_or(full_name ~ '[[:cntrl:]]')
      then jsonb_build_object('id',min(id::text),'name',min(trim(full_name)),'source',min(source))
    else jsonb_build_object('source','missing')
  end from candidates
$$;
revoke all on function bonus_private.supervisor_payroll_recipient(uuid) from public,anon,authenticated;

create or replace function bonus_private.payroll_handoff(p_period date, p_due date, p_recipients jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  today date := (now() at time zone 'America/Chicago')::date;
  period public.company_fiscal_periods%rowtype;
  earliest date;
  due date;
  cycle jsonb;
  rows_sent jsonb;
  ready integer;
  item record;
  payout record;
  payee text;
  route jsonb;
  routes jsonb;
  entries jsonb;
  period_label text;
begin
  if actor is null or public.current_portal_role() is distinct from 'admin'
    or not exists (select 1 from bonus_private.approvers where profile_id=actor) then
    raise sqlstate '42501' using message='Only the designated bonus approver can submit period bonuses to payroll.';
  end if;
  select * into period from public.company_fiscal_periods where period_start=p_period;
  if not found then raise sqlstate 'PT400' using message='Choose a valid fiscal period.'; end if;
  earliest := greatest(today,period.period_end+1);
  due := date '2026-10-19' + (ceil((earliest-date '2026-10-19')/14.0)::integer*14);
  while exists (select 1 from public.payroll_cycles where due_date=due and status='approved') loop
    due := due+14;
  end loop;

  if p_recipients is not null then
    if period.period_end>=today then
      raise sqlstate 'PT400' using message='Close the fiscal period and finalize bonuses before adding them to payroll.';
    end if;
    if p_due is distinct from due then
      raise sqlstate 'PT409' using message='The payroll cycle changed. Reload the handoff and confirm the new due date.';
    end if;
    perform pg_advisory_xact_lock(22815,1);
    cycle := public.payroll_action(actor,'ensure',jsonb_build_object('due_date',due));
    if cycle->>'status' is distinct from 'open' then
      raise sqlstate 'PT409' using message='This payroll cycle was approved. Reload and review the next available cycle.';
    end if;
    select count(*) into ready from bonus_private.store_periods s
      where s.period_start=p_period and s.finalized_at is not null
      and not exists (select 1 from bonus_private.payroll_handoffs h where h.period_start=p_period and h.store_id=s.store_id);
    if ready>0 then
      if jsonb_typeof(p_recipients) is distinct from 'object'
        or ready<>(select count(*) from jsonb_object_keys(p_recipients)) then
        raise sqlstate 'PT409' using message='Finalized bonuses changed. Reload and review every store before submitting.';
      end if;
      period_label := format('P%s %s',period.period_number,period.fiscal_year);
      for item in select b.store_id,b.finalized,s.name
        from bonus_private.store_periods b join public.stores s on s.id=b.store_id
        where b.period_start=p_period and b.finalized_at is not null
          and not exists (select 1 from bonus_private.payroll_handoffs h where h.period_start=p_period and h.store_id=b.store_id)
      loop
        if not (cycle->'store_ids') ? item.store_id::text then
          raise sqlstate 'PT400' using message=format('%s is outside the open payroll cycle. Review the store before submitting.',item.name);
        end if;
        if jsonb_typeof(p_recipients->item.store_id::text) is distinct from 'object' then
          raise sqlstate 'PT409' using message='Finalized bonuses changed. Reload and review every store before submitting.';
        end if;
        entries := '[]';
        for payout in select * from (values ('gm','General Manager'),('am','Assistant Manager'),('supervisor','Area Supervisor')) v(role_key,position) loop
          if coalesce((item.finalized->'estimate'->>payout.role_key)::numeric,0)<=0 then continue; end if;
          if payout.role_key='supervisor' then
            route := bonus_private.supervisor_payroll_recipient(item.store_id);
            if route->>'id' is null then
              raise sqlstate 'PT400' using message=format('Resolve the Area Supervisor assignment for %s in Team Access before sending bonuses to Payroll.',item.name);
            end if;
            if p_recipients->item.store_id::text->>'supervisor' is distinct from route->>'id' then
              raise sqlstate 'PT409' using message=format('%s’s supervisor recipient changed. Review it before sending bonuses to Payroll.',item.name);
            end if;
            payee := route->>'name';
          else
            route := null;
            if not (p_recipients->item.store_id::text) ? payout.role_key then
              raise sqlstate 'PT400' using message=format('Confirm a payroll recipient or mark no payout for %s at %s.',payout.position,item.name);
            end if;
            if p_recipients->item.store_id::text->payout.role_key='null'::jsonb then continue; end if;
            payee := trim(p_recipients->item.store_id::text->>payout.role_key);
            if jsonb_typeof(p_recipients->item.store_id::text->payout.role_key) is distinct from 'string'
              or length(payee) not between 1 and 160 or payee ~ '[[:cntrl:]]' then
              raise sqlstate 'PT400' using message='Enter the recipient’s name as it appears on payroll.';
            end if;
          end if;
          entries := entries||jsonb_build_array(jsonb_build_object(
            'section','recognition','type','Period Bonus','employee',payee,'position',payout.position,
            'effective_date',period.period_end,'amount',item.finalized->'estimate'->>payout.role_key,
            'details',format('%s Period Bonus',period_label),'source_bonus_period',p_period,
            'recipient_profile_id',route->>'id'));
        end loop;
        insert into bonus_private.payroll_handoffs(period_start,store_id,due_date,entries,submitted_by)
          values(p_period,item.store_id,due,entries,actor);
      end loop;
    end if;
  end if;

  select coalesce(jsonb_agg(jsonb_build_object('store_id',h.store_id,'due',h.due_date,'status',c.status,'count',jsonb_array_length(h.entries)) order by h.due_date,h.store_id),'[]')
    into rows_sent from bonus_private.payroll_handoffs h join public.payroll_cycles c on c.due_date=h.due_date
    where h.period_start=p_period;
  select coalesce(jsonb_object_agg(s.id,bonus_private.supervisor_payroll_recipient(s.id)),'{}')
    into routes from public.stores s where s.active and s.store_number ~ '^[0-9]+$';
  return jsonb_build_object('due',due,'sent',rows_sent,'supervisor_recipients',routes);
end;
$$;

create or replace function public.payroll_cycle_snapshot(payroll_due date, final_only boolean default false)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  with cycle_stores as (
    select unnest(store_ids) as store_id
    from public.payroll_cycles
    where due_date = payroll_due
  ), approved_leave as (
    select r.*,
      greatest(r.start_date, payroll_due - 14) as first_day,
      least(r.end_date, payroll_due - 1) as last_day,
      case when r.member_id is null and r.requester_role in ('admin', 'supervisor')
           then null else r.store_id end as payroll_store_id
    from public.payroll_time_off r
    where r.status = 'approved'
      and r.start_date < payroll_due
      and r.end_date >= payroll_due - 14
  ), leave_by_store as (
    select payroll_store_id,
      jsonb_agg(jsonb_build_object(
        'section', 'pay', 'type', 'PTO / Vacation', 'leave_kind', kind,
        'employee', requester_name, 'effective_date', first_day, 'end_date', last_day,
        'day_portion', case day_portion when 'full' then 'Full day' when 'half' then 'Half day'
          when 'remaining' then 'Remaining balance' else 'Approved hours' end,
        'hours', (round(hours * (last_day - start_date + 1) / (end_date - start_date + 1), 2)
          - round(hours * (first_day - start_date) / (end_date - start_date + 1), 2))::text,
        'details', note, 'source_request_id', id
      ) order by first_day, requester_name, id) as entries
    from approved_leave
    group by payroll_store_id
  ), staged as (
    select h.store_id,h.period_start,s.name as store_name,e.value as entry
    from bonus_private.payroll_handoffs h join public.stores s on s.id=h.store_id
    cross join lateral jsonb_array_elements(h.entries) e(value)
    where h.due_date=payroll_due
  ), generated as (
    select store_id,entry from staged where entry->>'position'<>'Area Supervisor'
    union all
    select null,jsonb_build_object(
      'section','recognition','type','Period Bonus','employee',min(entry->>'employee'),
      'position','Area Supervisor','effective_date',min(entry->>'effective_date'),
      'amount',sum((entry->>'amount')::numeric)::text,
      'source_bonus_period',period_start,
      'details',min(entry->>'details')||' · '||string_agg(store_name,', ' order by store_name)
    ) from staged where entry->>'position'='Area Supervisor'
    group by period_start,coalesce(entry->>'recipient_profile_id',lower(entry->>'employee'))
  ), bonuses_by_store as (
    select store_id,jsonb_agg(entry order by entry->>'employee',entry->>'position') as entries
    from generated group by store_id
  ), submissions as (
    select s.id as store_id, coalesce(p.store_name, s.name) as store_name,
      coalesce((
        select jsonb_agg(item.value order by item.ordinality)
        from jsonb_array_elements(p.entries) with ordinality as item(value, ordinality)
        where coalesce(item.value->>'source_request_id', '') = ''
          and not exists (
            select 1 from jsonb_array_elements(coalesce(b.entries,'[]')) queued(entry)
            where item.value->>'type'='Period Bonus'
              and lower(trim(item.value->>'employee'))=lower(queued.entry->>'employee')
              and item.value->>'effective_date'=queued.entry->>'effective_date'
          )
      ), '[]'::jsonb) || coalesce(l.entries, '[]'::jsonb) || coalesce(b.entries, '[]'::jsonb) as entries
    from cycle_stores c
    join public.stores s on s.id = c.store_id
    left join public.payroll_submissions p on p.store_id = s.id and p.due_date = payroll_due
      and (not final_only or p.status = 'approved')
    left join leave_by_store l on l.payroll_store_id = s.id
    left join bonuses_by_store b on b.store_id = s.id
    where p.id is not null or l.entries is not null or b.entries is not null

    union all

    select null, 'ADMIN', coalesce((select entries from leave_by_store where payroll_store_id is null),'[]')
      || coalesce((select entries from bonuses_by_store where store_id is null),'[]')
    where exists(select 1 from leave_by_store where payroll_store_id is null)
       or exists(select 1 from bonuses_by_store where store_id is null)
  )
  select coalesce(jsonb_agg(to_jsonb(submissions) order by store_name), '[]'::jsonb) from submissions;
$$;

revoke all on function public.payroll_cycle_snapshot(date, boolean) from public, anon, authenticated;
grant execute on function public.payroll_cycle_snapshot(date, boolean) to service_role;
