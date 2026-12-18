CREATE TABLE jobs (
  run TEXT PRIMARY KEY NOT NULL,
  lab TEXT NOT NULL,
  generation INTEGER NOT NULL,
  ticket TEXT NOT NULL,
  slot INTEGER NOT NULL,
  digest TEXT NOT NULL,
  priority INTEGER NOT NULL,
  phase TEXT NOT NULL,
  cause TEXT NOT NULL DEFAULT '',
  control INTEGER NOT NULL DEFAULT 0,
  rev INTEGER NOT NULL,
  seq INTEGER NOT NULL,
  created INTEGER NOT NULL,
  started INTEGER,
  finished INTEGER,
  deadline INTEGER NOT NULL,
  expires INTEGER NOT NULL,
  ready INTEGER NOT NULL,
  lease TEXT NOT NULL DEFAULT '',
  until_ms INTEGER NOT NULL DEFAULT 0,
  retries INTEGER NOT NULL DEFAULT 0,
  takeovers INTEGER NOT NULL DEFAULT 0,
  payload TEXT NOT NULL,
  checksum TEXT NOT NULL,
  UNIQUE(lab,ticket,slot)
);
--> statement-breakpoint
CREATE INDEX jobs_dispatch ON jobs(lab,generation,phase,ready);
--> statement-breakpoint
CREATE INDEX jobs_expiry ON jobs(expires);
--> statement-breakpoint
CREATE INDEX jobs_wakeup ON jobs(phase,until_ms,ready);
