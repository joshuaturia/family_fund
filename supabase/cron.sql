-- =====================================================================
--  Family Fund — scheduled email reminders
--  Run AFTER the send-reminders Edge Function is deployed.
--  1. Dashboard → Database → Extensions: enable  pg_cron  and  pg_net
--  2. Replace the two placeholders below, then run in SQL Editor.
-- =====================================================================

-- Store the project URL and shared secret in Supabase Vault (encrypted).
select vault.create_secret('https://YOUR-PROJECT-REF.supabase.co', 'fund_project_url');
select vault.create_secret('PASTE-THE-SAME-CRON_SECRET-YOU-SET-ON-THE-FUNCTION', 'fund_cron_secret');

-- Helper that calls the Edge Function.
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

-- Cron runs in UTC. Port Moresby is UTC+10, so 23:00 UTC = 9:00am PNG next day.
--   Mid-month (fortnight) reminder : 9am on the 14th
--   End-of-month reminder          : 9am on the 28th
select cron.schedule('fund-reminder-mid-month', '0 23 13 * *', $$ select public.trigger_fund_reminders('mid') $$);
select cron.schedule('fund-reminder-end-month', '0 23 27 * *', $$ select public.trigger_fund_reminders('end') $$);

-- Useful commands:
--   select * from cron.job;                                   -- list schedules
--   select * from cron.job_run_details order by start_time desc limit 10;
--   select public.trigger_fund_reminders('mid');             -- send one now (test)
--   select cron.unschedule('fund-reminder-mid-month');        -- remove a schedule
