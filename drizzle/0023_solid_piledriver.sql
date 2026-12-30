ALTER TABLE "catalog_mutations" DROP CONSTRAINT "catalog_mutations_entry_id_catalog_id_fk";
--> statement-breakpoint
ALTER TABLE "catalog" ADD COLUMN "corrections" jsonb DEFAULT '{}'::jsonb NOT NULL;