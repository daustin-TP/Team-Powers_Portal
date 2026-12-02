create or replace function public.claim_leadership_promotion_reminders(as_of date)
returns table(promotion_id uuid,reviewer_id uuid,due_date date,event text,attempt integer,
  employee_name text,promoted_role text,reviewer_name text,email text,store_name text)
language sql security invoker set search_path = '' as $$
  with eligible as (
    select p.id,r.id as reviewer_id,p.due_date,case when p.due_date<=as_of then 'due' else 'upcoming' end as event,
      p.employee_name,p.promoted_role,r.full_name,r.email,s.name
    from public.leadership_promotions p
    join lateral (
      select profile.id,profile.full_name,profile.email from public.profiles profile
      where profile.id in (p.reviewer_id,p.created_by) and profile.active and profile.role='admin'
        and trim(coalesce(profile.email,''))<>''
      order by (profile.id=p.reviewer_id) desc limit 1
    ) r on true
    left join public.stores s on s.id=p.store_id
    where p.completed_at is null and p.due_date<=as_of+14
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
