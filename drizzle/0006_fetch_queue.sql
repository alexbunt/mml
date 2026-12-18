CREATE TABLE "fetch_jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"dedupe_key" text NOT NULL,
	"provider" text NOT NULL,
	"endpoint" text NOT NULL,
	"kind" text NOT NULL,
	"subject_id" uuid,
	"parent_id" uuid,
	"label" text DEFAULT '' NOT NULL,
	"payload" jsonb NOT NULL,
	"priority" integer DEFAULT 50 NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"generation" integer DEFAULT 1 NOT NULL,
	"lease_token" uuid,
	"leased_until" timestamp with time zone,
	"attempts" integer DEFAULT 0 NOT NULL,
	"max_attempts" integer DEFAULT 5 NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "fetch_providers" (
	"provider" text PRIMARY KEY NOT NULL,
	"paused" boolean DEFAULT false NOT NULL,
	"cooldown_until" timestamp with time zone,
	"last_error" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "fetch_jobs" ADD CONSTRAINT "fetch_jobs_subject_id_catalog_id_fk" FOREIGN KEY ("subject_id") REFERENCES "public"."catalog"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fetch_jobs" ADD CONSTRAINT "fetch_jobs_parent_id_catalog_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."catalog"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "fetch_jobs_dedupe_key_idx" ON "fetch_jobs" USING btree ("dedupe_key");--> statement-breakpoint
CREATE INDEX "fetch_jobs_claim_idx" ON "fetch_jobs" USING btree ("provider","status","priority","next_attempt_at","created_at");--> statement-breakpoint
CREATE INDEX "fetch_jobs_parent_idx" ON "fetch_jobs" USING btree ("parent_id");