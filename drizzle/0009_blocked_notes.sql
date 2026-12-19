ALTER TABLE "catalog" ADD COLUMN "blocked" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
UPDATE "tracking_mutations" SET "payload" = encode(sha256(convert_to("payload", 'UTF8')), 'hex');