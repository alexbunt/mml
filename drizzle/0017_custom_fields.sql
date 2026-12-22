CREATE TABLE "custom_field_definitions" (
	"user_id" text NOT NULL,
	"id" uuid NOT NULL,
	"label" text NOT NULL,
	"type" text NOT NULL,
	"media_types" text[],
	"currency" text,
	"position" integer NOT NULL,
	"version" integer NOT NULL,
	CONSTRAINT "custom_field_definitions_user_id_id_pk" PRIMARY KEY("user_id","id"),
	CONSTRAINT "custom_field_definitions_version_check" CHECK ("custom_field_definitions"."version" >= 0),
	CONSTRAINT "custom_field_definitions_position_check" CHECK ("custom_field_definitions"."position" >= 0)
);
--> statement-breakpoint
CREATE TABLE "custom_field_ids" (
	"user_id" text NOT NULL,
	"id" uuid NOT NULL,
	CONSTRAINT "custom_field_ids_user_id_id_pk" PRIMARY KEY("user_id","id")
);
--> statement-breakpoint
CREATE TABLE "custom_field_mutation_parts" (
	"user_id" text NOT NULL,
	"mutation_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"field_id" uuid NOT NULL,
	"entry_id" uuid,
	"response" jsonb NOT NULL,
	CONSTRAINT "custom_field_mutation_parts_user_id_mutation_id_position_pk" PRIMARY KEY("user_id","mutation_id","position")
);
--> statement-breakpoint
CREATE TABLE "custom_field_mutations" (
	"user_id" text NOT NULL,
	"id" uuid NOT NULL,
	"payload" text NOT NULL,
	"kind" text NOT NULL,
	"part_count" integer NOT NULL,
	"affected_entries" integer,
	CONSTRAINT "custom_field_mutations_user_id_id_pk" PRIMARY KEY("user_id","id")
);
--> statement-breakpoint
CREATE TABLE "custom_field_options" (
	"user_id" text NOT NULL,
	"field_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"label" text NOT NULL,
	"position" integer NOT NULL,
	CONSTRAINT "custom_field_options_user_id_field_id_id_pk" PRIMARY KEY("user_id","field_id","id"),
	CONSTRAINT "custom_field_options_position_check" CHECK ("custom_field_options"."position" >= 0)
);
--> statement-breakpoint
CREATE TABLE "custom_field_values" (
	"user_id" text NOT NULL,
	"entry_id" uuid NOT NULL,
	"field_id" uuid NOT NULL,
	"value" jsonb,
	"version" integer NOT NULL,
	CONSTRAINT "custom_field_values_user_id_entry_id_field_id_pk" PRIMARY KEY("user_id","entry_id","field_id"),
	CONSTRAINT "custom_field_values_version_check" CHECK ("custom_field_values"."version" >= 0)
);
--> statement-breakpoint
ALTER TABLE "custom_field_definitions" ADD CONSTRAINT "custom_field_definitions_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "custom_field_ids" ADD CONSTRAINT "custom_field_ids_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "custom_field_mutation_parts" ADD CONSTRAINT "custom_field_mutation_parts_entry_id_catalog_id_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."catalog"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "custom_field_mutation_parts" ADD CONSTRAINT "custom_field_mutation_parts_user_id_mutation_id_custom_field_mutations_user_id_id_fk" FOREIGN KEY ("user_id","mutation_id") REFERENCES "public"."custom_field_mutations"("user_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "custom_field_mutation_parts" ADD CONSTRAINT "custom_field_mutation_parts_user_id_field_id_custom_field_definitions_user_id_id_fk" FOREIGN KEY ("user_id","field_id") REFERENCES "public"."custom_field_definitions"("user_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "custom_field_mutations" ADD CONSTRAINT "custom_field_mutations_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "custom_field_options" ADD CONSTRAINT "custom_field_options_user_id_field_id_custom_field_definitions_user_id_id_fk" FOREIGN KEY ("user_id","field_id") REFERENCES "public"."custom_field_definitions"("user_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "custom_field_values" ADD CONSTRAINT "custom_field_values_entry_id_catalog_id_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."catalog"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "custom_field_values" ADD CONSTRAINT "custom_field_values_user_id_field_id_custom_field_definitions_user_id_id_fk" FOREIGN KEY ("user_id","field_id") REFERENCES "public"."custom_field_definitions"("user_id","id") ON DELETE cascade ON UPDATE no action;