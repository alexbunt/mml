CREATE TABLE "explorer_layout_mutations" (
	"user_id" text NOT NULL,
	"id" uuid NOT NULL,
	"payload" text NOT NULL,
	CONSTRAINT "explorer_layout_mutations_user_id_id_pk" PRIMARY KEY("user_id","id")
);
--> statement-breakpoint
CREATE TABLE "explorer_layouts" (
	"user_id" text PRIMARY KEY NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "explorer_layouts_revision_check" CHECK ("explorer_layouts"."revision" >= 1)
);
--> statement-breakpoint
ALTER TABLE "explorer_layout_mutations" ADD CONSTRAINT "explorer_layout_mutations_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "explorer_layouts" ADD CONSTRAINT "explorer_layouts_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;