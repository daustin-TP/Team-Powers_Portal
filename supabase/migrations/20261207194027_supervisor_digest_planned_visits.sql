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
    'notes', coalesce((select jsonb_object_agg(p.supervisor_id,p.notes)
      from public.supervisor_weekly_plans p where p.week_start=p_week and btrim(p.notes)<>''
    ),'{}'::jsonb)
  )
  where d.week_start=p_week and d.payload is null;
$$;
