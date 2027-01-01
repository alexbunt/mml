CREATE TABLE "user_display_preference_mutations" (
	"user_id" text NOT NULL,
	"id" uuid NOT NULL,
	"payload" text NOT NULL,
	CONSTRAINT "user_display_preference_mutations_user_id_id_pk" PRIMARY KEY("user_id","id")
);
--> statement-breakpoint
CREATE TABLE "user_display_preferences" (
	"user_id" text PRIMARY KEY NOT NULL,
	"formatting" jsonb NOT NULL,
	"updated_at" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "user_display_preference_mutations" ADD CONSTRAINT "user_display_preference_mutations_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_display_preferences" ADD CONSTRAINT "user_display_preferences_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;