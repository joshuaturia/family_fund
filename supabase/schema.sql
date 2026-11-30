-- =====================================================================
--  Family Fund — database schema, security rules and dashboard queries
--  Run ONCE in Supabase Dashboard → SQL Editor → New query → Run.
--  Safe to re-run: it uses "if not exists" / "or replace" throughout.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------
create table if not exists public.settings (
  id             int primary key default 1 check (id = 1),   -- single row
  fund_name      text          not null default 'Polume Family Fund',
  monthly_target numeric(10,2) not null default 7000,          -- K7,000/month for the whole family (fixed)
  start_month    date          not null default date '2026-10-01'
);
insert into public.settings (id) values (1) on conflict (id) do nothing;

create table if not exists public.members (
  id         uuid primary key default gen_random_uuid(),
  full_name  text    not null,
  email      text    not null unique,
  role       text    not null default 'member' check (role in ('member', 'admin')),
  active     boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists public.payments (
  id           uuid primary key default gen_random_uuid(),
  member_id    uuid not null references public.members(id) on delete restrict,
  period       date not null check (period = date_trunc('month', period)::date), -- 1st of the month it counts towards
  amount       numeric(10,2) not null check (amount > 0),
  paid_on      date not null default current_date,
  method       text,          -- Bank transfer / Mobile money / Cash
  reference    text,          -- bank receipt no. etc.
  note         text,
  confirmed_by uuid references public.members(id),              -- admin who confirmed receipt
  created_at   timestamptz not null default now()
);
create index if not exists payments_period_idx on public.payments (period);
create index if not exists payments_member_idx on public.payments (member_id);

-- Always store emails lower-case so logins match regardless of typing.
create or replace function public.normalise_email() returns trigger
language plpgsql as $$
begin
  new.email := lower(trim(new.email));
  return new;
end $$;

drop trigger if exists members_normalise_email on public.members;
create trigger members_normalise_email
  before insert or update of email on public.members
  for each row execute function public.normalise_email();

-- ---------------------------------------------------------------------
-- 2. Who is signed in?  (helpers used by the security rules)
-- ---------------------------------------------------------------------
create or replace function public.auth_email() returns text
language sql stable as $$
  select lower(coalesce(auth.jwt() ->> 'email', ''))
$$;

create or replace function public.is_member() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from members where email = public.auth_email() and active)
$$;

create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from members where email = public.auth_email() and active and role = 'admin')
$$;

-- ---------------------------------------------------------------------
-- 3. Row Level Security
--    Admins: full read/write on members and payments.
--    Members: can read their OWN member row and OWN payments only.
--             Everyone else's status comes through month_status(),
--             which never exposes amounts.
-- ---------------------------------------------------------------------
alter table public.settings enable row level security;
alter table public.members  enable row level security;
alter table public.payments enable row level security;

drop policy if exists "members read settings"   on public.settings;
drop policy if exists "admins update settings"  on public.settings;
drop policy if exists "admins manage members"   on public.members;
drop policy if exists "members read own row"    on public.members;
drop policy if exists "admins manage payments"  on public.payments;
drop policy if exists "members read own payments" on public.payments;

create policy "members read settings"  on public.settings for select to authenticated using (public.is_member());
create policy "admins update settings" on public.settings for update to authenticated using (public.is_admin()) with check (public.is_admin());

create policy "admins manage members" on public.members for all to authenticated
  using (public.is_admin()) with check (public.is_admin());
create policy "members read own row"  on public.members for select to authenticated
  using (email = public.auth_email());

create policy "admins manage payments" on public.payments for all to authenticated
  using (public.is_admin()) with check (public.is_admin());
create policy "members read own payments" on public.payments for select to authenticated
  using (member_id in (select id from public.members where email = public.auth_email()));

-- ---------------------------------------------------------------------
-- 4. Dashboard functions (callable from the website)
-- ---------------------------------------------------------------------

-- Who am I?  Returns nothing if the signed-in email is not an active member.
create or replace function public.whoami()
returns table (id uuid, full_name text, role text)
language sql stable security definer set search_path = public as $$
  select m.id, m.full_name, m.role from members m
  where m.email = public.auth_email() and m.active
$$;

-- Contributed / not yet for one month. No amounts.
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

-- One row per month: total collected, how many members contributed,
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

revoke execute on function public.whoami(), public.month_status(date), public.monthly_summary() from public, anon;
grant  execute on function public.whoami(), public.month_status(date), public.monthly_summary() to authenticated;

-- ---------------------------------------------------------------------
-- 5. Only emails on the members list can create a login
--    (blocks strangers from signing up via the magic-link form)
-- ---------------------------------------------------------------------
create or replace function public.gate_new_auth_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from public.members where email = lower(new.email) and active) then
    raise exception 'Email is not on the family members list';
  end if;
  return new;
end $$;

drop trigger if exists gate_new_auth_user on auth.users;
create trigger gate_new_auth_user
  before insert on auth.users
  for each row execute function public.gate_new_auth_user();

-- ---------------------------------------------------------------------
-- 6. First admin — edit the name/email, then run.  Add everyone else
--    from the Admin panel on the website (or Table Editor → members).
-- ---------------------------------------------------------------------
insert into public.members (full_name, email, role)
values ('Joshua Turia', 'jrdturia@gmail.com', 'admin')
on conflict (email) do update set role = 'admin', active = true;
