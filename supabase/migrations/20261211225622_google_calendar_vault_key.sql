select vault.create_secret(encode(extensions.gen_random_bytes(32),'hex'),
  'dash_google_calendar_token_key','Encryption key for DASH Google Calendar refresh tokens')
where not exists (select 1 from vault.secrets where name='dash_google_calendar_token_key');

create function calendar_sync_private.encryption_key()
returns text language sql stable security definer set search_path='' as $$
  select decrypted_secret from vault.decrypted_secrets where name='dash_google_calendar_token_key'
$$;
revoke all on function calendar_sync_private.encryption_key() from public,anon,authenticated;
grant execute on function calendar_sync_private.encryption_key() to service_role;

create function public.google_calendar_encryption_key()
returns text language sql stable security invoker set search_path='' as $$
  select calendar_sync_private.encryption_key()
$$;
revoke all on function public.google_calendar_encryption_key() from public,anon,authenticated;
grant execute on function public.google_calendar_encryption_key() to service_role;
