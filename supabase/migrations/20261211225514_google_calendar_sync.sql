alter table public.labor_scheduling_events
  add column google_calendar_sync boolean not null default false;
alter table public.supervisor_visit_schedules
  add column google_calendar_sync boolean not null default true;
update public.labor_scheduling_events set google_calendar_sync=true
  where scope='company' and audience='everyone' and status='active';

create schema calendar_sync_private;
revoke all on schema calendar_sync_private from public,anon,authenticated;
grant usage on schema calendar_sync_private to service_role;

create table calendar_sync_private.connections (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null references public.profiles(id),
  scope text not null check(scope in ('company','visits')),
  google_subject text not null,
  encrypted_refresh_token text not null,
  calendar_id text,
  sync_from date not null default (timezone('America/Chicago',now())::date),
  next_sync timestamptz not null default now(),
  lease uuid,
  leased_until timestamptz,
  last_synced_at timestamptz,
  error text,
  disconnecting boolean not null default false,
  unique (scope, profile_id)
);
create unique index calendar_sync_one_company on calendar_sync_private.connections(scope) where scope='company';
create table calendar_sync_private.oauth_states (
  state_hash text primary key,
  profile_id uuid not null references public.profiles(id),
  scope text not null check(scope in ('company','visits')),
  verifier text not null,
  expires_at timestamptz not null default now()+interval '10 minutes'
);
alter table calendar_sync_private.connections enable row level security;
alter table calendar_sync_private.oauth_states enable row level security;
grant select, insert, update, delete on all tables in schema calendar_sync_private to service_role;

create function public.google_calendar_system(p_action text,p_data jsonb default '{}')
returns jsonb language plpgsql security invoker set search_path='' as $$
declare
  actor uuid := (p_data->>'profile_id')::uuid;
  target uuid := (p_data->>'id')::uuid;
  target_scope text := p_data->>'scope';
  profile public.profiles;
  conn calendar_sync_private.connections;
  oauth calendar_sync_private.oauth_states;
  events jsonb;
