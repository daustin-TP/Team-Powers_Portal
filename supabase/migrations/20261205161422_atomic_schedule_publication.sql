create schema if not exists scheduler_private;
revoke all on schema scheduler_private from public;
grant usage on schema scheduler_private to authenticated;

create table scheduler_private.publication_requests (
  week_plan_id uuid not null references public.labor_week_plans(id) on delete cascade,
  request_id uuid not null,
  requested_by uuid not null,
  publication_id uuid not null references public.labor_schedule_publications(id) on delete cascade,
  primary key (week_plan_id, request_id)
);

alter table scheduler_private.publication_requests enable row level security;

-- Edits and publication use the same lock. If an edit follows a publication
-- under that lock, the edit puts the week back into draft in its own transaction.
create function scheduler_private.mark_schedule_edited()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  affected_plans uuid[];
  plan uuid;
begin
  if tg_op = 'INSERT' then
    select array_agg(distinct week_plan_id) into affected_plans from added;
  elsif tg_op = 'DELETE' then
    select array_agg(distinct week_plan_id) into affected_plans from removed;
  else
    select array_agg(distinct affected.week_plan_id) into affected_plans
    from removed old_row full join added new_row using (id)
    cross join lateral (values (old_row.week_plan_id), (new_row.week_plan_id)) as affected(week_plan_id)
    where (to_jsonb(old_row) - 'updated_at') is distinct from (to_jsonb(new_row) - 'updated_at');
  end if;
  for plan in
    select id from public.labor_week_plans
    where id = any(affected_plans) order by id for no key update
  loop
    update public.labor_week_plans
    set status = 'draft', published_at = null, updated_at = clock_timestamp()
    where id = plan and status = 'published';
  end loop;
  return null;
end;
$$;

revoke all on function scheduler_private.mark_schedule_edited() from public;
create trigger schedule_edited_after_insert
after insert on public.labor_shifts referencing new table as added
for each statement execute function scheduler_private.mark_schedule_edited();
create trigger schedule_edited_after_update
after update on public.labor_shifts referencing old table as removed new table as added
for each statement execute function scheduler_private.mark_schedule_edited();
create trigger schedule_edited_after_delete
after delete on public.labor_shifts referencing old table as removed
for each statement execute function scheduler_private.mark_schedule_edited();

create trigger schedule_edited_after_insert
after insert on public.labor_daily_projections referencing new table as added
for each statement execute function scheduler_private.mark_schedule_edited();
create trigger schedule_edited_after_update
after update on public.labor_daily_projections referencing old table as removed new table as added
for each statement execute function scheduler_private.mark_schedule_edited();
create trigger schedule_edited_after_delete
after delete on public.labor_daily_projections referencing old table as removed
for each statement execute function scheduler_private.mark_schedule_edited();

