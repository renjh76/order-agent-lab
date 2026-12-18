CREATE TABLE workflows (
  lab TEXT PRIMARY KEY NOT NULL,
  run TEXT NOT NULL,
  seq INTEGER NOT NULL,
  generation INTEGER NOT NULL,
  expires INTEGER NOT NULL,
  token TEXT NOT NULL,
  payload TEXT NOT NULL,
  checksum TEXT NOT NULL
);
--> statement-breakpoint
CREATE INDEX workflow_expiry ON workflows(expires);
