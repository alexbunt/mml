CREATE TABLE "explorer_field_mutations" (
	"user_id" text NOT NULL,
	"id" uuid NOT NULL,
	"payload" text NOT NULL,
	CONSTRAINT "explorer_field_mutations_user_id_id_pk" PRIMARY KEY("user_id","id")
);
--> statement-breakpoint
CREATE TABLE "explorer_field_overrides" (
	"user_id" text NOT NULL,
	"field_id" text NOT NULL,
	"enabled" boolean NOT NULL,
	CONSTRAINT "explorer_field_overrides_user_id_field_id_pk" PRIMARY KEY("user_id","field_id")
);
--> statement-breakpoint
ALTER TABLE "explorer_field_mutations" ADD CONSTRAINT "explorer_field_mutations_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "explorer_field_overrides" ADD CONSTRAINT "explorer_field_overrides_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;