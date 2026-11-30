-- =====================================================================
--  Polume Family Fund — switch to ONE fixed family target (K7,000/month)
--  Run once in Supabase → SQL Editor. Safe to re-run.
--
--  Before: monthly_target was what EACH member owed, and the month's
--          goal was  target × number of members.
--  After:  monthly_target is the FAMILY total for the month (K7,000),
--          no matter how many members there are. Members are shown as
--          "Contributed" or "Not yet" — there is no per-person amount.
-- =====================================================================

-- 1. Settings: fixed K7,000 family target and the fund's name
alter table public.settings alter column monthly_target set default 7000;
alter table public.settings alter column fund_name      set default 'Polume Family Fund';
update public.settings
   set monthly_target = 7000,
       fund_name      = 'Polume Family Fund'
 where id = 1;

-- 2. Contributed / not yet for one month. No amounts.
--    Lists every active member, plus anyone since deactivated who
--    contributed that month (so past months stay complete).
create or replace function public.month_status(p_period date)
returns table (member_id uuid, full_name text, status text, is_me boolean)
language plpgsql stable security definer set search_path = public as $$
#variable_conflict use_column
declare
  v_period date := date_trunc('month', p_period)::date;
begin
  if not public.is_member() then
    raise exception 'not authorised';
  end if;

  return query
  select m.id,
         m.full_name,
         case when coalesce(sum(p.amount), 0) > 0 then 'paid' else 'unpaid' end,
         m.email = public.auth_email()
  from members m
  left join payments p
         on p.member_id = m.id
        and p.period = v_period
  group by m.id, m.full_name, m.email, m.active
  having m.active or coalesce(sum(p.amount), 0) > 0
  order by m.full_name;
end $$;

-- 3. One row per month: total collected, how many members contributed,
--    and the fixed family target for the month.
--    Starts at the fund start month or the earliest payment, whichever
--    is earlier.
create or replace function public.monthly_summary()
returns table (period date, total numeric, paid_count int, member_count int, target_total numeric)
language plpgsql stable security definer set search_path = public as $$
#variable_conflict use_column
declare
  s        public.settings;
  v_start  date;
  v_end    date;
  v_active int;
begin
  if not public.is_member() then
    raise exception 'not authorised';
  end if;
  select * into s from settings where id = 1;
  select count(*)::int into v_active from members where active;
  v_start := least(s.start_month, coalesce((select min(p.period) from payments p), s.start_month));
  v_end := greatest(
    date_trunc('month', now() at time zone 'Pacific/Port_Moresby')::date,
    coalesce((select max(p.period) from payments p), v_start),
    v_start);

  return query
  with months as (
    select gs::date as period
    from generate_series(v_start::timestamp, v_end::timestamp, interval '1 month') gs
  ),
  per_member as (
    select p.period, p.member_id, sum(p.amount) as amt
    from payments p
    group by p.period, p.member_id
  )
  select mo.period,
         coalesce(sum(pm.amt), 0)::numeric,
         (count(pm.member_id) filter (where pm.amt > 0))::int,
         v_active,
         s.monthly_target::numeric
  from months mo
  left join per_member pm on pm.period = mo.period
  group by mo.period
  order by mo.period;
end $$;

revoke execute on function public.month_status(date), public.monthly_summary() from public, anon;
grant  execute on function public.month_status(date), public.monthly_summary() to authenticated;
