begin;

alter table public.referral_visits
  add column if not exists source_domain text not null default '',
  add column if not exists utm_source text not null default '',
  add column if not exists utm_medium text not null default '',
  add column if not exists utm_campaign text not null default '',
  add column if not exists share_channel text not null default '';

create index if not exists referral_visits_day_source_idx
  on public.referral_visits (visit_day, referral_code, source_domain);

create or replace function public.get_referral_source_summary(requested_day date)
returns table (
  referral_code text,
  source text,
  source_domain text,
  utm_source text,
  utm_medium text,
  utm_campaign text,
  share_channel text,
  visits bigint,
  qualified_visits bigint,
  active_seconds bigint
)
language sql
stable
security definer
set search_path = public
as $$
  select
    rv.referral_code,
    coalesce(
      nullif(rv.share_channel, ''),
      nullif(rv.utm_source, ''),
      nullif(rv.source_domain, ''),
      'direct / unknown'
    ) as source,
    rv.source_domain,
    rv.utm_source,
    rv.utm_medium,
    rv.utm_campaign,
    rv.share_channel,
    count(*)::bigint as visits,
    count(*) filter (where rv.qualified)::bigint as qualified_visits,
    coalesce(sum(rv.active_seconds), 0)::bigint as active_seconds
  from public.referral_visits rv
  where rv.visit_day = requested_day
    and rv.challenge_attribution = true
  group by
    rv.referral_code,
    rv.source_domain,
    rv.utm_source,
    rv.utm_medium,
    rv.utm_campaign,
    rv.share_channel
  order by qualified_visits desc, visits desc, source asc;
$$;

revoke all on function public.get_referral_source_summary(date) from public, anon, authenticated;
grant execute on function public.get_referral_source_summary(date) to service_role;

commit;
