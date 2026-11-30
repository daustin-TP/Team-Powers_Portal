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
  ), submissions as (
    select s.id as store_id, coalesce(p.store_name, s.name) as store_name,
      coalesce((
        select jsonb_agg(item.value order by item.ordinality)
        from jsonb_array_elements(p.entries) with ordinality as item(value, ordinality)
        where coalesce(item.value->>'source_request_id', '') = ''
      ), '[]'::jsonb) || coalesce(l.entries, '[]'::jsonb) as entries
    from cycle_stores c
    join public.stores s on s.id = c.store_id
    left join public.payroll_submissions p on p.store_id = s.id and p.due_date = payroll_due
      and (not final_only or p.status = 'approved')
    left join leave_by_store l on l.payroll_store_id = s.id
    where p.id is not null or l.entries is not null

    union all

    select null, 'ADMIN', entries from leave_by_store where payroll_store_id is null
  )
  select coalesce(jsonb_agg(to_jsonb(submissions) order by store_name), '[]'::jsonb) from submissions;
$$;

revoke all on function public.payroll_cycle_snapshot(date, boolean) from public, anon, authenticated;
grant execute on function public.payroll_cycle_snapshot(date, boolean) to service_role;

create or replace function public.payroll_snapshot_on_queue()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if new.kind = 'payroll' then
    new.payload := jsonb_set(new.payload, '{submissions}', public.payroll_cycle_snapshot(new.due_date, true));
  end if;
  return new;
end $$;

revoke all on function public.payroll_snapshot_on_queue() from public, anon, authenticated;
create trigger payroll_snapshot_on_queue
before insert on public.payroll_email_outbox
for each row when (new.kind = 'payroll')
execute function public.payroll_snapshot_on_queue();
