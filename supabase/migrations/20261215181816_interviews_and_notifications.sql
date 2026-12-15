create schema interview_private;
revoke all on schema interview_private from public;

create table public.interviews (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id),
  candidate_name text not null check (length(trim(candidate_name)) between 1 and 120),
  job_role text not null check (job_role in ('csr','driver','manager')),
  interviewer_name text not null check (length(trim(interviewer_name)) between 1 and 120),
  starts_at timestamptz not null,
  status text not null default 'scheduled' check (status in ('scheduled','no_show','completed')),
  hiring_outcome text not null default 'pending' check (hiring_outcome in ('pending','background_sent','hired','not_hired')),
  schedule_revision integer not null default 1,
  guide jsonb not null default '{}' check (jsonb_typeof(guide) = 'object' and octet_length(guide::text) <= 36000),
  completed_at timestamptz,
  updated_at timestamptz not null default clock_timestamp(),
  created_by uuid not null references public.profiles(id)
);
create index interviews_store_date_idx on public.interviews(store_id,starts_at);
create index interviews_date_idx on public.interviews(starts_at);

create table public.interview_history (
  id bigint generated always as identity primary key,
  interview_id uuid not null references public.interviews(id) on delete cascade,
  action text not null check (action in ('scheduled','rescheduled','no_show','completed','outcome')),
  actor_name text not null,
  reason text,
  previous_start timestamptz,
  new_start timestamptz,
  outcome text,
  created_at timestamptz not null default now()
);
create index interview_history_interview_idx on public.interview_history(interview_id,created_at desc);

create table public.interview_email_outbox (
  id uuid primary key default gen_random_uuid(),
  interview_id uuid not null references public.interviews(id) on delete cascade,
  schedule_revision integer not null,
  kind text not null check (kind in ('scheduled','rescheduled','reminder','completed')),
  recipient_id uuid not null references public.profiles(id),
  deliver_at timestamptz not null,
  attempts integer not null default 0,
  sent_at timestamptz,
  cancelled_at timestamptz,
  last_error text,
  unique (interview_id,schedule_revision,kind,recipient_id)
);
create index interview_email_due_idx on public.interview_email_outbox(deliver_at) where sent_at is null and cancelled_at is null;

alter table public.interviews enable row level security;
alter table public.interview_history enable row level security;
alter table public.interview_email_outbox enable row level security;
revoke all on public.interviews, public.interview_history, public.interview_email_outbox from public, anon, authenticated;
grant select on public.interviews, public.interview_history to authenticated;
grant select, update on public.interview_email_outbox to service_role;
grant select on public.interviews to service_role;

create policy interview_read_store on public.interviews for select to authenticated
using (public.current_portal_role() in ('manager','supervisor','admin') and public.can_access_store(store_id));
create policy interview_history_read_store on public.interview_history for select to authenticated
using (exists (select 1 from public.interviews i where i.id = interview_id));

insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values ('interview-notes','interview-notes',false,10485760,array['image/jpeg','image/png','image/webp','application/pdf']);
create policy interview_files_read on storage.objects for select to authenticated
using (bucket_id = 'interview-notes' and exists (
  select 1 from public.interviews i where i.id::text = (storage.foldername(name))[1]
));
create policy interview_files_upload on storage.objects for insert to authenticated
with check (bucket_id = 'interview-notes' and cardinality(storage.foldername(name)) = 1 and exists (
  select 1 from public.interviews i where i.id::text = (storage.foldername(name))[1] and i.status = 'scheduled'
));
create policy interview_files_remove on storage.objects for delete to authenticated
using (bucket_id = 'interview-notes' and owner_id = (select auth.uid())::text and exists (
  select 1 from public.interviews i where i.id::text = (storage.foldername(name))[1] and i.status = 'scheduled'
));

create function interview_private.queue(p_interview public.interviews, p_kind text, p_at timestamptz)
returns void language sql set search_path = '' as $$
  insert into public.interview_email_outbox(interview_id,schedule_revision,kind,recipient_id,deliver_at)
  select p_interview.id,p_interview.schedule_revision,p_kind,p.id,p_at
  from public.profiles p
  where p.active and p.role in ('manager','supervisor') and nullif(trim(p.email),'') is not null
    and (p.store_id = p_interview.store_id or exists (
      select 1 from public.profile_store_assignments a where a.profile_id=p.id and a.store_id=p_interview.store_id
    ))
  on conflict (interview_id,schedule_revision,kind,recipient_id) do nothing
$$;

