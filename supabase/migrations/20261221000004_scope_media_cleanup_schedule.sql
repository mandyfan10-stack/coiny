-- Remove the legacy host URL from the active job. Each installation opts in
-- with its own Vault settings; no network request is made without them.
begin;

do $$
declare
  existing_job bigint;
begin
  for existing_job in select jobid from cron.job where jobname = 'cleanup-orphaned-media-daily' loop
    perform cron.unschedule(existing_job);
  end loop;
end;
$$;

select cron.schedule(
  'cleanup-orphaned-media-daily',
  '17 1 * * *',
  $job$
    with cleanup_config as (
      select
        (select decrypted_secret from vault.decrypted_secrets where name = 'coingram_media_cleanup_url' order by created_at desc limit 1) as endpoint,
        (select decrypted_secret from vault.decrypted_secrets where name = 'coingram_anon_key' order by created_at desc limit 1) as anon_key,
        (select decrypted_secret from vault.decrypted_secrets where name = 'coingram_media_cleanup_secret' order by created_at desc limit 1) as cleanup_secret,
        (select decrypted_secret from vault.decrypted_secrets where name = 'coingram_media_cleanup_apply' order by created_at desc limit 1) as apply_mode
    )
    select net.http_post(
      url := endpoint,
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'Authorization', 'Bearer ' || anon_key,
        'apikey', anon_key,
        'x-cleanup-secret', cleanup_secret
      ),
      body := jsonb_build_object('apply', coalesce(apply_mode = 'true', false)),
      timeout_milliseconds := 30000
    )
    from cleanup_config
    where endpoint ~ '^https://[a-z0-9]{20}\.supabase\.co/functions/v1/cleanup-orphaned-media$'
      and nullif(anon_key, '') is not null
      and nullif(cleanup_secret, '') is not null;
  $job$
);
commit;
