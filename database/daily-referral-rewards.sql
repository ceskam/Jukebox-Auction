-- AdBidCoin daily referral challenge.
-- One privacy-preserving viewer may credit only the first referral code they
-- visit per UTC day. A qualified viewer must accumulate at least 60 seconds
-- of visible, heartbeat-confirmed activity. Active time is capped at 30
-- minutes per viewer for scoring.

alter table public.referral_codes
  add column if not exists owner_identity text not null default '';
alter table public.referral_codes
  add column if not exists display_name text not null default '';
alter table public.referral_codes
  add column if not exists payout_wallet text not null default '';

update public.referral_codes
set display_name = coalesce(nullif(display_name, ''), nullif(label, ''), code),
    payout_wallet = coalesce(nullif(payout_wallet, ''), promoter_wallet, '')
where display_name = '' or payout_wallet = '';

create unique index if not exists referral_codes_owner_identity_idx
  on public.referral_codes (owner_identity)
  where owner_identity <> '';

alter table public.referral_visits
  add column if not exists visit_day date not null
  default (timezone('UTC', now())::date);
alter table public.referral_visits
  add column if not exists last_seen timestamptz not null default now();
alter table public.referral_visits
  add column if not exists active_seconds integer not null default 0
  check (active_seconds between 0 and 1800);
alter table public.referral_visits
  add column if not exists qualified boolean not null default false;
alter table public.referral_visits
  add column if not exists challenge_attribution boolean not null default false;
alter table public.referral_visits
  alter column challenge_attribution set default true;

create unique index if not exists referral_visits_one_code_per_viewer_day_idx
  on public.referral_visits (visitor_hash, visit_day)
  where challenge_attribution;
create index if not exists referral_visits_daily_leaderboard_idx
  on public.referral_visits (visit_day, referral_code, qualified, active_seconds desc);

create or replace function public.touch_referral_visit(
  requested_code text,
  requested_visitor_hash text
)
returns table(active_seconds integer, qualified boolean)
language plpgsql
security definer
set search_path = public
as $$
declare
  checked_at timestamptz := clock_timestamp();
begin
  return query
  update public.referral_visits
  set active_seconds = least(
        1800,
        referral_visits.active_seconds + greatest(
          0,
          least(35, floor(extract(epoch from checked_at - referral_visits.last_seen))::integer)
        )
      ),
      qualified = referral_visits.qualified or (
        referral_visits.active_seconds + greatest(
          0,
          least(35, floor(extract(epoch from checked_at - referral_visits.last_seen))::integer)
        ) >= 60
      ),
      last_seen = checked_at
  where referral_code = requested_code
    and visitor_hash = requested_visitor_hash
    and visit_day = (timezone('UTC', checked_at)::date)
    and challenge_attribution
    and last_seen >= checked_at - interval '90 seconds'
  returning referral_visits.active_seconds, referral_visits.qualified;
end;
$$;

revoke all on function public.touch_referral_visit(text, text)
  from public, anon, authenticated;
grant execute on function public.touch_referral_visit(text, text)
  to service_role;

create table if not exists public.referral_daily_rewards (
  id uuid primary key default gen_random_uuid(),
  contest_day date not null,
  rank smallint not null check (rank between 1 and 3),
  referral_code text not null references public.referral_codes(code),
  qualified_viewers integer not null check (qualified_viewers > 0),
  active_seconds integer not null check (active_seconds >= 0),
  score integer not null check (score > 0),
  reward_usdc numeric(12, 2) not null check (reward_usdc in (10, 3, 2)),
  payout_wallet text not null default '',
  status text not null default 'pending'
    check (status in ('pending', 'processing', 'paid', 'needs_wallet', 'payout_review')),
  payout_signature text not null default '',
  payout_error text not null default '',
  paid_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (contest_day, rank),
  unique (contest_day, referral_code)
);

create unique index if not exists referral_daily_rewards_signature_idx
  on public.referral_daily_rewards (payout_signature)
  where payout_signature <> '';
create index if not exists referral_daily_rewards_status_idx
  on public.referral_daily_rewards (status, contest_day desc);

drop trigger if exists referral_daily_rewards_set_updated_at
  on public.referral_daily_rewards;
create trigger referral_daily_rewards_set_updated_at
before update on public.referral_daily_rewards
for each row execute function public.set_updated_at();

alter table public.referral_daily_rewards enable row level security;
revoke all on table public.referral_daily_rewards from anon, authenticated;
grant select, insert, update, delete on table public.referral_daily_rewards to service_role;

comment on table public.referral_daily_rewards is
  'Idempotent UTC-day referral contest results and on-chain USDC payout receipts.';
comment on column public.referral_visits.active_seconds is
  'Visible heartbeat-confirmed seconds, capped at 1800 per viewer per UTC day.';

