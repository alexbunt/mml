CREATE TABLE "tracking_mutations" (
  "user_id" text NOT NULL REFERENCES "user"("id") ON DELETE cascade,
  "id" uuid NOT NULL,
  "kind" text NOT NULL,
  "payload" text NOT NULL,
  "entry_ids" uuid[] NOT NULL,
  PRIMARY KEY ("user_id", "id")
);
