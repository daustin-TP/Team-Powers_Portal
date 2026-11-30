create policy "supervisors attach photos to their submitted visit logs"
on public.supervisor_visit_log_photos for insert to authenticated
with check (
  uploaded_by = (select auth.uid())
  and (select public.current_portal_role()) = 'supervisor'
  and split_part(storage_path, '/', 1) = (select auth.uid())::text
  and split_part(storage_path, '/', 2) = visit_log_id::text
  and exists (
    select 1 from public.supervisor_visit_logs log
    where log.id = visit_log_id
      and log.status = 'submitted'
      and log.supervisor_id = (select auth.uid())
  )
);

-- A failed photo metadata insert can clean up the uploaded object. Once
-- attached, submitted photos stay protected by the existing draft-only rules.
create policy "leaders remove their unlinked visit photo uploads"
on storage.objects for delete to authenticated
using (
  bucket_id = 'supervisor-visit-photos'
  and (select public.current_portal_role()) in ('supervisor', 'admin')
  and (storage.foldername(name))[1] = (select auth.uid())::text
  and (storage.foldername(name))[2] ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  and cardinality(storage.foldername(name)) = 2
  and not exists (
    select 1 from public.supervisor_visit_log_photos photo
    where photo.storage_path = objects.name
  )
);