create function public.interview_action(p_action text, p_id uuid default null, p_data jsonb default '{}')
returns public.interviews language plpgsql security definer set search_path = '' as $$
declare
  actor public.profiles%rowtype;
  item public.interviews%rowtype;
  prior_start timestamptz;
  start_time timestamptz;
  change_reason text := nullif(trim(p_data->>'reason'),'');
  form jsonb := coalesce(p_data->'guide','{}'::jsonb);
  store uuid;
begin
  select * into actor from public.profiles where id=(select auth.uid()) and active and role in ('manager','supervisor','admin');
  if not found then raise sqlstate 'PT403' using message='Interviews are available to store leadership.'; end if;
  if p_action = 'schedule' then
    store := (p_data->>'store_id')::uuid;
    if not public.can_access_store(store) or not exists (
      select 1 from public.stores where id=store and active and store_number ~ '^[0-9]+$'
    ) then raise sqlstate 'PT403' using message='Choose a store assigned to your account.'; end if;
  else
    select * into item from public.interviews where id=p_id for update;
    if not found or not public.can_access_store(item.store_id) then
      raise sqlstate 'PT404' using message='Interview is unavailable.';
    end if;
    if item.updated_at is distinct from (p_data->>'expected_updated_at')::timestamptz then
      raise sqlstate 'PT409' using message='This interview changed on another device. Refresh before saving.';
    end if;
    prior_start := item.starts_at;
  end if;

  if p_action in ('schedule','rescheduled') then
    start_time := (p_data->>'local_start')::timestamp at time zone 'America/Chicago';
    if start_time is null or start_time <= now() then
      raise sqlstate 'PT400' using message='Choose a future interview date and time.';
    end if;
  end if;
  if length(change_reason) > 1000 then raise sqlstate 'PT400' using message='Keep the reason to 1,000 characters.'; end if;

  if p_action='schedule' then
    insert into public.interviews(store_id,candidate_name,interviewer_name,job_role,starts_at,created_by)
    values(store,trim(p_data->>'candidate_name'),trim(p_data->>'interviewer_name'),p_data->>'job_role',start_time,actor.id)
    returning * into item;
    perform interview_private.queue(item,'scheduled',now());
    if start_time > now()+interval '1 hour' then perform interview_private.queue(item,'reminder',start_time-interval '1 hour'); end if;
  elsif p_action='rescheduled' and item.status in ('scheduled','no_show') then
    if change_reason is null or start_time=prior_start then
      raise sqlstate 'PT400' using message='Choose a different interview time and enter a reason.';
    end if;
    update public.interviews set starts_at=start_time,status='scheduled',schedule_revision=schedule_revision+1,
      updated_at=clock_timestamp() where id=p_id returning * into item;
    perform interview_private.queue(item,'rescheduled',now());
    if start_time > now()+interval '1 hour' then perform interview_private.queue(item,'reminder',start_time-interval '1 hour'); end if;
  elsif p_action='no_show' and item.status='scheduled' then
    if item.starts_at>now() then raise sqlstate 'PT409' using message='Mark a no-show after the scheduled start.'; end if;
    update public.interviews set status='no_show',updated_at=clock_timestamp() where id=p_id returning * into item;
  elsif p_action in ('draft','completed') and item.status='scheduled' then
    if jsonb_typeof(form) is distinct from 'object'
      or coalesce(form->>'mode','') not in ('mobile','paper')
      or jsonb_typeof(coalesce(form->'answers','[]'::jsonb)) is distinct from 'array'
      or jsonb_typeof(coalesce(form->'availability','[]'::jsonb)) is distinct from 'array'
    then raise sqlstate 'PT400' using message='Use the interview guide to save responses.'; end if;
    if jsonb_array_length(form->'availability')>7 or jsonb_array_length(form->'answers')>6
      or exists (select 1 from jsonb_array_elements(coalesce(form->'answers','[]') || coalesce(form->'availability','[]')) a(value) where jsonb_typeof(a.value)<>'string')
      or exists (select 1 from jsonb_each(form) f(key,value)
        where f.key in ('hours','other_hours','preferred_shifts','notes','recommendation','next_step','driver_requirements')
          and jsonb_typeof(f.value)<>'string')
    then raise sqlstate 'PT400' using message='Interview responses must be text in the guide fields.'; end if;
    if p_action='completed' and (
      coalesce(form->>'recommendation','') not in ('hire','follow_up','do_not_hire')
      or nullif(trim(form->>'notes'),'') is null
      or form->>'availability_confirmed' is distinct from 'true'
      or not exists (select 1 from jsonb_array_elements_text(form->'availability') a(value) where length(trim(a.value))>0)
      or (item.job_role='manager' and coalesce(form->>'hours','') not in ('25–35','35–40','40+','Other'))
      or (item.job_role<>'manager' and coalesce(form->>'hours','') not in ('Under 15','15–25','25–35','35+'))
      or (form->>'hours'='Other' and nullif(trim(form->>'other_hours'),'') is null)
    ) then raise sqlstate 'PT400' using message='Record preferred hours, confirm availability, add notes, and choose a recommendation.'; end if;
    update public.interviews set guide=form,status=case when p_action='completed' then 'completed' else status end,
      completed_at=case when p_action='completed' then now() else completed_at end,
      updated_at=clock_timestamp() where id=p_id returning * into item;
    if p_action='draft' then return item; end if;
    perform interview_private.queue(item,'completed',now());
  elsif p_action='outcome' and item.status='completed' then
    if coalesce(p_data->>'outcome','') not in ('pending','background_sent','hired','not_hired') then
      raise sqlstate 'PT400' using message='Choose a hiring outcome.';
    end if;
    if p_data->>'outcome'=item.hiring_outcome then return item; end if;
    update public.interviews set hiring_outcome=p_data->>'outcome',updated_at=clock_timestamp()
      where id=p_id returning * into item;
  else raise sqlstate 'PT409' using message='This action is unavailable for the current interview status.';
  end if;

  if p_action in ('rescheduled','no_show','completed') then
    update public.interview_email_outbox set cancelled_at=now()
    where interview_id=item.id and kind in ('scheduled','rescheduled','reminder') and sent_at is null and cancelled_at is null
      and (schedule_revision<>item.schedule_revision or p_action<>'rescheduled');
  end if;
  insert into public.interview_history(interview_id,action,actor_name,reason,previous_start,new_start,outcome)
  values (item.id,case when p_action='schedule' then 'scheduled' else p_action end,actor.full_name,change_reason,
    case when p_action='rescheduled' then prior_start end,case when p_action in ('schedule','rescheduled') then item.starts_at end,
    case when p_action='outcome' then item.hiring_outcome end);
  return item;
