-- The auth-user creation trigger runs only once. Provision a later staff
-- invitation on verified Google sign-in without overwriting existing access.
-- Both acceptance paths lock the invite before checking or creating access.
create or replace function public.portal_current_profile()
returns table (
  id uuid, email text, full_name text, role public.portal_role,
  location text, active boolean, store_id uuid, permissions text[]
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  caller uuid := auth.uid();
  claims jsonb := auth.jwt();
begin
  if caller is null then return; end if;
  if not exists (select 1 from public.profiles p where p.id = caller)
    and exists (
      select 1 from jsonb_array_elements(coalesce(claims->'amr','[]'::jsonb)) method
      where method->>'method' = 'oauth'
    )
  then
    insert into public.profiles (id,email,full_name,role,location,active,store_id)
    select u.id,lower(u.email),i.full_name,i.role,i.location,true,i.store_id
    from auth.users u
    join public.invited_employees i on lower(i.email)=lower(u.email) and i.active
    where u.id=caller
      and lower(u.email)=lower(claims->>'email')
      and u.email_confirmed_at is not null
      and exists (
        select 1 from auth.identities identity_row
        where identity_row.user_id=u.id and identity_row.provider='google'
          and lower(identity_row.identity_data->>'email')=lower(u.email)
          and identity_row.identity_data->>'email_verified'='true'
      )
      and (select count(*) from public.invited_employees other
           where lower(other.email)=lower(u.email) and other.active)=1
    for share of i
    on conflict do nothing;
  end if;

  return query
    select p.id,p.email,p.full_name,p.role,p.location,p.active,p.store_id,
      coalesce(array_agg(distinct pp.permission) filter (where pp.permission is not null),array[]::text[])
    from public.profiles p
    left join public.profile_permissions pp on pp.profile_id=p.id
    where p.id=caller and p.active
    group by p.id,p.email,p.full_name,p.role,p.location,p.active,p.store_id;
end;
$$;

create function public.remove_pending_manager_invite(invite_id uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  invitation public.invited_employees%rowtype;
begin
  if not exists(select 1 from public.profiles p where p.id=actor and p.active and p.role='admin') then
    raise sqlstate 'PT403' using message='Only administrators can remove manager invitations.';
  end if;

  select * into invitation from public.invited_employees where id=invite_id for update;
  if not found then return false; end if;
  if not invitation.active or invitation.role<>'manager' then
    raise sqlstate 'PT409' using message='This is no longer a pending Manager invitation.';
  end if;
  if exists (select 1 from public.profiles p where lower(p.email)=lower(invitation.email)) then
    raise sqlstate 'PT409' using message='This invite already has a staff profile. Refresh Team Access to manage the account.';
  end if;

  delete from public.invited_employees where id=invite_id;
  insert into public.audit_events(actor_id,action,resource_type,resource_id,metadata)
  values(actor,'pending_manager_invite_removed','invited_employee',invite_id::text,
    jsonb_build_object('email',invitation.email,'store_id',invitation.store_id));
  return true;
end;
$$;
revoke all on function public.remove_pending_manager_invite(uuid) from public, anon, authenticated;
grant execute on function public.remove_pending_manager_invite(uuid) to authenticated;
revoke delete on public.invited_employees from authenticated;
revoke all on function public.portal_current_profile() from public, anon;
grant execute on function public.portal_current_profile() to authenticated, service_role;
comment on function public.portal_current_profile() is
  'Returns the caller’s active profile and permissions and activates a later staff invite on verified Google sign-in.';

create or replace function public.activate_invited_profile()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  -- Creation by the employee email-link endpoint never grants staff access.
  if new.raw_user_meta_data->>'dash_team_member' = 'true' then return new; end if;
  insert into public.profiles(id,email,full_name,role,location,store_id,active)
  select new.id,lower(new.email),i.full_name,i.role,i.location,i.store_id,true
  from public.invited_employees i
  where lower(i.email)=lower(new.email) and i.active
  for share of i
  on conflict (id) do nothing;
  return new;
end;
$$;
