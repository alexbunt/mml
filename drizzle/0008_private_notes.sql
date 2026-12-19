CREATE TABLE "private_notes" (
	"user_id" text NOT NULL,
	"entry_id" uuid NOT NULL,
	"notes" text NOT NULL,
	"version" integer NOT NULL,
	CONSTRAINT "private_notes_user_id_entry_id_pk" PRIMARY KEY("user_id","entry_id")
);
--> statement-breakpoint
ALTER TABLE "private_notes" ADD CONSTRAINT "private_notes_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "private_notes" ADD CONSTRAINT "private_notes_entry_id_catalog_id_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."catalog"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
INSERT INTO "private_notes" ("user_id", "entry_id", "notes", "version")
SELECT "user_id", "entry_id", "notes", 1 FROM "tracking" WHERE "notes" <> '';
--> statement-breakpoint
ALTER TABLE "tracking" DROP COLUMN "notes";