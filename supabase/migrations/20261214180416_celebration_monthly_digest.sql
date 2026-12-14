create schema celebration_digest_private;
revoke all on schema celebration_digest_private from public;
grant usage on schema celebration_digest_private to service_role;

create table public.celebration_monthly_digests (
  month_start date not null,
  profile_id uuid not null references public.profiles(id) on delete cascade,
  recipient text not null,
  recipient_role public.portal_role not null,
  deliver_on date not null,
  milestones jsonb not null,
  attempts integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  sent_at timestamptz,
  provider_id text,
  last_error text,
  primary key (month_start, profile_id)
);
alter table public.celebration_monthly_digests enable row level security;
revoke all on table public.celebration_monthly_digests from public, anon, authenticated;
grant select, update on table public.celebration_monthly_digests to service_role;

create function celebration_digest_private.deliver_on(p_month date)
returns date language sql immutable set search_path = '' as $$
  select p_month - 1 - (extract(isodow from (p_month - 1))::integer - 1)
$$;

create function celebration_digest_private.recipient_stores()
returns table(profile_id uuid, store_id uuid) language sql stable set search_path = '' as $$
  with stores as (
    select id from public.stores where active and store_number ~ '^[0-9]+$'
  ), profiles as (
    select p.*, regexp_replace(lower(p.full_name),'[^a-z0-9]','','g') as match_name
    from public.profiles p
    where p.active and p.role in ('admin','supervisor','manager') and nullif(trim(p.email),'') is not null
  ), scoped as (
    select p.id as profile_id, s.id as store_id
    from profiles p cross join stores s
    where p.role = 'admin' or p.store_id = s.id or exists (
      select 1 from public.profile_store_assignments a where a.profile_id = p.id and a.store_id = s.id
    )
  ), gm_candidates as (
    select distinct c.profile_id, c.store_id
    from scoped c join profiles p on p.id = c.profile_id
    join public.labor_team_members g on g.store_id = c.store_id and g.active and g.management_level = 'General Manager'
    where p.role = 'manager' and (
      g.profile_id = p.id
      or lower(trim(g.access_email)) = lower(trim(p.email))
      or (p.match_name <> '' and p.match_name = regexp_replace(lower(
        case when strpos(g.display_name, ',') > 0 then split_part(g.display_name, ',', 2) || ' ' || split_part(g.display_name, ',', 1)
        else g.display_name end
      ),'[^a-z0-9]','','g'))
    )
  ), confirmed_gms as (
    select c.profile_id, c.store_id
    from gm_candidates c where (select count(*) from gm_candidates a where a.store_id = c.store_id) = 1
  )
  select c.profile_id, c.store_id
  from scoped c join profiles p on p.id = c.profile_id where p.role <> 'manager'
  union all select g.profile_id, g.store_id from confirmed_gms g
$$;

create function celebration_digest_private.prepare(p_month date)
returns void language sql set search_path = '' as $$
  with scope as materialized (
    select rs.profile_id, rs.store_id from celebration_digest_private.recipient_stores() rs
  ), milestones as materialized (
    select s.id as store_id, s.name as store,
      coalesce(nullif(trim(d.preferred_name),''),m.display_name) as person,
      v.kind, extract(day from v.occurred)::integer as day_number,
      case when v.kind = 'Anniversary' then extract(year from p_month)::integer - extract(year from v.occurred)::integer end as years
    from public.labor_team_members m
    join public.team_member_private_details d on d.member_id = m.id and d.store_id = m.store_id
    join public.stores s on s.id = m.store_id
    cross join lateral (values ('Birthday', d.birth_date), ('Anniversary', coalesce(d.rehire_date,d.hire_date))) v(kind,occurred)
    where m.active and s.active and s.store_number ~ '^[0-9]+$'
      and extract(month from v.occurred) = extract(month from p_month)
      and extract(day from v.occurred) <= extract(day from (p_month + interval '1 month - 1 day'))
      and (v.kind = 'Birthday' or extract(year from v.occurred) < extract(year from p_month))
  )
  insert into public.celebration_monthly_digests(month_start,profile_id,recipient,recipient_role,deliver_on,milestones)
  select p_month,p.id,lower(trim(p.email)),p.role,celebration_digest_private.deliver_on(p_month),
    coalesce((
      select jsonb_agg(jsonb_build_object('store_id',m.store_id,'store',m.store,'person',m.person,'kind',m.kind,'day',m.day_number,'years',m.years)
        order by m.day_number, m.store, m.person, m.kind)
      from milestones m join scope c on c.store_id = m.store_id and c.profile_id = p.id
    ),'[]'::jsonb)
  from public.profiles p
  where p.active and nullif(trim(p.email),'') is not null
    and (p.role in ('admin','supervisor') or (p.role = 'manager' and exists(select 1 from scope c where c.profile_id = p.id)))
  on conflict (month_start,profile_id) do nothing
$$;

create function public.claim_celebration_monthly_digest()
returns setof public.celebration_monthly_digests language sql set search_path = '' as $$
  with due as (
    select d.month_start,d.profile_id
    from public.celebration_monthly_digests d join public.profiles p on p.id = d.profile_id
    where d.deliver_on = (now() at time zone 'America/Chicago')::date
      and d.sent_at is null and d.attempts < 5 and d.next_attempt_at <= now()
      and p.active and lower(trim(p.email)) = d.recipient and p.role = d.recipient_role
      and not exists (
        select 1 from jsonb_array_elements(d.milestones) m
        where not exists (select 1 from celebration_digest_private.recipient_stores() c
          where c.profile_id = d.profile_id and c.store_id = (m->>'store_id')::uuid)
      )
    order by d.attempts,d.profile_id limit 1 for update of d skip locked
  )
  update public.celebration_monthly_digests d set attempts = d.attempts + 1, next_attempt_at = now() + interval '10 minutes'
  from due where d.month_start = due.month_start and d.profile_id = due.profile_id returning d.*
$$;
revoke all on function public.claim_celebration_monthly_digest() from public, anon, authenticated;
grant execute on function public.claim_celebration_monthly_digest() to service_role;

create function celebration_digest_private.tick(p_now timestamptz default now())
returns void language plpgsql set search_path = '' as $$
declare
  local_now timestamp := p_now at time zone 'America/Chicago';
  next_month date := (date_trunc('month',local_now) + interval '1 month')::date;
begin
  if local_now::date <> celebration_digest_private.deliver_on(next_month) or local_now::time < time '08:00' then return; end if;
  perform celebration_digest_private.prepare(next_month);
  if exists (select 1 from public.celebration_monthly_digests
    where month_start = next_month and sent_at is null and attempts < 5 and next_attempt_at <= now()) then
    perform net.http_post(
      url := 'https://mrtihimklvztdpwjfvtz.supabase.co/functions/v1/celebration-monthly-digest',
      headers := jsonb_build_object('Content-Type','application/json','X-Payroll-Worker',
        (select decrypted_secret from vault.decrypted_secrets where name = 'payroll_worker_token')),
      body := '{}'::jsonb, timeout_milliseconds := 60000
    );
  end if;
end;
$$;

select cron.schedule('celebration-monthly-digest','*/5 * * * 1',
  'select celebration_digest_private.tick();');