create function scheduler_private.publish_schedule(
  p_week_plan_id uuid, p_request_id uuid, p_snapshot jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  plan public.labor_week_plans%rowtype;
  publication public.labor_schedule_publications%rowtype;
  receipt scheduler_private.publication_requests%rowtype;
  visible_shifts jsonb;
  visible_projections jsonb;
  current_shifts jsonb;
  current_projections jsonb;
  store_name text;
  actor_name text;
  published_time timestamptz;
begin
  if actor is null or coalesce(public.current_portal_role()::text, '') not in ('manager', 'supervisor', 'admin') then
    raise sqlstate '42501' using message = 'schedule_publish_forbidden';
  end if;

  select * into plan from public.labor_week_plans
  where id = p_week_plan_id and public.can_access_store(store_id)
  for no key update;
  if not found then
    raise sqlstate '42501' using message = 'schedule_publish_forbidden';
  end if;

  select * into publication from public.labor_schedule_publications
  where week_plan_id = plan.id order by revision desc limit 1;

  select * into receipt from scheduler_private.publication_requests
  where week_plan_id = plan.id and request_id = p_request_id;
  if found then
    if receipt.requested_by <> actor then
      raise sqlstate '42501' using message = 'schedule_publish_forbidden';
    end if;
    return (
      select jsonb_build_object(
        'revision', h.revision, 'published_at', h.published_at,
        'current', coalesce(plan.status = 'published' and publication.id = h.id, false),
        'created', false
      ) from public.labor_schedule_publications h where h.id = receipt.publication_id
    );
  end if;

  if plan.status = 'archived' then
    raise sqlstate 'PT409' using message = 'schedule_publish_archived';
  end if;
  if p_request_id is null or jsonb_typeof(p_snapshot -> 'shifts') is distinct from 'array'
    or jsonb_typeof(p_snapshot -> 'projections') is distinct from 'array' then
    raise sqlstate 'PT409' using message = 'schedule_publish_stale';
  end if;

  select coalesce(jsonb_agg(to_jsonb(s) order by s.id), '[]'::jsonb) into current_shifts
  from (select id, week_plan_id, day_of_week, role, start_time, end_time, assigned_member_id, notes, source
    from public.labor_shifts where week_plan_id = plan.id) s;
  select coalesce(jsonb_agg(to_jsonb(d) order by d.day_of_week), '[]'::jsonb) into current_projections
  from (select day_of_week, projected_sales from public.labor_daily_projections where week_plan_id = plan.id) d;

  -- Round-trip browser values through the database types, including time strings.
  select coalesce(jsonb_agg(to_jsonb(s) order by s.id), '[]'::jsonb) into visible_shifts
  from jsonb_to_recordset(p_snapshot -> 'shifts') as s(
    id uuid, week_plan_id uuid, day_of_week integer, role text, start_time time, end_time time,
    assigned_member_id uuid, notes text, source text
  );
  select coalesce(jsonb_agg(to_jsonb(d) order by d.day_of_week), '[]'::jsonb) into visible_projections
  from jsonb_to_recordset(p_snapshot -> 'projections') as d(day_of_week integer, projected_sales numeric);

  if visible_shifts <> current_shifts or visible_projections <> current_projections then
    raise sqlstate 'PT409' using message = 'schedule_publish_stale';
  end if;

  if plan.status = 'published' and publication.id is not null then
    insert into scheduler_private.publication_requests
    values (plan.id, p_request_id, actor, publication.id);
    return jsonb_build_object('revision', publication.revision, 'published_at', publication.published_at,
      'current', true, 'created', false);
  end if;

  select name into store_name from public.stores where id = plan.store_id;
  select full_name into actor_name from public.profiles where id = actor;
  published_time := clock_timestamp();

  insert into public.labor_schedule_publications (
    week_plan_id, store_id, week_start, revision, snapshot, published_by, published_at
  ) values (
    plan.id, plan.store_id, plan.week_start, coalesce(publication.revision, 0) + 1,
    p_snapshot || jsonb_build_object('store', store_name, 'week_start', plan.week_start,
      'shifts', current_shifts, 'projections', current_projections, 'published_by_name', actor_name),
    actor, published_time
  ) returning * into publication;

  update public.labor_week_plans
  set status = 'published', published_at = published_time, updated_at = published_time
  where id = plan.id;

  insert into scheduler_private.publication_requests
  values (plan.id, p_request_id, actor, publication.id);

  return jsonb_build_object('revision', publication.revision, 'published_at', publication.published_at,
    'current', true, 'created', true);
end;
$$;

create function public.publish_labor_schedule(
  p_week_plan_id uuid, p_request_id uuid, p_snapshot jsonb
)
returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select scheduler_private.publish_schedule(p_week_plan_id, p_request_id, p_snapshot);
$$;

revoke all on function scheduler_private.publish_schedule(uuid, uuid, jsonb) from public, anon, authenticated;
revoke all on function public.publish_labor_schedule(uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function scheduler_private.publish_schedule(uuid, uuid, jsonb) to authenticated;
grant execute on function public.publish_labor_schedule(uuid, uuid, jsonb) to authenticated;

-- Scheduled history remains readable under the original store policies.
revoke insert on public.labor_schedule_publications from public, anon, authenticated;
