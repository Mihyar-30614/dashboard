CREATE TABLE IF NOT EXISTS metric_hourly (
  app_slug     text NOT NULL,
  metric       text NOT NULL,
  hour_start   timestamptz NOT NULL,
  sample_count bigint NOT NULL CHECK (sample_count > 0),
  value_sum    numeric NOT NULL,
  value_min    double precision NOT NULL,
  value_max    double precision NOT NULL,
  PRIMARY KEY (app_slug, metric, hour_start)
);
