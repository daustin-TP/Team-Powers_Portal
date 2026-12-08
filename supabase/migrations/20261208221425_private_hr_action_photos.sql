insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('hr-action-photos', 'hr-action-photos', false, 5242880, array['image/jpeg']);

create policy "HR record readers view private action photos"
on storage.objects for select to authenticated
using (
  bucket_id = 'hr-action-photos'
  and (select public.current_portal_role()) in ('manager', 'supervisor', 'admin')
  and exists (
    select 1 from public.hr_disciplinary_actions action
    where action.id = case
      when split_part(name, '/', 1) ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
      then split_part(name, '/', 1)::uuid end
    and (action.submitted_by = (select auth.uid())
      or (select public.current_portal_role()) in ('supervisor', 'admin'))
  )
);

create policy "HR record readers add private action photos"
on storage.objects for insert to authenticated
with check (
  bucket_id = 'hr-action-photos'
  and name ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\.jpg$'
  and (select public.current_portal_role()) in ('manager', 'supervisor', 'admin')
  and exists (
    select 1 from public.hr_disciplinary_actions action
    where action.id = case
      when split_part(name, '/', 1) ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
      then split_part(name, '/', 1)::uuid end
    and (action.submitted_by = (select auth.uid())
      or (select public.current_portal_role()) in ('supervisor', 'admin'))
  )
);
