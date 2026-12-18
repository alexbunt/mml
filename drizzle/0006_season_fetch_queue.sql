CREATE TABLE "season_fetch_queue" (
	"season_id" uuid PRIMARY KEY NOT NULL,
	"series_id" uuid NOT NULL,
	"tmdb_series_id" integer NOT NULL,
	"season_number" integer NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_error" text
);
--> statement-breakpoint
ALTER TABLE "season_fetch_queue" ADD CONSTRAINT "season_fetch_queue_season_id_catalog_id_fk" FOREIGN KEY ("season_id") REFERENCES "public"."catalog"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "season_fetch_queue" ADD CONSTRAINT "season_fetch_queue_series_id_catalog_id_fk" FOREIGN KEY ("series_id") REFERENCES "public"."catalog"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "season_fetch_queue_due_idx" ON "season_fetch_queue" USING btree ("next_attempt_at","created_at","season_number");--> statement-breakpoint
CREATE INDEX "season_fetch_queue_series_idx" ON "season_fetch_queue" USING btree ("series_id");