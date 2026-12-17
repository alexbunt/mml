CREATE TABLE "catalog_references" (
	"catalog_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"media_type" text NOT NULL,
	"external_id" text NOT NULL,
	CONSTRAINT "catalog_references_provider_media_type_external_id_pk" PRIMARY KEY("provider","media_type","external_id")
);
--> statement-breakpoint
ALTER TABLE "catalog_references" ADD CONSTRAINT "catalog_references_catalog_id_catalog_id_fk" FOREIGN KEY ("catalog_id") REFERENCES "public"."catalog"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "catalog_references_catalog_id_idx" ON "catalog_references" USING btree ("catalog_id");--> statement-breakpoint
ALTER TABLE "catalog" ADD COLUMN "format" text;--> statement-breakpoint
ALTER TABLE "catalog" ADD COLUMN "classifications" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "catalog" ADD COLUMN "metadata" jsonb;--> statement-breakpoint
ALTER TABLE "catalog" ADD COLUMN "revision" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
UPDATE "catalog"
SET "format" = 'movie',
    "metadata" = jsonb_build_object('runtime', "runtime");
--> statement-breakpoint
ALTER TABLE "catalog" ALTER COLUMN "format" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "catalog" ALTER COLUMN "metadata" SET NOT NULL;--> statement-breakpoint
INSERT INTO "catalog_references" ("catalog_id", "provider", "media_type", "external_id")
SELECT "id", 'tmdb', 'movie', "tmdb_id"::text
FROM "catalog"
WHERE "tmdb_id" IS NOT NULL;
--> statement-breakpoint
ALTER TABLE "catalog" DROP CONSTRAINT "catalog_tmdb_id_unique";--> statement-breakpoint
ALTER TABLE "catalog" DROP COLUMN "tmdb_id";--> statement-breakpoint
ALTER TABLE "catalog" DROP COLUMN "runtime";--> statement-breakpoint
ALTER TABLE "movies" RENAME TO "tracking";--> statement-breakpoint
ALTER TABLE "tracking" RENAME COLUMN "id" TO "entry_id";--> statement-breakpoint
ALTER TABLE "tracking" RENAME CONSTRAINT "movies_user_id_id_pk" TO "tracking_user_id_entry_id_pk";--> statement-breakpoint
ALTER TABLE "tracking" RENAME CONSTRAINT "movies_user_id_user_id_fk" TO "tracking_user_id_user_id_fk";--> statement-breakpoint
ALTER TABLE "tracking" RENAME CONSTRAINT "movies_id_catalog_id_fk" TO "tracking_entry_id_catalog_id_fk";--> statement-breakpoint
UPDATE "tracking"
SET "status" = 'in-progress'
WHERE "status" = 'watching';
--> statement-breakpoint
ALTER TABLE "tracking" ALTER COLUMN "progress" TYPE jsonb USING jsonb_build_object('format', 'movie', 'minutes', "progress");
