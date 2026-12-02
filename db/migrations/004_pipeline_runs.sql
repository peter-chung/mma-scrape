-- One row per sync run, for fyte-center's /status page: when it ran, how it
-- went, the dbt build it followed and what it wrote. Apply by hand as
-- `postgres`, after 003.

create table fightcenter.pipeline_runs (
  id            bigint generated always as identity primary key,
  started_at    timestamptz not null,
  finished_at   timestamptz not null,
  -- success: everything synced; partial: fights synced but predictions or
  -- ESPN segments had problems; failed: the fights sync itself failed
  status        text not null check (status in ('success', 'partial', 'failed')),
  -- pipeline: ufc-data-pipeline's nightly workflow; cron: cron-job.org's
  -- backup call; manual: scripts/sync.js
  trigger       text not null check (trigger in ('pipeline', 'cron', 'manual')),
  github_run_id bigint,
  -- From the pipeline: models built, tests passed/warned/failed, source
  -- freshness and the latest scrape time. Null for cron and manual runs.
  dbt           jsonb,
  -- Row counts the sync wrote (see runSync's summary).
  summary       jsonb,
  -- Kept out of the public API: see the column grant below.
  error         text
);

create index pipeline_runs_started_at_idx on fightcenter.pipeline_runs (started_at desc);

-- Access. The site reads every column except `error`, which can hold
-- internal details. 001's default privileges already gave anon a table-wide
-- SELECT on this new table, which a column revoke can't narrow, so revoke
-- that and grant the public columns one by one. (Queries must then name
-- their columns: `select=*` is refused.)
revoke select on fightcenter.pipeline_runs from anon, authenticated;
grant select (id, started_at, finished_at, status, trigger, github_run_id, dbt, summary)
  on fightcenter.pipeline_runs to anon, authenticated;
grant select, insert, delete on fightcenter.pipeline_runs to fightcenter_sync;

alter table fightcenter.pipeline_runs enable row level security;

create policy "public read" on fightcenter.pipeline_runs
  for select to anon, authenticated using (true);
create policy "sync full access" on fightcenter.pipeline_runs
  for all to fightcenter_sync using (true) with check (true);
