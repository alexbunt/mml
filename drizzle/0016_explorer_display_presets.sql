ALTER TABLE "explorer_preset_preferences" RENAME COLUMN "original_tracked_id" TO "original_default_id";--> statement-breakpoint
ALTER TABLE "explorer_preset_preferences" ADD COLUMN "kind" text DEFAULT 'filter' NOT NULL;--> statement-breakpoint
ALTER TABLE "explorer_preset_preferences" DROP CONSTRAINT "explorer_preset_preferences_pkey";--> statement-breakpoint
ALTER TABLE "explorer_preset_preferences" ADD CONSTRAINT "explorer_preset_preferences_user_id_kind_pk" PRIMARY KEY("user_id","kind");--> statement-breakpoint
ALTER TABLE "explorer_presets" ADD COLUMN "kind" text DEFAULT 'filter' NOT NULL;--> statement-breakpoint
DROP INDEX "explorer_presets_user_title_idx";--> statement-breakpoint
CREATE UNIQUE INDEX "explorer_presets_user_title_idx" ON "explorer_presets" USING btree ("user_id","kind","title_key");--> statement-breakpoint
ALTER TABLE "explorer_preset_preferences" ADD CONSTRAINT "explorer_preset_preferences_kind_check" CHECK ("explorer_preset_preferences"."kind" in ('filter', 'display'));--> statement-breakpoint
ALTER TABLE "explorer_presets" ADD CONSTRAINT "explorer_presets_kind_check" CHECK ("explorer_presets"."kind" in ('filter', 'display'));
