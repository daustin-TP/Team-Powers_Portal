create table public.leadership_promotions (
  id uuid primary key default gen_random_uuid(),
  employee_name text not null check (length(trim(employee_name)) between 1 and 160),
  member_id uuid references public.labor_team_members(id) on delete set null,
  person_profile_id uuid references public.profiles(id) on delete set null,
  store_id uuid references public.stores(id),
  promoted_role text not null check (promoted_role in ('am','gm','area_supervisor')),
  effective_date date not null,
  followup_days smallint not null check (followup_days in (60,90)),
  due_date date generated always as (effective_date + followup_days::integer) stored,
  reviewer_id uuid not null references public.profiles(id),
  promotion_notes text not null default '' check (length(promotion_notes) <= 2000),
  review_date date,
  outcome text not null default '' check (length(outcome) <= 2000),
  completed_at timestamptz,
  completed_by uuid references public.profiles(id),
  created_by uuid not null default auth.uid() references public.profiles(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version integer not null default 1,
  check ((promoted_role = 'area_supervisor') = (store_id is null)),
  check (member_id is null or store_id is not null),
  check (person_profile_id is null or (store_id is null and person_profile_id <> reviewer_id)),
  check (review_date is null or review_date >= effective_date),
  check ((completed_at is null and completed_by is null and review_date is null and outcome = '')
    or (completed_at is not null and completed_by is not null and review_date is not null and length(trim(outcome)) > 0))
);
create unique index leadership_promotion_identity_idx
on public.leadership_promotions (lower(regexp_replace(trim(employee_name),'\s+',' ','g')),
  coalesce(store_id,'00000000-0000-0000-0000-000000000000'::uuid), promoted_role,effective_date);
create index leadership_promotion_due_idx on public.leadership_promotions(due_date) where completed_at is null;
create index leadership_promotion_reviewer_idx on public.leadership_promotions(reviewer_id);

create table public.leadership_promotion_notifications (
  promotion_id uuid not null references public.leadership_promotions(id),
  reviewer_id uuid not null references public.profiles(id),
  due_date date not null,
  event text not null check (event in ('upcoming','due')),
  attempts integer not null default 0,
  leased_until timestamptz,
  sent_at timestamptz,
  last_error text,
  primary key (promotion_id,reviewer_id,due_date,event)
);

alter table public.leadership_promotions enable row level security;
alter table public.leadership_promotion_notifications enable row level security;
revoke all on public.leadership_promotions, public.leadership_promotion_notifications from anon,authenticated;
grant select on public.leadership_promotions to authenticated,service_role;
grant insert (employee_name,member_id,person_profile_id,store_id,promoted_role,effective_date,followup_days,reviewer_id,promotion_notes)
  on public.leadership_promotions to authenticated;
grant update (employee_name,member_id,person_profile_id,store_id,promoted_role,effective_date,followup_days,reviewer_id,promotion_notes,review_date,outcome)
  on public.leadership_promotions to authenticated;
grant select,insert,update on public.leadership_promotion_notifications to service_role;

create policy "Leadership read assigned promotion follow-ups" on public.leadership_promotions for select to authenticated
using ((select public.current_portal_role())='admin' or
  ((select public.current_portal_role())='supervisor' and reviewer_id=(select auth.uid()) and store_id is not null and public.can_access_store(store_id)));
create policy "Admins record leadership promotions" on public.leadership_promotions for insert to authenticated
with check ((select public.current_portal_role())='admin' and created_by=(select auth.uid()));
create policy "Leadership update assigned promotion follow-ups" on public.leadership_promotions for update to authenticated
using ((select public.current_portal_role())='admin' or
  ((select public.current_portal_role())='supervisor' and reviewer_id=(select auth.uid()) and store_id is not null and public.can_access_store(store_id)))
with check ((select public.current_portal_role())='admin' or
  ((select public.current_portal_role())='supervisor' and reviewer_id=(select auth.uid()) and store_id is not null and public.can_access_store(store_id)));

create function public.guard_leadership_promotion() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare portal_role text := public.current_portal_role();
declare reviewer public.profiles%rowtype;
declare subject_name text;
declare verify_assignment boolean := true;
begin
  if auth.uid() is null or portal_role is null or portal_role not in ('admin','supervisor') then
    raise exception 'Leadership promotion access is required.';
  end if;
  if tg_op='UPDATE' then
    if old.completed_at is not null then raise exception 'This completed review is locked.'; end if;
    verify_assignment := row(new.reviewer_id,new.store_id,new.person_profile_id,new.member_id)
      is distinct from row(old.reviewer_id,old.store_id,old.person_profile_id,old.member_id);
    if portal_role<>'admin' and
      row(new.employee_name,new.member_id,new.person_profile_id,new.store_id,new.promoted_role,new.effective_date,new.followup_days,new.reviewer_id,new.promotion_notes)
      is distinct from
      row(old.employee_name,old.member_id,old.person_profile_id,old.store_id,old.promoted_role,old.effective_date,old.followup_days,old.reviewer_id,old.promotion_notes) then
      raise exception 'Only administrators can change promotion details.';
    end if;
    new.version := old.version+1;
  end if;
  if verify_assignment then
    if new.store_id is not null and not exists (
      select 1 from public.stores s where s.id=new.store_id and s.active and lower(trim(s.name))<>'all stores'
    ) then raise exception 'Choose an active store.'; end if;
    select * into reviewer from public.profiles where id=new.reviewer_id and active and role in ('admin','supervisor') and trim(coalesce(email,''))<>'';
    if reviewer.id is null or (reviewer.role='supervisor' and (new.store_id is null or not (
      coalesce(reviewer.store_id=new.store_id,false) or exists (select 1 from public.profile_store_assignments a where a.profile_id=reviewer.id and a.store_id=new.store_id)
    ))) then raise exception 'Choose a reviewer with access to this location.'; end if;
    if new.member_id is not null then
      select m.display_name into subject_name from public.labor_team_members m where m.id=new.member_id and m.store_id=new.store_id;
      if subject_name is null then raise exception 'The team member must belong to the selected store.'; end if;
      new.employee_name := subject_name;
    elsif new.person_profile_id is not null then
      select p.full_name into subject_name from public.profiles p where p.id=new.person_profile_id and p.role in ('manager','supervisor');
      if subject_name is null then raise exception 'Choose a manager or Area Supervisor from Team Access.'; end if;
      new.employee_name := subject_name;
    end if;
  end if;
  new.employee_name := trim(new.employee_name);
  new.outcome := trim(new.outcome);
  new.updated_at := now();
  if new.review_date is not null then
    if new.review_date > (now() at time zone 'America/Chicago')::date or new.outcome='' then
      raise exception 'Enter a review date on or before today and a review outcome.';
    end if;
    new.completed_at := now();
    new.completed_by := auth.uid();
  end if;
  return new;
end;
$$;
create trigger guard_leadership_promotion before insert or update on public.leadership_promotions
for each row execute function public.guard_leadership_promotion();

create function public.leadership_payroll_promotions()
returns table(employee_name text,member_id uuid,store_id uuid,promoted_role text,effective_date text)
language sql stable security definer set search_path = '' as $$
  with items as (
    select trim(entry->>'employee') as name, entry->>'employee_id' as roster_id, s.store_id, entry->>'effective_date' as date_text,
      case regexp_replace(lower(coalesce(entry->>'new_position','')),'[^a-z]','','g')
        when 'am' then 'am' when 'assistantmanager' then 'am'
        when 'gm' then 'gm' when 'generalmanager' then 'gm' end as leadership_role
    from public.payroll_submissions s cross join lateral jsonb_array_elements(s.entries) entry
    where auth.uid() is not null and (select public.current_portal_role())='admin'
      and s.status='approved' and entry->>'type'='Position Change / Promotion'
  )
  select distinct i.name,m.id,i.store_id,i.leadership_role,i.date_text
  from items i
  left join public.labor_team_members m on m.id::text=i.roster_id and m.store_id=i.store_id
  join public.stores s on s.id=i.store_id and s.active and lower(trim(s.name))<>'all stores'
  where i.name<>'' and i.leadership_role is not null and i.date_text ~ '^\d{4}-\d{2}-\d{2}$'
  order by i.date_text desc limit 100;
$$;
revoke all on function public.leadership_payroll_promotions() from public,anon;
grant execute on function public.leadership_payroll_promotions() to authenticated;

create function public.claim_leadership_promotion_reminders(as_of date)
returns table(promotion_id uuid,reviewer_id uuid,due_date date,event text,attempt integer,
  employee_name text,promoted_role text,reviewer_name text,email text,store_name text)
language sql security invoker set search_path = '' as $$
  with eligible as (
    select p.id,p.reviewer_id,p.due_date,case when p.due_date<=as_of then 'due' else 'upcoming' end as event,
      p.employee_name,p.promoted_role,r.full_name,r.email,s.name
    from public.leadership_promotions p
    join public.profiles r on r.id=p.reviewer_id and r.active and trim(coalesce(r.email,''))<>''
    left join public.stores s on s.id=p.store_id
    where p.completed_at is null and p.due_date<=as_of+14 and (
      r.role='admin' or (r.role='supervisor' and p.store_id is not null and (
        r.store_id=p.store_id or exists (select 1 from public.profile_store_assignments a where a.profile_id=r.id and a.store_id=p.store_id)
      ))
    )
  ), claims_to_make as (
    select e.* from eligible e left join public.leadership_promotion_notifications n
      on (n.promotion_id,n.reviewer_id,n.due_date,n.event)=(e.id,e.reviewer_id,e.due_date,e.event)
    where n.sent_at is null and coalesce(n.attempts,0)<5 and (n.leased_until is null or n.leased_until<now())
    order by e.due_date,e.id limit 50
  ), claims as (
    insert into public.leadership_promotion_notifications as n(promotion_id,reviewer_id,due_date,event,attempts,leased_until)
    select c.id,c.reviewer_id,c.due_date,c.event,1,now()+interval '10 minutes' from claims_to_make c
    on conflict (promotion_id,reviewer_id,due_date,event) do update
      set attempts=n.attempts+1,leased_until=now()+interval '10 minutes'
      where n.sent_at is null and n.attempts<5 and (n.leased_until is null or n.leased_until<now())
    returning n.promotion_id,n.reviewer_id,n.due_date,n.event,n.attempts
  )
  select c.promotion_id,c.reviewer_id,c.due_date,c.event,c.attempts,e.employee_name,e.promoted_role,e.full_name,e.email,e.name
  from claims c join claims_to_make e
    on (c.promotion_id,c.reviewer_id,c.due_date,c.event)=(e.id,e.reviewer_id,e.due_date,e.event);
$$;
revoke all on function public.claim_leadership_promotion_reminders(date) from public,anon,authenticated;
grant execute on function public.claim_leadership_promotion_reminders(date) to service_role;
