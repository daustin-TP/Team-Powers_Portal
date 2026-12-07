alter table public.supervisor_weekly_plans
  add column auto_completed_at timestamptz,
  alter column created_by drop not null,
  alter column updated_by drop not null,
  add constraint supervisor_weekly_plan_actor_check
    check (auto_completed_at is not null or (created_by is not null and updated_by is not null));
alter table public.supervisor_weekly_plan_history
  alter column changed_by drop not null;

create or replace function public.audit_supervisor_weekly_plan()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
  automatic boolean;
begin
  if auth.uid() is not null then
    new.auto_completed_at := case when tg_op = 'UPDATE' then old.auto_completed_at else null end;
  end if;
  automatic := new.auto_completed_at is not null and
    (tg_op = 'INSERT' or old.auto_completed_at is distinct from new.auto_completed_at);
  new.updated_at := now();
  insert into public.supervisor_weekly_plan_history
    (weekly_plan_id, supervisor_id, changed_by, change_type, snapshot)
  values
    (new.id, new.supervisor_id, case when automatic then null else new.updated_by end,
     case when tg_op = 'INSERT' then 'created' else 'updated' end, to_jsonb(new));
  return new;
end;
$$;

create table public.supervisor_weekly_digests (
  week_start date primary key,
  scope jsonb not null,
  closed_at timestamptz not null default now(),
  payload jsonb,
  attempts integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  sent_at timestamptz,
  provider_id text,
  last_error text
);
alter table public.supervisor_weekly_digests enable row level security;
revoke all on public.supervisor_weekly_digests from public, anon, authenticated;
grant select, update on public.supervisor_weekly_digests to service_role;

create schema if not exists supervisor_digest_private;
revoke all on schema supervisor_digest_private from public;

create function supervisor_digest_private.close_week(p_week date)
returns void language plpgsql set search_path = ''
as $$
begin
  -- Freeze the assignment scope at closeout, including stores with no supervisor.
  insert into public.supervisor_weekly_digests(week_start,scope)
  with areas as (
    select id,full_name,store_id from public.profiles where active and role = 'supervisor'
  ), stores as (
    select id,name,store_number from public.stores where active
      and btrim(name) !~* '^all\s*stores$' and coalesce(btrim(store_number),'') !~* '^all\s*stores$'
  ), assignments as (
    select id as supervisor_id,store_id from areas where store_id is not null
    union
    select a.profile_id,a.store_id from public.profile_store_assignments a join areas p on p.id=a.profile_id
  )
  select p_week, jsonb_build_object(
    'areas', coalesce((select jsonb_agg(jsonb_build_object('id',p.id,'name',p.full_name,'stores',
      coalesce((select jsonb_agg(to_jsonb(s) order by s.name) from stores s join assignments a on a.store_id=s.id
        where a.supervisor_id=p.id),'[]'::jsonb)) order by p.full_name) from areas p),'[]'::jsonb),
    'unassigned', coalesce((select jsonb_agg(to_jsonb(s) order by s.name) from stores s
      where not exists(select 1 from assignments a where a.store_id=s.id)),'[]'::jsonb)
  )
  on conflict (week_start) do nothing;

  if not found then return; end if;
  update public.supervisor_weekly_plans p
    set status='complete', auto_completed_at=now()
  from public.supervisor_weekly_digests d cross join lateral jsonb_array_elements(d.scope->'areas') area
  where d.week_start=p_week and p.week_start=p_week and p.status='live'
    and p.supervisor_id=(area->>'id')::uuid;

  insert into public.supervisor_weekly_plans(supervisor_id,week_start,status,created_by,updated_by,auto_completed_at)
  select (area->>'id')::uuid,p_week,'complete',null,null,now()
  from public.supervisor_weekly_digests d cross join lateral jsonb_array_elements(d.scope->'areas') area
  where d.week_start=p_week and not exists (
    select 1 from public.supervisor_weekly_plans p
    where p.week_start=p_week and p.supervisor_id=(area->>'id')::uuid
  );
end;
$$;

create function supervisor_digest_private.prepare_email(p_week date, p_cutoff timestamptz)
returns void language sql set search_path = ''
as $$
  update public.supervisor_weekly_digests d
  set payload = d.scope || jsonb_build_object(
    'visits', coalesce((select jsonb_agg(jsonb_build_object(
      'id',l.id,'supervisor_id',l.supervisor_id,'store_id',l.store_id,'visit_date',l.visit_date,
      'type',coalesce(nullif(btrim(l.form_data->>'visitType'),''),'General Supervisor Visit'),
      'wins',l.form_data->'keyWins'
    ) order by l.visit_date,l.id)
    from public.supervisor_visit_logs l
    where l.status='submitted' and l.visit_date between p_week and p_week+6 and l.submitted_at <= p_cutoff
      and exists(select 1 from jsonb_array_elements(d.scope->'areas') a where a->>'id'=l.supervisor_id::text)
    ),'[]'::jsonb),
    'notes', coalesce((select jsonb_object_agg(p.supervisor_id,p.notes)
      from public.supervisor_weekly_plans p where p.week_start=p_week and btrim(p.notes)<>''
    ),'{}'::jsonb)
  )
  where d.week_start=p_week and d.payload is null;
$$;

create function public.claim_supervisor_weekly_digest()
returns setof public.supervisor_weekly_digests
language sql set search_path = ''
as $$
  with due as (
    select week_start from public.supervisor_weekly_digests
    where payload is not null and sent_at is null and attempts < 5
      and next_attempt_at <= now()
      and now() < (((week_start + 7) + time '23:59') at time zone 'America/Chicago')
    order by week_start limit 1 for update skip locked
  )
  update public.supervisor_weekly_digests d
  set attempts = attempts + 1, next_attempt_at = now() + interval '10 minutes'
  from due where d.week_start=due.week_start returning d.*;
$$;
revoke all on function public.claim_supervisor_weekly_digest() from public, anon, authenticated;
grant execute on function public.claim_supervisor_weekly_digest() to service_role;

create function supervisor_digest_private.monday_tick(p_now timestamptz default now())
returns void language plpgsql set search_path = ''
as $$
declare
  local_now timestamp := p_now at time zone 'America/Chicago';
  week_start date := local_now::date - 7;
begin
  -- Start with the first full reporting week after rollout.
  if extract(isodow from local_now) <> 1 or local_now::time < time '02:00' or week_start < date '2026-12-07' then
    return;
  end if;
  perform supervisor_digest_private.close_week(week_start);
  if local_now::time < time '08:00' then return; end if;
  perform supervisor_digest_private.prepare_email(week_start,
    (local_now::date + time '08:00') at time zone 'America/Chicago');
  if exists(select 1 from public.supervisor_weekly_digests d where d.week_start=local_now::date-7
      and d.payload is not null and d.sent_at is null and d.attempts < 5 and d.next_attempt_at <= now()) then
    perform net.http_post(
      url := 'https://mrtihimklvztdpwjfvtz.supabase.co/functions/v1/supervisor-weekly-digest',
      headers := jsonb_build_object('Content-Type','application/json','X-Payroll-Worker',
        (select decrypted_secret from vault.decrypted_secrets where name='payroll_worker_token')),
      body := '{}'::jsonb, timeout_milliseconds := 60000);
  end if;
end;
$$;

select cron.schedule('supervisor-weekly-digest-monday','*/5 * * * 1',
  'select supervisor_digest_private.monday_tick();');
