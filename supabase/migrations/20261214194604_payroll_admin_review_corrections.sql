create function public.payroll_correct_submission(actor uuid, submission_id uuid, payroll_due date, expected_updated_at timestamptz, corrected_entries jsonb)
returns void language plpgsql set search_path = '' as $$
declare
  submitted public.payroll_submissions%rowtype;
  cycle_state text;
  original_entries jsonb;
  automatic_entries jsonb;
begin
  if not exists (select 1 from public.profiles where id = actor and active and role = 'admin') then
    raise sqlstate 'PT403' using message = 'Only payroll admins can edit a submitted payroll.';
  end if;
  select * into submitted from public.payroll_submissions where id = submission_id;
  if not found or submitted.due_date is distinct from payroll_due or submitted.due_date < date '2026-12-28'
    or (now() at time zone 'America/Chicago')::date < date '2026-12-21' then
    raise sqlstate 'PT409' using message = 'Review corrections are available from the December 28 payroll cycle.';
  end if;

  -- Lock in the same order as final approval so the email snapshots the saved
  -- correction, or the correction is rejected once the cycle is locked.
  select status into cycle_state from public.payroll_cycles where due_date = submitted.due_date for update;
  select * into submitted from public.payroll_submissions where id = submission_id for update;
  if not found or cycle_state is distinct from 'open' or submitted.status not in ('submitted','approved') then
    raise sqlstate 'PT409' using message = 'This payroll is no longer open for review corrections.';
  end if;
  if submitted.updated_at is distinct from expected_updated_at then
    raise sqlstate 'PT409' using message = 'This submission changed while you were editing. Refresh before saving corrections.';
  end if;

  select coalesce(jsonb_agg(entry order by position) filter (where coalesce(entry->>'source_request_id','') = ''),'[]'::jsonb),
    coalesce(jsonb_agg(entry order by position) filter (where coalesce(entry->>'source_request_id','') <> ''),'[]'::jsonb)
  into original_entries, automatic_entries
  from jsonb_array_elements(submitted.entries) with ordinality as e(entry,position);

  if jsonb_typeof(corrected_entries) is distinct from 'array' then
    raise sqlstate 'PT400' using message = 'Payroll corrections must be a list of entries.';
  end if;
  if jsonb_array_length(original_entries) <> jsonb_array_length(corrected_entries) or exists (
    select 1 from jsonb_array_elements(original_entries) with ordinality as old(entry,n)
    join jsonb_array_elements(corrected_entries) with ordinality as revised(entry,n) using (n)
    where (old.entry->>'type') is distinct from (revised.entry->>'type')
      or coalesce(old.entry->>'attachment_path','') <> coalesce(revised.entry->>'attachment_path','')
      or coalesce(old.entry->>'attachment_name','') <> coalesce(revised.entry->>'attachment_name','')
      or coalesce(old.entry->>'attachment_type','') <> coalesce(revised.entry->>'attachment_type','')
      or coalesce(revised.entry->>'source_request_id','') <> ''
  ) then
    raise sqlstate 'PT400' using message = 'Review corrections can edit existing entries. Return payroll to change entry types, attachments, or the number of entries.';
  end if;
  if original_entries = corrected_entries then return; end if;

  update public.payroll_submissions
  set entries = corrected_entries || automatic_entries, updated_by = actor, updated_at = now()
  where id = submitted.id;
  insert into public.audit_events(actor_id,action,resource_type,resource_id,metadata)
  values(actor,'payroll_review_corrected','payroll_submission',submitted.id::text,
    jsonb_build_object('due_date',submitted.due_date,'store_id',submitted.store_id));
end
$$;
revoke all on function public.payroll_correct_submission(uuid,uuid,date,timestamptz,jsonb) from public, anon, authenticated;
grant execute on function public.payroll_correct_submission(uuid,uuid,date,timestamptz,jsonb) to service_role;
