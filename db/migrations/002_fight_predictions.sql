-- Fight-outcome predictions from ufc-data-pipeline's nightly model (ml/predict.py),
-- synced from BigQuery after each run. Apply by hand as `postgres`, after 001.

-- One row per fight: the red corner's (corner 1) win probability.
create table fightcenter.fight_predictions (
  fight_id         text primary key references fightcenter.fights (fight_id) on delete cascade,
  -- Corners as the model saw them. If a fight's matchup changes after the
  -- prediction, these stop matching fight_stats and the prediction shouldn't be shown.
  red_fighter_id   text not null,
  blue_fighter_id  text not null,
  red_win_prob     double precision not null check (red_win_prob between 0 and 1),
  -- pre_fight: the model's latest prediction made before the fight (upcoming
  --   fights, and completed fights it predicted live);
  -- backtest: a completed fight scored by a model trained only on earlier
  --   fights (the backtest period, before live predictions began)
  kind             text not null check (kind in ('pre_fight', 'backtest')),
  model_version    text not null,
  predicted_at     timestamptz not null,
  synced_at        timestamptz not null default now()
);

-- One row per nightly model run: how it scored on its backtest.
create table fightcenter.model_metrics (
  run_at                   timestamptz primary key,
  model_version            text not null,
  test_start               date,
  test_end                 date,
  test_fights              integer,
  accuracy                 double precision,
  log_loss                 double precision,
  brier                    double precision,
  baseline_red_accuracy    double precision,  -- how often the red corner won in the test period
  experienced_test_fights  integer,           -- test fights where both had 3+ UFC fights
  experienced_accuracy     double precision,
  final_train_fights       integer,
  upcoming_fights          integer,
  synced_at                timestamptz not null default now()
);

-- Access: same as 001 (001's default privileges cover new tables created by
-- postgres, but grant explicitly so this doesn't depend on who runs it).
grant select on fightcenter.fight_predictions, fightcenter.model_metrics to anon, authenticated;
grant select, insert, update, delete on fightcenter.fight_predictions, fightcenter.model_metrics
  to fightcenter_sync;

alter table fightcenter.fight_predictions enable row level security;
alter table fightcenter.model_metrics     enable row level security;

create policy "public read" on fightcenter.fight_predictions for select to anon, authenticated using (true);
create policy "public read" on fightcenter.model_metrics     for select to anon, authenticated using (true);

create policy "sync full access" on fightcenter.fight_predictions for all to fightcenter_sync using (true) with check (true);
create policy "sync full access" on fightcenter.model_metrics     for all to fightcenter_sync using (true) with check (true);
