-- Marketing reports: article readership for /dashboard/analytics → Marketing and the
-- connector's analytics_summary / reports_run tools.
--
-- Page views for every path under a prefix (articles live at /resources/<slug>), with
-- how many visits STARTED on that page (is_entry) — "this article brought people in".
-- Trailing slashes are folded so /resources/x and /resources/x/ count together.
-- Server-only like the other analytics_* functions.

create or replace function public.analytics_prefix_breakdown(p_since timestamptz, p_until timestamptz, p_prefix text, p_limit int default 50)
returns table (path text, pageviews bigint, visitors bigint, sessions bigint, entries bigint)
language sql stable set search_path = public as $$
  select regexp_replace(e.path, '/+$', '') as p,
         count(*),
         count(distinct e.visitor_hash),
         count(distinct e.session_id),
         count(*) filter (where e.is_entry)
  from analytics_events e
  where e.occurred_at >= p_since and e.occurred_at < p_until and e.event = 'pageview'
    and e.path like p_prefix || '%'
    and length(regexp_replace(e.path, '/+$', '')) > length(regexp_replace(p_prefix, '/+$', ''))
  group by 1 order by 2 desc limit greatest(1, least(p_limit, 500));
$$;

revoke all on function public.analytics_prefix_breakdown(timestamptz, timestamptz, text, int) from public, anon, authenticated;
grant execute on function public.analytics_prefix_breakdown(timestamptz, timestamptz, text, int) to service_role;
