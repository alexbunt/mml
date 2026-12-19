CREATE TABLE "explorer_mutations" (
	"user_id" text NOT NULL,
	"id" uuid NOT NULL,
	"explorer_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"payload" text NOT NULL,
	CONSTRAINT "explorer_mutations_user_id_id_pk" PRIMARY KEY("user_id","id")
);
--> statement-breakpoint
CREATE TABLE "media_explorers" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"name" text NOT NULL,
	"position" double precision NOT NULL,
	"collapsed" boolean DEFAULT false NOT NULL,
	"working" jsonb NOT NULL,
	"saved" jsonb NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"updated_at" text NOT NULL,
	CONSTRAINT "media_explorers_version_check" CHECK ("media_explorers"."version" >= 1)
);
--> statement-breakpoint
ALTER TABLE "explorer_mutations" ADD CONSTRAINT "explorer_mutations_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "media_explorers" ADD CONSTRAINT "media_explorers_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "media_explorers_user_position_idx" ON "media_explorers" USING btree ("user_id","position","id");