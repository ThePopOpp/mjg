-- Steward Analytics: who uses Steward, when, and for how long. Never what was said.
--
-- Neither table has a column that could hold a member's words. `steps` and
-- `tools` are jsonb only so that a repeated report of the same step or tool call
-- overwrites itself instead of counting twice; the application writes numbers and
-- a fixed list of names into them (lib/steward/usage-record.ts).
--
-- Kept 13 months (steward_usage_prune), the same as site analytics.

create table if not exists public.steward_visits (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null references public.profiles(id) on delete cascade,
  started_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  chat_seconds integer not null default 0 check (chat_seconds >= 0),
  blueprint_seconds integer not null default 0 check (blueprint_seconds >= 0),
  more_seconds integer not null default 0 check (more_seconds >= 0),
  device text check (device in ('desktop', 'mobile', 'tablet')),
  is_staff boolean not null default false,
  -- True for visits rebuilt from message times before time tracking existed.
  estimated boolean not null default false
);
create index if not exists steward_visits_profile_idx on public.steward_visits (profile_id, last_seen_at desc);
create index if not exists steward_visits_time_idx on public.steward_visits (started_at desc);

create table if not exists public.steward_turns (
  session_id text not null,
  turn_id text not null,
  profile_id uuid not null references public.profiles(id) on delete cascade,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  status text not null default 'started' check (status in ('started', 'completed', 'failed', 'cancelled')),
  steps jsonb not null default '{}'::jsonb,
  tools jsonb not null default '{}'::jsonb,
  is_staff boolean not null default false,
  primary key (session_id, turn_id)
);
create index if not exists steward_turns_profile_idx on public.steward_turns (profile_id, started_at desc);
create index if not exists steward_turns_time_idx on public.steward_turns (started_at desc);

-- Server only: no policies, so neither anon nor authenticated can read or write.
alter table public.steward_visits enable row level security;
alter table public.steward_turns enable row level security;
revoke all on public.steward_visits, public.steward_turns from anon, authenticated;

-- One "still here" signal. Time credited is the gap since the last signal from
-- ANY of the member's tabs, so two tabs never count twice. At most 45 seconds a
-- signal; a gap over 75 seconds means they were away, and earns nothing.
create or replace function public.steward_heartbeat(p_profile uuid, p_area text, p_device text)
returns void language plpgsql security definer set search_path = public as $$
declare v record; gap numeric; credit integer := 0; staff boolean; ts timestamptz;
begin
  if p_area not in ('chat', 'blueprint', 'more') then return; end if;
  perform pg_advisory_xact_lock(hashtextextended('steward_heartbeat:' || p_profile::text, 0));
  -- After the lock, so a signal that waited is timed from when it ran.
  ts := clock_timestamp();
  select role in ('super_admin', 'admin') into staff from profiles where id = p_profile;
  if staff is null then return; end if;
  select id, last_seen_at into v from steward_visits
    where profile_id = p_profile and not estimated order by last_seen_at desc limit 1;
  if v.id is null or ts - v.last_seen_at > interval '30 minutes' then
    insert into steward_visits (profile_id, started_at, last_seen_at, device, is_staff)
    values (p_profile, ts, ts, p_device, staff);
    return;
  end if;
  gap := extract(epoch from ts - v.last_seen_at);
  if gap <= 75 then credit := least(gap, 45)::integer; end if;
  update steward_visits set
    last_seen_at = ts,
    chat_seconds = chat_seconds + case when p_area = 'chat' then credit else 0 end,
    blueprint_seconds = blueprint_seconds + case when p_area = 'blueprint' then credit else 0 end,
    more_seconds = more_seconds + case when p_area = 'more' then credit else 0 end
  where id = v.id;
end $$;

-- One event from a Steward reply. Safe in any order and safe to repeat. Returns
-- false (and writes nothing) if the session is recorded as someone else's.
create or replace function public.steward_usage_record(
  p_profile uuid, p_session text, p_turn text, p_at timestamptz, p_status text, p_steps jsonb, p_tools jsonb
) returns boolean language plpgsql security definer set search_path = public as $$
declare staff boolean; owner uuid;
begin
  select profile_id into owner from steward_session_owners where session_id = p_session;
  -- No row yet is normal: a first reply can start before ownership is stored.
  if owner is not null and owner <> p_profile then return false; end if;
  select role in ('super_admin', 'admin') into staff from profiles where id = p_profile;
  if staff is null then return false; end if;

  insert into steward_turns as t (session_id, turn_id, profile_id, started_at, finished_at, status, steps, tools, is_staff)
  values (p_session, p_turn, p_profile, p_at, case when p_status <> 'started' then p_at end, p_status, p_steps, p_tools, staff)
  on conflict (session_id, turn_id) do update set
    started_at = least(t.started_at, excluded.started_at),
    finished_at = coalesce(excluded.finished_at, t.finished_at),
    status = case when excluded.status = 'started' then t.status else excluded.status end,
    steps = t.steps || excluded.steps,
    tools = t.tools || excluded.tools
  where t.profile_id = excluded.profile_id;

  -- Every chat reaches the member's list, even if they leave before the first
  -- reply ends. Their browser fills in the title; this never sees their words.
  insert into steward_conversations as c (profile_id, session_id, title, started_at, last_active_at)
  values (p_profile, p_session, 'New conversation', p_at, p_at)
  on conflict (session_id) do update set last_active_at = greatest(c.last_active_at, excluded.last_active_at)
  where c.profile_id = excluded.profile_id;
  return true;
end $$;

create or replace function public.steward_usage_prune()
returns table (visits_deleted bigint, turns_deleted bigint) language plpgsql security definer set search_path = public as $$
declare a bigint; b bigint;
begin
  delete from steward_visits where last_seen_at < now() - interval '13 months';
  get diagnostics a = row_count;
  delete from steward_turns where started_at < now() - interval '13 months';
  get diagnostics b = row_count;
  return query select a, b;
end $$;

revoke all on function public.steward_heartbeat(uuid, text, text) from public, anon, authenticated;
revoke all on function public.steward_usage_record(uuid, text, text, timestamptz, text, jsonb, jsonb) from public, anon, authenticated;
revoke all on function public.steward_usage_prune() from public, anon, authenticated;
grant execute on function public.steward_heartbeat(uuid, text, text) to service_role;
grant execute on function public.steward_usage_record(uuid, text, text, timestamptz, text, jsonb, jsonb) to service_role;
grant execute on function public.steward_usage_prune() to service_role;
