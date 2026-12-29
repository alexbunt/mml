CREATE TABLE "catalog_block_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"catalog_id" uuid,
	"provider" text,
	"media_type" text,
	"external_id" text,
	"blocked_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "catalog_block_events_catalog_idx" ON "catalog_block_events" USING btree ("catalog_id","blocked_at");--> statement-breakpoint
CREATE INDEX "catalog_block_events_reference_idx" ON "catalog_block_events" USING btree ("provider","media_type","external_id","blocked_at");