-- Version history for email templates. Additive only: email_templates itself is
-- not altered and has no trigger. The app records a snapshot after each
-- successful save (lib/email/template-versions.ts); a failure to record never
-- blocks the save. Version 1 of every existing template is the "baseline".

create table if not exists public.email_template_versions (
  id uuid primary key default gen_random_uuid(),
  template_id uuid not null references public.email_templates(id) on delete cascade,
  version_number int not null,
  name text,
  subject text,
  preheader text,
  html_body text,
  text_body text,
  category text,
  status text,
  changed_fields text[] not null default '{}',
  source text not null default 'other',
  note text,
  actor_id uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (template_id, version_number)
);

create index if not exists email_template_versions_template_idx
  on public.email_template_versions(template_id, version_number desc);

alter table public.email_template_versions enable row level security;
drop policy if exists "email_template_versions_read" on public.email_template_versions;
create policy "email_template_versions_read" on public.email_template_versions
  for select using (public.can_access_dashboard());
drop policy if exists "email_template_versions_write" on public.email_template_versions;
create policy "email_template_versions_write" on public.email_template_versions
  for all using (public.can_manage_users()) with check (public.can_manage_users());

insert into public.email_template_versions
  (template_id, version_number, name, subject, preheader, html_body, text_body, category, status,
   changed_fields, source, note, actor_id, created_at)
select t.id, 1, t.name, t.subject, t.preheader, t.html_body, t.text_body, t.category, t.status,
       '{}', 'baseline', 'Version before history was turned on', t.updated_by, coalesce(t.updated_at, now())
from public.email_templates t
where not exists (select 1 from public.email_template_versions v where v.template_id = t.id);
