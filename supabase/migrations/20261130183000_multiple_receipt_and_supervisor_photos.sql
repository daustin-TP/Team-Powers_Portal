alter table public.card_receipts
  add column additional_storage_paths text[] not null default '{}',
  add constraint card_receipts_additional_storage_paths_limit
    check (cardinality(additional_storage_paths) <= 5);

alter table public.supervisor_cut_tests
  add column additional_image_paths text[] not null default '{}',
  add constraint supervisor_cut_tests_additional_image_paths_limit
    check (cardinality(additional_image_paths) <= 5);

create policy "supervisors remove their unsubmitted receipt uploads"
on storage.objects for delete to authenticated
using (
  bucket_id = 'receipts'
  and (storage.foldername(name))[1] = (select auth.uid())::text
  and (select public.current_portal_role()) = 'supervisor'
  and not exists (
    select 1 from public.card_receipts receipt
    where receipt.employee_id = (select auth.uid())
      and (receipt.storage_path = objects.name or objects.name = any(receipt.additional_storage_paths))
  )
);

-- Keep the existing access predicate on each training visit and permit five
-- extra numbered slots alongside the original photo.
do $$
declare
  policy_record record;
  clause text;
  updated integer := 0;
begin
  for policy_record in
    select policyname, qual, with_check
    from pg_policies
    where schemaname = 'storage' and tablename = 'objects'
      and policyname in ('leadership reads assigned training photos',
                         'leadership adds assigned training photos',
                         'leadership replaces assigned training photos')
  loop
    clause := '';
    if policy_record.qual is not null then
      clause := ' using (' || replace(policy_record.qual, '/photo$', '/photo(-[1-5])?$') || ')';
    end if;
    if policy_record.with_check is not null then
      clause := clause || ' with check (' || replace(policy_record.with_check, '/photo$', '/photo(-[1-5])?$') || ')';
    end if;
    if position('/photo(-[1-5])?$' in clause) = 0 then
      raise exception 'Training photo path predicate missing from %', policy_record.policyname;
    end if;
    execute format('alter policy %I on storage.objects%s', policy_record.policyname, clause);
    updated := updated + 1;
  end loop;
  if updated <> 3 then
    raise exception 'Expected three training photo policies, found %', updated;
  end if;
end $$;
