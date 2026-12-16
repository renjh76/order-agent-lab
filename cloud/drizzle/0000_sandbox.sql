CREATE TABLE labs (
  id TEXT PRIMARY KEY NOT NULL,
  rev INTEGER NOT NULL,
  body TEXT NOT NULL,
  expires INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX labs_expiry ON labs(expires);
--> statement-breakpoint
CREATE TABLE requests (
  lab TEXT NOT NULL,
  rid TEXT NOT NULL,
  digest TEXT NOT NULL,
  created INTEGER NOT NULL,
  outcome TEXT,
  PRIMARY KEY(lab,rid)
);
--> statement-breakpoint
CREATE INDEX req_expiry ON requests(created);
--> statement-breakpoint
CREATE TABLE credits (
  ticket TEXT PRIMARY KEY NOT NULL,
  visitor TEXT NOT NULL,
  network TEXT NOT NULL,
  day TEXT NOT NULL
);
--> statement-breakpoint
CREATE TABLE windows (
  k TEXT PRIMARY KEY NOT NULL,
  hits INTEGER NOT NULL,
  expires INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX win_expiry ON windows(expires);
