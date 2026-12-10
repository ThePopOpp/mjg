-- Newsletter permission on contacts, kept apart from everything else, plus a
-- suppression list every marketing send checks.
--
-- contacts.email_opt_in stays what it is: "has this person told us to stop
-- emailing them" (false = opted out of marketing email). newsletter_status is
-- the newsletter/campaign permission on its own:
--   none          never subscribed (e.g. imported blog commenters, assessment takers)
--   pending       asked on /newsletter, hasn't clicked the confirmation link yet
--   subscribed    confirmed (double opt-in) or carried over from a list where they subscribed
--   unsubscribed  left the newsletter
-- Taking an assessment or joining a study never changes it.

alter table public.contacts
  add column if not exists newsletter_status text not null default 'none',
  add column if not exists newsletter_status_at timestamptz,
  add column if not exists newsletter_source text,
  add column if not exists email_opt_out_at timestamptz;

alter table public.contacts drop constraint if exists contacts_newsletter_status_check;
alter table public.contacts add constraint contacts_newsletter_status_check
  check (newsletter_status in ('none', 'pending', 'subscribed', 'unsubscribed'));

create index if not exists contacts_newsletter_status_idx on public.contacts (newsletter_status) where deleted_at is null;
create index if not exists contacts_email_lower_idx on public.contacts (lower(email)) where deleted_at is null;

-- Addresses that must never get marketing email, whatever any table says.
-- Unsubscribes, bounces, spam complaints, imported opt-outs and manual blocks.
create table if not exists public.email_suppressions (
  id         uuid primary key default gen_random_uuid(),
  email      text not null,
  reason     text not null check (reason in ('unsubscribe', 'bounce', 'complaint', 'imported_opt_out', 'manual')),
  source     text,
  note       text,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  constraint email_suppressions_email_normalized check (email = lower(btrim(email)) and email like '%@%')
);
create unique index if not exists email_suppressions_email_uidx on public.email_suppressions (email);

-- Server-only (service role). No policies: nothing is exposed to browser clients.
alter table public.email_suppressions enable row level security;

-- Everyone who has already opted out anywhere starts on the list.
insert into public.email_suppressions (email, reason, source)
select distinct lower(btrim(email)), 'unsubscribe', 'backfill'
from (
  select email from public.contacts where email_opt_in = false and email is not null
  union all select email from public.participants where email_opt_in = false and email is not null
  union all select email from public.profiles where email_opt_in = false and email is not null
  union all select email from public.facilitator_welcome_enrollments where unsubscribed_at is not null and email is not null
  union all select email from public.annual_retreat_enrollments where unsubscribed_at is not null and email is not null
) s
where btrim(email) like '%@%'
on conflict (email) do nothing;

update public.contacts set newsletter_status = 'unsubscribed', newsletter_status_at = now()
where email_opt_in = false and newsletter_status = 'none';