begin
  if p_action in ('status','begin','connect','disconnect') then
    select * into profile from public.profiles p where p.id=actor and p.active;
    if profile.id is null or not coalesce((profile.role='admin' and target_scope='company') or
      (profile.role='supervisor' and target_scope='visits'),false) then
      raise sqlstate '42501' using message='Calendar sync is available to admins and Area Supervisors.';
    end if;
    select * into conn from calendar_sync_private.connections c
    where c.scope=target_scope and (c.scope='company' or c.profile_id=actor);
    if p_action='status' then
      return jsonb_build_object('scope',target_scope,'connected',conn.id is not null,
        'can_manage',conn.id is null or conn.profile_id=actor,'last_synced_at',conn.last_synced_at,
        'error',conn.error,'disconnecting',coalesce(conn.disconnecting,false),'ready',conn.calendar_id is not null);
    end if;
    if conn.id is not null and conn.profile_id<>actor then
      raise sqlstate '42501' using message='The admin who connected the company calendar manages this connection.';
    end if;
    if p_action='disconnect' then
      update calendar_sync_private.connections set disconnecting=true,next_sync=now(),error=null where id=conn.id;
    elsif p_action='begin' then
      delete from calendar_sync_private.oauth_states where expires_at<=now();
      insert into calendar_sync_private.oauth_states(state_hash,profile_id,scope,verifier)
        values(p_data->>'state_hash',actor,target_scope,p_data->>'verifier');
    else
      if conn.id is not null and conn.google_subject is distinct from p_data->>'google_subject' then
        raise sqlstate 'PT409' using message='Reconnect with the same Google account.';
      end if;
      insert into calendar_sync_private.connections(scope,profile_id,google_subject,encrypted_refresh_token)
        values(target_scope,actor,p_data->>'google_subject',p_data->>'encrypted_refresh_token')
      on conflict(scope,profile_id) do update set encrypted_refresh_token=excluded.encrypted_refresh_token,
        next_sync=now(),error=null,disconnecting=false;
    end if;
    return '{}';
  elsif p_action='consume' then
    delete from calendar_sync_private.oauth_states where state_hash=p_data->>'state_hash' and expires_at>now()
      returning * into oauth;
    return to_jsonb(oauth);
  elsif p_action='claim' then
    update calendar_sync_private.connections c
      set lease=gen_random_uuid(), leased_until=now()+interval '4 minutes'
      where c.id=(select q.id from calendar_sync_private.connections q
        where q.next_sync<=now() and (q.leased_until is null or q.leased_until<=now())
        order by q.next_sync,q.id limit 1 for update skip locked)
      returning * into conn;
    if conn.id is null then return null; end if;
    if not exists (select 1 from public.profiles p where p.id=conn.profile_id and p.active
       and (p.role='admin' and conn.scope='company' or p.role='supervisor' and conn.scope='visits')) then
      conn.disconnecting:=true;
    end if;
    if conn.disconnecting then
      events:='[]';
    elsif conn.scope='company' then
      select coalesce(jsonb_agg(jsonb_build_object('id',e.id,'title',e.name,'store',s.name,'start_date',e.start_date,
        'end_date',e.end_date,'start_time',e.start_time,'end_time',e.end_time,'all_day',e.all_day,'annual',e.recurrence='annual')),'[]')
      into events from public.labor_scheduling_events e left join public.stores s on s.id=e.store_id
      where e.status='active' and e.audience='everyone' and e.google_calendar_sync
        and (e.scope='company' or (e.scope='store' and s.active))
        and (e.end_date>=conn.sync_from or e.recurrence='annual');
    else
      select coalesce(jsonb_agg(jsonb_build_object('id',v.id,'title',v.purpose,'store',s.name,'start_date',v.visit_date,
        'end_date',v.visit_date,'start_time',v.start_time,'end_time',v.end_time,'all_day',false,'annual',false)),'[]')
      into events from public.supervisor_visit_schedules v left join public.stores s on s.id=v.store_id
      where v.supervisor_id=conn.profile_id and v.status in ('tentative','confirmed') and v.google_calendar_sync
        and v.visit_date>=conn.sync_from;
    end if;
    return to_jsonb(conn)||jsonb_build_object('events',events);
  elsif p_action in ('save_calendar','finish') then
    select * into conn from calendar_sync_private.connections where id=target and lease=(p_data->>'lease')::uuid for update;
    if conn.id is null then return 'false'; end if;
    if p_action='save_calendar' then
      update calendar_sync_private.connections set calendar_id=p_data->>'calendar_id' where id=target;
    elsif coalesce((p_data->>'disconnect')::boolean,false) and p_data->>'error' is null then
      delete from calendar_sync_private.connections where id=target;
    else
      update calendar_sync_private.connections set lease=null,leased_until=null,
        next_sync=now()+case when p_data->>'error' is null then interval '5 minutes' else interval '10 minutes' end,
        last_synced_at=case when p_data->>'error' is null then now() else last_synced_at end,
        error=p_data->>'error' where id=target;
    end if;
    return 'true';
  end if;
  raise sqlstate 'PT400' using message='Unknown calendar action.';
end;
$$;
revoke all on function public.google_calendar_system(text,jsonb) from public,anon,authenticated;
grant execute on function public.google_calendar_system(text,jsonb) to service_role;

select cron.schedule('dash-google-calendar-sync','* * * * *',$job$
  select net.http_post(
    url := 'https://mrtihimklvztdpwjfvtz.supabase.co/functions/v1/google-calendar',
    headers := jsonb_build_object('Content-Type','application/json','X-Payroll-Worker',
      (select decrypted_secret from vault.decrypted_secrets where name='payroll_worker_token')),
    body := '{"action":"worker"}'::jsonb, timeout_milliseconds := 55000);
$job$);
