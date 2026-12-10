-- AI image generation (Gemini "Nano Banana 3") for the media library.
-- Settings are a singleton; the API key is stored ENCRYPTED by the app
-- (AES-256-GCM, lib/integrations/secret-box.ts), never returned to the browser.

create table if not exists public.image_generation_settings (
  id smallint primary key default 1 check (id = 1),
  api_key_enc text,
  api_key_last4 text,
  model text not null default 'gemini-nano-banana-3',
  daily_cap integer not null default 50 check (daily_cap >= 0),
  monthly_budget_usd numeric(10,2),
  brand_preamble_enabled boolean not null default true,
  updated_by uuid references public.profiles(id) on delete set null,
  updated_at timestamptz not null default now()
);
insert into public.image_generation_settings (id) values (1) on conflict (id) do nothing;
alter table public.image_generation_settings enable row level security;

create table if not exists public.image_generations (
  id uuid primary key default gen_random_uuid(),
  created_by uuid references public.profiles(id) on delete set null,
  via text not null default 'dashboard',
  kind text not null default 'generate' check (kind in ('generate', 'edit', 'upscale', 'remove_background')),
  prompt text,
  final_prompt text,
  model text not null,
  aspect_ratio text,
  image_size text,
  background text,
  reference_media_ids uuid[] not null default '{}',
  previous_interaction_id text,
  interaction_id text,
  media_asset_id uuid references public.media_assets(id) on delete set null,
  status text not null default 'ok' check (status in ('ok', 'error', 'blocked')),
  error text,
  est_cost_usd numeric(10,4),
  created_at timestamptz not null default now()
);
create index if not exists image_generations_created_at_idx on public.image_generations (created_at desc);
create index if not exists image_generations_media_idx on public.image_generations (media_asset_id);
alter table public.image_generations enable row level security;
