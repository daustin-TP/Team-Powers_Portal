alter table public.kpi_period_actions add column outcome_recorded_at timestamptz;

create or replace function public.guard_kpi_period_action() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if new.schedule_id is not null and not exists (
    select 1 from public.supervisor_visit_schedules v where v.id=new.schedule_id
      and v.supervisor_id=new.supervisor_id and v.store_id=new.store_id and v.status <> 'cancelled'
  ) then raise exception 'Choose a scheduled visit for the same store and Area Supervisor.'; end if;
  if new.outcome is distinct from old.outcome then
    new.outcome_recorded_at := case when btrim(new.outcome) <> '' then now() else null end;
  else
    -- Preserve the original response time when only a planned visit link is edited.
    new.outcome_recorded_at := coalesce(old.outcome_recorded_at, case when btrim(old.outcome) <> '' then old.updated_at end);
  end if;
  new.version := old.version+1;
  new.updated_at := now();
  return new;
end;
$$;

create or replace function supervisor_digest_private.prepare_email(p_week date, p_cutoff timestamptz)
returns void language sql set search_path = ''
as $$
  update public.supervisor_weekly_digests d
  set payload = d.scope || jsonb_build_object(
    'visits', coalesce((select jsonb_agg(jsonb_build_object(
      'id',l.id,'supervisor_id',l.supervisor_id,'store_id',l.store_id,'visit_date',l.visit_date,'schedule_id',l.schedule_id,
      'type',coalesce(nullif(btrim(l.form_data->>'visitType'),''),'General Supervisor Visit'),
      'wins',l.form_data->'keyWins'
    ) order by l.visit_date,l.id)
    from public.supervisor_visit_logs l
    where l.status='submitted' and l.visit_date between p_week and p_week+6 and l.submitted_at <= p_cutoff
      and exists(select 1 from jsonb_array_elements(d.scope->'areas') a where a->>'id'=l.supervisor_id::text)
    ),'[]'::jsonb),
    'planned', coalesce((select jsonb_agg(jsonb_build_object(
      'id',s.id,'supervisor_id',s.supervisor_id,'store_id',s.store_id,'store_name',st.name,
      'visit_date',s.visit_date,'start_time',s.start_time,'type',s.purpose
    ) order by s.visit_date,s.start_time,s.id)
    from public.supervisor_visit_schedules s join public.stores st on st.id=s.store_id
    where s.visit_date between p_week and p_week+6 and s.created_at <= p_cutoff and s.status <> 'cancelled'
      and s.purpose in ('Rush observation','Opening visit','Closed visit','Closing visit')
      and exists(select 1 from jsonb_array_elements(d.scope->'areas') a where a->>'id'=s.supervisor_id::text)
    ),'[]'::jsonb),
    'followups', coalesce((select jsonb_agg(jsonb_build_object(
      'supervisor_id',a.supervisor_id,'store_id',a.store_id,'store_name',s.name,
      'metric',a.metric,'note',a.note,'assigned_by',coalesce(p.full_name,'Leadership'),'assigned_at',a.created_at,
      'outcome',case when response.recorded_at < p_cutoff then a.outcome end,
      'responded_at',case when response.recorded_at < p_cutoff then response.recorded_at end
    ) order by a.created_at,a.id)
    from public.kpi_period_actions a
    join public.stores s on s.id=a.store_id
    left join public.profiles p on p.id=a.created_by
    cross join lateral (select case when btrim(a.outcome)<>'' then coalesce(a.outcome_recorded_at,a.updated_at) end as recorded_at) response
    where a.created_at < p_cutoff
      and (response.recorded_at is null or response.recorded_at >=
        ((p_cutoff at time zone 'America/Chicago') - interval '7 days') at time zone 'America/Chicago')
      and exists(select 1 from jsonb_array_elements(d.scope->'areas') area
        cross join lateral jsonb_array_elements(area->'stores') store
        where area->>'id'=a.supervisor_id::text and store->>'id'=a.store_id::text)
    ),'[]'::jsonb),
    'notes', coalesce((select jsonb_object_agg(p.supervisor_id,p.notes)
      from public.supervisor_weekly_plans p where p.week_start=p_week and btrim(p.notes)<>''
    ),'{}'::jsonb)
  )
  where d.week_start=p_week and d.payload is null;
$$;