end
$$;
revoke all on function public.interview_action(text,uuid,jsonb) from public, anon, authenticated;
grant execute on function public.interview_action(text,uuid,jsonb) to authenticated;

create function public.claim_interview_email()
returns table(id uuid, interview_id uuid, schedule_revision integer, kind text, recipient text, starts_at timestamptz, store_name text, job_role text, attempts integer)
language sql set search_path = '' as $$
  with ready as (
    select q.id,p.email,i.starts_at,s.name,i.job_role
    from public.interview_email_outbox q join public.interviews i on i.id=q.interview_id
    join public.stores s on s.id=i.store_id join public.profiles p on p.id=q.recipient_id
    where q.sent_at is null and q.cancelled_at is null and q.attempts<5 and q.deliver_at<=now()
      and q.schedule_revision=i.schedule_revision
      and (case when q.kind='completed' then i.status='completed' and i.completed_at>now()-interval '1 day'
        else i.status='scheduled' and i.starts_at>now() end)
      and p.active and p.role in ('manager','supervisor') and nullif(trim(p.email),'') is not null
      and (p.store_id=i.store_id or exists (select 1 from public.profile_store_assignments a where a.profile_id=p.id and a.store_id=i.store_id))
    order by q.deliver_at,q.id limit 10 for update of q skip locked
  )
  update public.interview_email_outbox q set attempts=q.attempts+1,deliver_at=now()+interval '5 minutes'
  from ready r where q.id=r.id
  returning q.id,q.interview_id,q.schedule_revision,q.kind,r.email,r.starts_at,r.name,r.job_role,q.attempts
$$;
revoke all on function public.claim_interview_email() from public, anon, authenticated;
grant execute on function public.claim_interview_email() to service_role;

create function interview_private.tick()
returns void language plpgsql set search_path = '' as $$
begin
  update public.interview_email_outbox q set cancelled_at=now()
  from public.interviews i where i.id=q.interview_id and q.sent_at is null and q.cancelled_at is null
    and (q.schedule_revision<>i.schedule_revision or
      (q.kind='completed' and i.completed_at<=now()-interval '1 day') or (q.kind<>'completed' and i.starts_at<=now()));
  if not exists(select 1 from public.interview_email_outbox where sent_at is null and cancelled_at is null and attempts<5 and deliver_at<=now()) then return; end if;
  perform net.http_post(url:='https://mrtihimklvztdpwjfvtz.supabase.co/functions/v1/interview-notifications',
    headers:=jsonb_build_object('Content-Type','application/json','X-Payroll-Worker',
      (select decrypted_secret from vault.decrypted_secrets where name='payroll_worker_token')),
    body:='{}'::jsonb,timeout_milliseconds:=60000);
end
$$;
select cron.schedule('interview-notifications','* * * * *','select interview_private.tick();');
