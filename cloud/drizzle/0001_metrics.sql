CREATE TABLE observations (
  seq INTEGER PRIMARY KEY,
  lab TEXT NOT NULL,
  at INTEGER NOT NULL,
  event TEXT NOT NULL
);
--> statement-breakpoint
CREATE INDEX observations_by_visitor ON observations(lab, seq);
--> statement-breakpoint
CREATE INDEX observations_expiry ON observations(at);
