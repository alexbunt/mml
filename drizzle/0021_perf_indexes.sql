DROP INDEX "fetch_jobs_claim_idx";--> statement-breakpoint
CREATE INDEX "catalog_blocked_idx" ON "catalog" USING btree ("id") WHERE "catalog"."blocked";--> statement-breakpoint
CREATE INDEX "catalog_merge_aliases_entry_id_idx" ON "catalog_merge_aliases" USING btree ("entry_id");--> statement-breakpoint
CREATE INDEX "fetch_jobs_running_lease_idx" ON "fetch_jobs" USING btree ("provider","leased_until") WHERE "fetch_jobs"."status" = 'running';--> statement-breakpoint
CREATE INDEX "fetch_jobs_subject_id_idx" ON "fetch_jobs" USING btree ("subject_id") WHERE "fetch_jobs"."subject_id" is not null;--> statement-breakpoint
CREATE INDEX "fetch_jobs_claim_idx" ON "fetch_jobs" USING btree ("provider","status","priority" DESC NULLS FIRST,"next_attempt_at","created_at");