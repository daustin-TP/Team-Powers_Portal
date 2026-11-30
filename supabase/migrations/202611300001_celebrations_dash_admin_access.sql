create or replace function celebrations_private.approver()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.profiles
    where id = (select auth.uid())
      and active
      and role = 'admin'
  );
$$;

comment on function celebrations_private.approver() is
  'Authorizes the signed-in user using the active DASH Admin role.';
