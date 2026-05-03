create extension if not exists pgcrypto;

create table if not exists scanner_settings (
  id text primary key,
  asset text not null,
  scanner_code text not null,
  settings jsonb not null,
  is_default_profile boolean not null default true,
  updated_at timestamptz not null default now()
);

create table if not exists scanner_runs (
  id uuid primary key default gen_random_uuid(),
  scanner_code text not null,
  asset text not null,
  run_type text,
  mode text,
  status text,
  score integer,
  reason text,
  data_calls integer not null default 0,
  started_at timestamptz not null default now(),
  completed_at timestamptz,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create table if not exists latest_state (
  id text primary key,
  asset text not null,
  scanner_code text not null,
  status text not null default 'NO TRADE',
  mode text,
  score integer not null default 0,
  current_session text,
  last_scan_at timestamptz,
  next_scan_at timestamptz,
  active_idea_id uuid,
  details jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

create table if not exists trade_ideas (
  id uuid primary key default gen_random_uuid(),
  asset text not null,
  scanner_code text not null,
  direction text,
  status text not null,
  session_name text,
  score integer,
  entry numeric,
  stop_loss numeric,
  tp1 numeric,
  tp2 numeric,
  tp1_rr numeric,
  tp2_rr numeric,
  sweep_type text,
  trigger_level numeric,
  expires_at timestamptz,
  triggered_at timestamptz,
  closed_at timestamptz,
  outcome text,
  outcome_price numeric,
  ambiguous_candle boolean not null default false,
  fingerprint text unique,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists learning_stats (
  id text primary key,
  asset text not null,
  sample_size integer not null default 0,
  idea_trigger_rate numeric,
  tp1_win_rate numeric,
  tp2_hit_rate numeric,
  expired_rate numeric,
  best_session text,
  best_sweep_type text,
  updated_at timestamptz not null default now(),
  details jsonb not null default '{}'::jsonb
);

create table if not exists learning_recommendations (
  id uuid primary key default gen_random_uuid(),
  asset text not null,
  setting_key text not null,
  current_value jsonb,
  suggested_value jsonb,
  reason text not null,
  confidence text,
  sample_size integer not null default 0,
  status text not null default 'OPEN',
  created_at timestamptz not null default now(),
  applied_at timestamptz
);

create index if not exists scanner_runs_asset_created_idx on scanner_runs (asset, created_at desc);
create index if not exists scanner_runs_status_idx on scanner_runs (status);
create index if not exists trade_ideas_asset_created_idx on trade_ideas (asset, created_at desc);
create index if not exists trade_ideas_asset_status_idx on trade_ideas (asset, status);
create index if not exists trade_ideas_session_idx on trade_ideas (session_name);
create index if not exists learning_recommendations_asset_status_idx on learning_recommendations (asset, status, created_at desc);

alter table scanner_settings enable row level security;
alter table scanner_runs enable row level security;
alter table latest_state enable row level security;
alter table trade_ideas enable row level security;
alter table learning_stats enable row level security;
alter table learning_recommendations enable row level security;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'scanner_settings' and policyname = 'Public read scanner_settings') then
    create policy "Public read scanner_settings" on scanner_settings for select using (true);
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'scanner_runs' and policyname = 'Public read scanner_runs') then
    create policy "Public read scanner_runs" on scanner_runs for select using (true);
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'latest_state' and policyname = 'Public read latest_state') then
    create policy "Public read latest_state" on latest_state for select using (true);
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'trade_ideas' and policyname = 'Public read trade_ideas') then
    create policy "Public read trade_ideas" on trade_ideas for select using (true);
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'learning_stats' and policyname = 'Public read learning_stats') then
    create policy "Public read learning_stats" on learning_stats for select using (true);
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'learning_recommendations' and policyname = 'Public read learning_recommendations') then
    create policy "Public read learning_recommendations" on learning_recommendations for select using (true);
  end if;
end $$;

insert into scanner_settings (id, asset, scanner_code, settings, is_default_profile, updated_at)
values (
  'ethusd',
  'ETH/USD',
  'ethusd-institutional-continuation-sweep-v1',
  '{
    "asset":"ETH/USD",
    "pair":"ETHUSD",
    "symbol":"ETH/USD",
    "londonSession":{"start":"07:00","end":"11:00"},
    "newYorkSession":{"start":"13:30","end":"17:30"},
    "monitorWindows":[{"start":"11:00","end":"13:30"},{"start":"17:30","end":"22:00"}],
    "activeScanIntervalMin":5,
    "monitorScanIntervalMin":5,
    "monitorEnabled":true,
    "weekendMode":"OFF",
    "weekendMaxDailyIdeas":1,
    "tp1RR":1.5,
    "tp2RR":2.5,
    "maxLondonTradeIdeas":1,
    "maxNewYorkTradeIdeas":1,
    "maxDailyTradeIdeas":2,
    "cooldownAfterIdeaMinutes":30,
    "weekdayMinScore":70,
    "weekendMinScore":80,
    "tradeIdeaExpiryMinutes":90,
    "atrBuffer":0.2,
    "learningMode":"RECOMMENDATIONS_ONLY"
  }'::jsonb,
  true,
  now()
)
on conflict (id) do update set
  settings = excluded.settings,
  is_default_profile = true,
  updated_at = now();

insert into latest_state (id, asset, scanner_code, status, mode, score, current_session, details, updated_at)
values (
  'ethusd',
  'ETH/USD',
  'ethusd-institutional-continuation-sweep-v1',
  'NO TRADE',
  'PAUSED',
  0,
  'OFF',
  '{"summary":"Scanner installed. Run Scan Now or wait for the next scheduled function."}'::jsonb,
  now()
)
on conflict (id) do nothing;
