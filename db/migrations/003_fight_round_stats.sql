-- Per-round stats for each fighter in a fight, from ufc-data-pipeline's
-- fct_fight_rounds. Apply by hand as `postgres`, after 002.

-- One row per fighter per round. Tied to the fighter's fight_stats row, so
-- when the sync replaces a fight's fight_stats, its rounds go with them.
create table fightcenter.fight_round_stats (
  fight_id                text not null,
  fighter_id              text not null,
  corner                  smallint not null check (corner in (1, 2)),
  round                   smallint not null check (round between 1 and 10),
  knockdowns              integer,
  sig_str_landed          integer,
  sig_str_attempted       integer,
  total_str_landed        integer,
  total_str_attempted     integer,
  td_landed               integer,
  td_attempted            integer,
  sub_attempts            integer,
  reversals               integer,
  control_time_seconds    integer,
  head_str_landed         integer,
  head_str_attempted      integer,
  body_str_landed         integer,
  body_str_attempted      integer,
  leg_str_landed          integer,
  leg_str_attempted       integer,
  distance_str_landed     integer,
  distance_str_attempted  integer,
  clinch_str_landed       integer,
  clinch_str_attempted    integer,
  ground_str_landed       integer,
  ground_str_attempted    integer,
  synced_at               timestamptz not null default now(),
  primary key (fight_id, corner, round),
  foreign key (fight_id, fighter_id)
    references fightcenter.fight_stats (fight_id, fighter_id) on delete cascade
);

-- Access: same as 001 and 002 (grant explicitly so this doesn't depend on who runs it).
grant select on fightcenter.fight_round_stats to anon, authenticated;
grant select, insert, update, delete on fightcenter.fight_round_stats to fightcenter_sync;

alter table fightcenter.fight_round_stats enable row level security;

create policy "public read" on fightcenter.fight_round_stats
  for select to anon, authenticated using (true);
create policy "sync full access" on fightcenter.fight_round_stats
  for all to fightcenter_sync using (true) with check (true);
