-- Campaign conversions: what recipients did after the email.
--   confirmed — newsletter double opt-ins made through this campaign's own Join link
--                (consent_events.metadata.campaign_id, written by /newsletter/confirm)
--   check_ins — recipients (by email) who completed a Created for More Check-In after
--                their email was sent
-- Server-only like the other reporting functions.

create index if not exists consent_events_campaign_idx
  on public.consent_events ((metadata->>'campaign_id'))
  where form_type = 'newsletter' and event_type = 'opt_in';

create index if not exists check_in_submissions_email_lower_idx
  on public.check_in_submissions (lower(email), created_at);

create or replace function public.campaign_conversions(p_ids uuid[])
returns table (campaign_id uuid, confirmed bigint, check_ins bigint)
language sql stable set search_path = public as $$
  select c.id,
    (select count(distinct ce.entity_id) from consent_events ce
       where ce.form_type = 'newsletter' and ce.event_type = 'opt_in' and ce.channel = 'email'
         and ce.metadata->>'campaign_id' = c.id::text),
    (select count(distinct lower(r.email)) from email_campaign_recipients r
       where r.campaign_id = c.id and r.status = 'sent' and r.sent_at is not null
         and exists (select 1 from check_in_submissions s
                     where lower(s.email) = lower(r.email) and s.assessment = 'created-for-more' and s.created_at >= r.sent_at))
  from unnest(p_ids) as c(id);
$$;

revoke all on function public.campaign_conversions(uuid[]) from public, anon, authenticated;
grant execute on function public.campaign_conversions(uuid[]) to service_role;
