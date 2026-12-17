-- Test runs play the current DRAFT (not a published version), so they carry their
-- own copy of the flow and have no version. Real runs always pin a version.
alter table public.automation_runs alter column version_id drop not null;
alter table public.automation_runs add column if not exists definition jsonb;
alter table public.automation_runs drop constraint if exists automation_runs_version_or_test;
alter table public.automation_runs add constraint automation_runs_version_or_test
  check (version_id is not null or (is_test and definition is not null));
