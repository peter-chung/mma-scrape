-- Data stories for fyte-center's /insights page: one row per ufc-data-pipeline
-- insight model (dbt/models/marts/insights), holding that model's rows as a
-- JSON array. Small (tens of rows each) and replaced on every sync. Apply by
-- hand as `postgres`, after 004.

create table fightcenter.insights (
  key        text primary key check (key ~ '^[a-z_]+$'),
  rows       jsonb not null check (jsonb_typeof(rows) = 'array'),
  synced_at  timestamptz not null default now()
);

-- Access: same as 001–003 (public read, full access for the sync).
grant select on fightcenter.insights to anon, authenticated;
grant select, insert, update, delete on fightcenter.insights to fightcenter_sync;

alter table fightcenter.insights enable row level security;

create policy "public read" on fightcenter.insights
  for select to anon, authenticated using (true);
create policy "sync full access" on fightcenter.insights
  for all to fightcenter_sync using (true) with check (true);
