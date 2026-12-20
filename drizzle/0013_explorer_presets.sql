CREATE TABLE "catalog_merge_aliases" (
	"alias_id" uuid PRIMARY KEY NOT NULL,
	"entry_id" uuid NOT NULL
);
--> statement-breakpoint
CREATE TABLE "explorer_preset_mutations" (
	"user_id" text NOT NULL,
	"id" uuid NOT NULL,
	"payload" text NOT NULL,
	CONSTRAINT "explorer_preset_mutations_user_id_id_pk" PRIMARY KEY("user_id","id")
);
--> statement-breakpoint
CREATE TABLE "explorer_preset_preferences" (
	"user_id" text PRIMARY KEY NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"original_tracked_id" uuid,
	"default_id" uuid,
	CONSTRAINT "explorer_preset_preferences_revision_check" CHECK ("explorer_preset_preferences"."revision" >= 1)
);
--> statement-breakpoint
CREATE TABLE "explorer_presets" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"title" text NOT NULL,
	"title_key" text NOT NULL,
	"config" jsonb NOT NULL,
	CONSTRAINT "explorer_presets_title_check" CHECK (length(btrim("explorer_presets"."title")) > 0)
);
--> statement-breakpoint
CREATE TABLE "hidden_catalog_entries" (
	"user_id" text NOT NULL,
	"entry_id" uuid NOT NULL,
	CONSTRAINT "hidden_catalog_entries_user_id_entry_id_pk" PRIMARY KEY("user_id","entry_id")
);
--> statement-breakpoint
ALTER TABLE "explorer_preset_mutations" ADD CONSTRAINT "explorer_preset_mutations_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "explorer_preset_preferences" ADD CONSTRAINT "explorer_preset_preferences_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "explorer_presets" ADD CONSTRAINT "explorer_presets_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hidden_catalog_entries" ADD CONSTRAINT "hidden_catalog_entries_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hidden_catalog_entries" ADD CONSTRAINT "hidden_catalog_entries_entry_id_catalog_id_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."catalog"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "explorer_presets_user_title_idx" ON "explorer_presets" USING btree ("user_id","title_key");--> statement-breakpoint
ALTER TABLE "explorer_mutations" DROP COLUMN "kind";--> statement-breakpoint
ALTER TABLE "media_explorers" DROP COLUMN "saved";--> statement-breakpoint
UPDATE "media_explorers"
SET "working" = "working" || '{"version":2,"membership":"tracked","selectedIds":null}'::jsonb
WHERE "working"->>'version' = '1';