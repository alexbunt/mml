ALTER TABLE "catalog_mutations" ADD COLUMN "kind" text;--> statement-breakpoint
ALTER TABLE "catalog_mutations" ADD COLUMN "payload" text;--> statement-breakpoint
ALTER TABLE "ownership_mutations" ADD COLUMN "payload" text;--> statement-breakpoint
CREATE INDEX "custom_field_mutation_parts_entry_id_idx" ON "custom_field_mutation_parts" USING btree ("entry_id") WHERE "custom_field_mutation_parts"."entry_id" is not null;--> statement-breakpoint
CREATE INDEX "custom_field_mutation_parts_user_field_idx" ON "custom_field_mutation_parts" USING btree ("user_id","field_id");--> statement-breakpoint
CREATE INDEX "custom_field_values_entry_id_idx" ON "custom_field_values" USING btree ("entry_id");--> statement-breakpoint
CREATE INDEX "custom_field_values_user_field_idx" ON "custom_field_values" USING btree ("user_id","field_id");--> statement-breakpoint
CREATE INDEX "catalog_volume_id_idx" ON "catalog" USING btree ("volume_id") WHERE "catalog"."volume_id" is not null;--> statement-breakpoint
CREATE INDEX "catalog_mutations_entry_id_idx" ON "catalog_mutations" USING btree ("entry_id");--> statement-breakpoint
CREATE INDEX "hidden_catalog_entries_entry_id_idx" ON "hidden_catalog_entries" USING btree ("entry_id");--> statement-breakpoint
CREATE INDEX "ownership_edition_id_idx" ON "ownership" USING btree ("edition_id");--> statement-breakpoint
CREATE INDEX "private_notes_entry_id_idx" ON "private_notes" USING btree ("entry_id");--> statement-breakpoint
CREATE INDEX "tracking_entry_id_idx" ON "tracking" USING btree ("entry_id");--> statement-breakpoint
ALTER TABLE "tracking" DROP COLUMN "last_mutation_id";