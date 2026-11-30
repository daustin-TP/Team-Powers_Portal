create table public.supervisor_visit_email_outbox (
  id uuid primary key default gen_random_uuid(),
  visit_id uuid not null references public.supervisor_visit_logs(id),
  recipient text not null,
  manager_copy boolean not null,
  status text not null default 'queued' check (status in ('queued','sending','sent','failed','cancelled')),
  attempts integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  sent_at timestamptz,
  provider_id text,
  last_error text,
  unique (visit_id, recipient)
);

alter table public.supervisor_visit_email_outbox enable row level security;
revoke all on public.supervisor_visit_email_outbox from public, anon, authenticated;
grant select, insert, update on public.supervisor_visit_email_outbox to service_role;
create index supervisor_visit_email_due_idx on public.supervisor_visit_email_outbox (next_attempt_at)
  where status in ('queued', 'sending');

-- Used both when queueing and immediately before a manager copy is delivered.
create function public.visit_email_store_managers(target_store uuid)
returns table (email text)
language sql stable security invoker set search_path = ''
as $$
  select distinct lower(btrim(p.email))
  from public.profiles p
  where p.active and p.role = 'manager' and btrim(p.email) ~ '^[^@[:space:]]+@[^@[:space:]]+$'
    and (p.store_id = target_store or exists (
      select 1 from public.profile_store_assignments sa
      where sa.profile_id = p.id and sa.store_id = target_store
    ));
$$;
revoke all on function public.visit_email_store_managers(uuid) from public, anon, authenticated;
grant execute on function public.visit_email_store_managers(uuid) to service_role;

create function public.queue_supervisor_visit_email()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' and old.status = 'submitted' then return new; end if;
  if (select role from public.profiles where id = new.supervisor_id and active) = 'supervisor'
    and not exists (
      select 1 from public.profiles p where p.id = new.supervisor_id and p.store_id = new.store_id
      union all
      select 1 from public.profile_store_assignments a where a.profile_id = new.supervisor_id and a.store_id = new.store_id
    ) then
    raise exception 'Choose an assigned store before submitting this visit';
  end if;
  insert into public.supervisor_visit_email_outbox (visit_id, recipient, manager_copy)
  select new.id, recipient, bool_and(manager_copy)
  from (
    values ('btramont@powerspizza.com', false), ('daustin@powerspizza.com', false)
    union all
    select lower(btrim(p.email)), false from public.profiles p where p.id = new.supervisor_id and p.active
    union all
    select m.email, true from public.visit_email_store_managers(new.store_id) m
  ) candidates(recipient, manager_copy)
  where recipient ~ '^[^@[:space:]]+@[^@[:space:]]+$'
  group by recipient
  on conflict (visit_id, recipient) do nothing;
  return new;
end $$;
revoke all on function public.queue_supervisor_visit_email() from public, anon, authenticated;
create trigger queue_supervisor_visit_email
after insert or update of status on public.supervisor_visit_logs
for each row when (new.status = 'submitted') execute function public.queue_supervisor_visit_email();

create function public.claim_supervisor_visit_emails()
returns setof public.supervisor_visit_email_outbox
language sql security invoker set search_path = ''
as $$
  with expired as (
    update public.supervisor_visit_email_outbox
    set status = 'failed', last_error = 'Maximum delivery attempts reached.'
    where status = 'sending' and next_attempt_at <= now() and attempts >= 5
  ), claim as (
    select id from public.supervisor_visit_email_outbox
    where status in ('queued','sending') and next_attempt_at <= now() and attempts < 5
    order by next_attempt_at, id
    limit 6 for update skip locked
  )
  update public.supervisor_visit_email_outbox mail
  set status = 'sending', attempts = attempts + 1, next_attempt_at = now() + interval '10 minutes'
  from claim where mail.id = claim.id returning mail.*;
$$;
revoke all on function public.claim_supervisor_visit_emails() from public, anon, authenticated;
grant execute on function public.claim_supervisor_visit_emails() to service_role;

select cron.schedule('supervisor-visit-email-every-minute', '* * * * *', $job$
  select net.http_post(
    url := 'https://mrtihimklvztdpwjfvtz.supabase.co/functions/v1/supervisor-visit-email',
    headers := jsonb_build_object('Content-Type','application/json','X-Payroll-Worker',(select decrypted_secret from vault.decrypted_secrets where name='payroll_worker_token')),
    body := '{}'::jsonb, timeout_milliseconds := 60000);
$job$);
