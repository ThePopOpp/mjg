-- MJG Automation Canvas: a NEW, separate feature (does not touch the existing
-- email automations, journey, Experiences, campaigns or Facilitator Welcome).
-- Visual email/SMS automations: a draft flow (JSON) is edited on the canvas,
-- published as an immutable version, and run per person by a cron. Triggers are
-- detected by read-only watchers over existing tables (no hooks in existing code).
-- Pattern ported from Redial/Echo call_flows (20261111120000_call_flows.sql).

create table if not exists public.automations (
  id uuid primary key default gen_random_uuid(),
  name text not null default 'Untitled automation',
  description text,
  status text not null default 'draft' check (status in ('draft', 'active', 'paused')),
  draft jsonb not null,
  draft_rev int not null default 1,
  published_version_id uuid,
  enrollment text not null default 'once' check (enrollment in ('once', 'every_time')),
  daily_cap int not null default 200 check (daily_cap between 1 and 5000),
  created_by uuid references public.profiles(id) on delete set null,
  updated_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  archived_at timestamptz
);

create table if not exists public.automation_versions (
  id uuid primary key default gen_random_uuid(),
  automation_id uuid not null references public.automations(id) on delete cascade,
  version int not null,
  definition jsonb not null,
  note text,
  published_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (automation_id, version)
);

alter table public.automations
  drop constraint if exists automations_published_version_fk;
alter table public.automations
  add constraint automations_published_version_fk
  foreign key (published_version_id) references public.automation_versions(id) on delete set null;

-- Bump draft_rev on every draft change, so two editors can't silently overwrite each other.
create or replace function public.automations_bump_rev() returns trigger
language plpgsql as $$
begin
  if new.draft is distinct from old.draft then
    new.draft_rev := old.draft_rev + 1;
  end if;
  new.updated_at := now();
  return new;
end $$;

drop trigger if exists automations_bump_rev on public.automations;
create trigger automations_bump_rev before update on public.automations
  for each row execute function public.automations_bump_rev();

-- Copy the draft into the next version and make it live.
create or replace function public.automation_publish(p_automation uuid, p_note text, p_actor uuid)
returns public.automation_versions
language plpgsql security definer set search_path = public as $$
declare
  a public.automations;
  v public.automation_versions;
begin
  select * into a from public.automations where id = p_automation for update;
  if not found then raise exception 'Automation not found'; end if;
  insert into public.automation_versions (automation_id, version, definition, note, published_by)
  values (
    p_automation,
    coalesce((select max(version) from public.automation_versions where automation_id = p_automation), 0) + 1,
    a.draft, nullif(p_note, ''), p_actor
  ) returning * into v;
  update public.automations set published_version_id = v.id, updated_by = p_actor where id = p_automation;
  return v;
end $$;

-- Make an earlier version live again and copy it back into the draft.
create or replace function public.automation_rollback(p_automation uuid, p_version uuid, p_actor uuid)
returns public.automation_versions
language plpgsql security definer set search_path = public as $$
declare
  v public.automation_versions;
begin
  select * into v from public.automation_versions where id = p_version and automation_id = p_automation;
  if not found then raise exception 'Version not found'; end if;
  update public.automations
     set published_version_id = v.id, draft = v.definition, updated_by = p_actor
   where id = p_automation;
  return v;
end $$;

revoke all on function public.automation_publish(uuid, text, uuid) from public, anon, authenticated;
revoke all on function public.automation_rollback(uuid, uuid, uuid) from public, anon, authenticated;

-- One run per person who enters an automation. version_id is pinned at enrolment,
-- so publishing a new version never changes the path of people already inside.
create table if not exists public.automation_runs (
  id uuid primary key default gen_random_uuid(),
  automation_id uuid not null references public.automations(id) on delete cascade,
  version_id uuid not null references public.automation_versions(id) on delete cascade,
  subject_key text not null,
  subject jsonb not null default '{}'::jsonb,
  trigger_type text not null,
  trigger_ref text,
  vars jsonb not null default '{}'::jsonb,
  current_node text,
  status text not null default 'running' check (status in ('running', 'waiting', 'completed', 'failed', 'cancelled')),
  resume_at timestamptz,
  is_test boolean not null default false,
  error text,
  started_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  finished_at timestamptz
);

-- The same trigger event never enrols someone twice.
create unique index if not exists automation_runs_trigger_ref_uidx
  on public.automation_runs(automation_id, trigger_type, trigger_ref) where trigger_ref is not null and not is_test;
create index if not exists automation_runs_due_idx on public.automation_runs(resume_at) where status in ('running', 'waiting');
create index if not exists automation_runs_subject_idx on public.automation_runs(automation_id, subject_key);

create table if not exists public.automation_run_steps (
  id uuid primary key default gen_random_uuid(),
  run_id uuid not null references public.automation_runs(id) on delete cascade,
  seq int not null,
  node_id text not null,
  node_type text,
  output text,
  data jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  unique (run_id, seq)
);

-- Where each automation's trigger watcher has read up to. Set to "now" on first
-- publish, so publishing never back-fills people unless the publisher asks.
create table if not exists public.automation_watch_cursors (
  automation_id uuid primary key references public.automations(id) on delete cascade,
  trigger_type text not null,
  last_seen_at timestamptz not null,
  updated_at timestamptz not null default now()
);

do $$
declare tbl text;
begin
  foreach tbl in array array['automations','automation_versions','automation_runs','automation_run_steps','automation_watch_cursors'] loop
    execute format('alter table public.%I enable row level security', tbl);
    execute format('drop policy if exists %I on public.%I', tbl || '_super_admin_all', tbl);
    execute format(
      'create policy %I on public.%I for all using (public.is_super_admin()) with check (public.is_super_admin())',
      tbl || '_super_admin_all', tbl);
  end loop;
end $$;

-- Feature switch: off for everyone except super admins (who always pass).
insert into public.feature_flags (key, enabled, description)
values ('automation_canvas.enabled', false, 'MJG Automation Canvas (visual email/SMS automations). Super admins always see it.')
on conflict (key) do nothing;
