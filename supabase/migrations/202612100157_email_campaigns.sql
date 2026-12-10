-- One-off email campaigns, separate from automated journeys and templates.
--
-- A campaign is drafted (dashboard or MCP), test-sent, then scheduled with
-- approval. At send time its audience is resolved again (so anyone who left in
-- the meantime is skipped), snapshotted into email_campaign_recipients, and
-- sent in batches by /api/admin/email/campaigns/send-due (Coolify scheduled
-- task). Resend webhooks (/api/webhooks/resend) fill in delivery, opens,
-- clicks, bounces and complaints per recipient.

create table if not exists public.email_campaigns (
  id               uuid primary key default gen_random_uuid(),
  name             text not null,
  subject          text not null default '',
  preheader        text,
  html             text not null default '',
  from_name        text,
  reply_to         text,
  -- Audience rule; see lib/email/campaigns/audience.ts.
  audience         jsonb not null default '{"sources":["contacts"],"requireNewsletter":true}'::jsonb,
  status           text not null default 'draft'
                     check (status in ('draft', 'scheduled', 'sending', 'sent', 'cancelled', 'failed')),
  scheduled_at     timestamptz,
  approved_by      uuid references public.profiles(id) on delete set null,
  approved_at      timestamptz,
  test_sent_at     timestamptz,
  test_sent_to     text[] not null default '{}',
  content_updated_at timestamptz not null default now(),
  send_started_at  timestamptz,
  send_finished_at timestamptz,
  last_error       text,
  created_by       uuid references public.profiles(id) on delete set null,
  updated_by       uuid references public.profiles(id) on delete set null,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  deleted_at       timestamptz
);
create index if not exists email_campaigns_due_idx on public.email_campaigns (scheduled_at) where status in ('scheduled', 'sending') and deleted_at is null;
create index if not exists email_campaigns_created_idx on public.email_campaigns (created_at desc) where deleted_at is null;

create table if not exists public.email_campaign_recipients (
  id                  uuid primary key default gen_random_uuid(),
  campaign_id         uuid not null references public.email_campaigns(id) on delete cascade,
  email               text not null,
  first_name          text,
  contact_id          uuid references public.contacts(id) on delete set null,
  participant_id      uuid references public.participants(id) on delete set null,
  profile_id          uuid references public.profiles(id) on delete set null,
  status              text not null default 'queued' check (status in ('queued', 'sending', 'sent', 'failed', 'skipped')),
  skip_reason         text,
  provider_message_id text,
  error               text,
  sent_at             timestamptz,
  delivered_at        timestamptz,
  opened_at           timestamptz,
  open_count          integer not null default 0,
  clicked_at          timestamptz,
  click_count         integer not null default 0,
  bounced_at          timestamptz,
  bounce_type         text,
  complained_at       timestamptz,
  unsubscribed_at     timestamptz,
  created_at          timestamptz not null default now(),
  constraint email_campaign_recipients_unique unique (campaign_id, email)
);
create index if not exists email_campaign_recipients_queue_idx on public.email_campaign_recipients (campaign_id, status);
create index if not exists email_campaign_recipients_msg_idx on public.email_campaign_recipients (provider_message_id) where provider_message_id is not null;

-- Raw provider events (Resend webhooks), kept for audit and replay. svix-id makes delivery idempotent.
create table if not exists public.email_events (
  id               uuid primary key default gen_random_uuid(),
  provider         text not null default 'resend',
  provider_event_id text not null,
  type             text not null,
  message_id       text,
  email            text,
  campaign_id      uuid references public.email_campaigns(id) on delete set null,
  payload          jsonb not null default '{}'::jsonb,
  created_at       timestamptz not null default now(),
  constraint email_events_provider_event_unique unique (provider, provider_event_id)
);
create index if not exists email_events_message_idx on public.email_events (message_id);
create index if not exists email_events_created_idx on public.email_events (created_at desc);

-- Sender details for marketing email. The postal address is required by law
-- (CAN-SPAM) in every marketing email; campaigns can't be scheduled without it.
create table if not exists public.marketing_email_settings (
  id              integer primary key default 1 check (id = 1),
  mailing_address text,
  from_name       text not null default 'Michael J. Gauthier',
  reply_to        text,
  updated_by      uuid references public.profiles(id) on delete set null,
  updated_at      timestamptz not null default now()
);
insert into public.marketing_email_settings (id) values (1) on conflict (id) do nothing;

alter table public.email_campaigns enable row level security;
alter table public.email_campaign_recipients enable row level security;
alter table public.email_events enable row level security;
alter table public.marketing_email_settings enable row level security;
