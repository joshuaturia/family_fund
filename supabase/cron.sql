-- =====================================================================
--  Polume Family Fund — scheduled email reminders: 9am PNG on the 14th and 28th
--  Run AFTER the send-reminders Edge Function is deployed and its secrets
--  are set. Safe to re-run (it replaces any earlier reminder schedule,
--  including the old 15th / 29th one).
--
--  Before running, edit the two values in step 2:
--    • YOUR-PROJECT-REF  → the ref in your Supabase dashboard URL
--    • YOUR-CRON-SECRET  → exactly the CRON_SECRET set on the function
-- =====================================================================

-- 1. Extensions (same as Database → Extensions → pg_cron / pg_net)
create extension if not exists pg_cron;
create extension if not exists pg_net;

-- 2. Store the project URL and shared secret in Vault (encrypted)
do $$
declare
  v_url    text := 'https://YOUR-PROJECT-REF.supabase.co';
  v_secret text := 'YOUR-CRON-SECRET';
begin
  if v_url like '%YOUR-PROJECT-REF%' or v_secret = 'YOUR-CRON-SECRET' then
    raise exception 'Edit the project URL and cron secret at the top of step 2 first.';
  end if;

  if exists (select 1 from vault.secrets where name = 'fund_project_url') then
    perform vault.update_secret((select id from vault.secrets where name = 'fund_project_url'), v_url);
  else
    perform vault.create_secret(v_url, 'fund_project_url');
  end if;

  if exists (select 1 from vault.secrets where name = 'fund_cron_secret') then
    perform vault.update_secret((select id from vault.secrets where name = 'fund_cron_secret'), v_secret);
  else
    perform vault.create_secret(v_secret, 'fund_cron_secret');
  end if;
end $$;

-- 3. Helper that calls the Edge Function
create or replace function public.trigger_fund_reminders(p_type text)
returns bigint language sql security definer set search_path = public as $$
  select net.http_post(
    url     := (select decrypted_secret from vault.decrypted_secrets where name = 'fund_project_url')
               || '/functions/v1/send-reminders',
    headers := jsonb_build_object(
                 'Content-Type', 'application/json',
                 'x-reminder-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'fund_cron_secret')),
    body    := jsonb_build_object('type', p_type)
  );
$$;
revoke execute on function public.trigger_fund_reminders(text) from public, anon, authenticated;

-- 4. Remove every earlier reminder schedule (14th/28th and the old 15th/29th)
do $$
declare j text;
begin
  foreach j in array array['fund-reminder-mid-month', 'fund-reminder-end-month',
                           'fund-reminder-15th', 'fund-reminder-29th'] loop
    if exists (select 1 from cron.job where jobname = j) then
      perform cron.unschedule(j);
    end if;
  end loop;
end $$;

-- 5. Schedules. Cron runs in UTC; Port Moresby is UTC+10 (no daylight
--    saving), so 23:00 UTC on the 13th = 9:00am PNG on the 14th.
--      Mid-month reminder    : 9am PNG on the 14th
--      End-of-month reminder : 9am PNG on the 28th (runs every month, February included)
select cron.schedule('fund-reminder-mid-month', '0 23 13 * *', $$ select public.trigger_fund_reminders('mid') $$);
select cron.schedule('fund-reminder-end-month', '0 23 27 * *', $$ select public.trigger_fund_reminders('end') $$);

-- Check it worked:
--   select jobname, schedule, active from cron.job;
-- See past runs:
--   select * from cron.job_run_details order by start_time desc limit 10;
-- Send one now (test):
--   select public.trigger_fund_reminders('mid');
