-- Public, read-only preview links for email templates ("Share" in the schedule email modal).
-- Anyone holding the token can view the template rendered with sample data; nothing else.
-- Turning a link off sets revoked_at. Additive only: no change to email_templates.

create table if not exists public.email_preview_links (
  token text primary key,
  template_id uuid not null references public.email_templates(id) on delete cascade,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  revoked_at timestamptz
);

create index if not exists email_preview_links_template_idx
  on public.email_preview_links(template_id) where revoked_at is null;

-- Server-only table: the app reads it with the service role. No client access.
alter table public.email_preview_links enable row level security;
