CREATE TABLE "metadata_identities" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"type" text NOT NULL,
	"override_name" text,
	CONSTRAINT "metadata_identity_id_type_unique" UNIQUE("id","type"),
	CONSTRAINT "metadata_identity_type_check" CHECK ("metadata_identities"."type" in ('person', 'company', 'classification', 'franchise', 'media_series', 'platform', 'game_mode', 'player_perspective'))
);
--> statement-breakpoint
CREATE TABLE "metadata_redirects" (
	"alias_id" uuid PRIMARY KEY NOT NULL,
	"identity_id" uuid NOT NULL
);
--> statement-breakpoint
CREATE TABLE "metadata_rejections" (
	"source_id" uuid NOT NULL,
	"rejected_source_id" uuid NOT NULL,
	CONSTRAINT "metadata_rejections_source_id_rejected_source_id_pk" PRIMARY KEY("source_id","rejected_source_id")
);
--> statement-breakpoint
CREATE TABLE "metadata_relationships" (
	"source_id" uuid NOT NULL,
	"type" text NOT NULL,
	"entry_id" uuid NOT NULL,
	"role" text NOT NULL,
	"detail" text DEFAULT '' NOT NULL,
	CONSTRAINT "metadata_relationships_source_id_entry_id_role_detail_pk" PRIMARY KEY("source_id","entry_id","role","detail"),
	CONSTRAINT "metadata_relationship_role_check" CHECK (case "metadata_relationships"."type"
    when 'person' then "metadata_relationships"."role" in ('cast', 'crew')
    when 'company' then "metadata_relationships"."role" in ('production_company', 'developer', 'publisher')
    when 'classification' then "metadata_relationships"."role" in ('genre', 'theme')
    when 'franchise' then "metadata_relationships"."role" = 'franchise'
    when 'media_series' then "metadata_relationships"."role" = 'series'
    when 'platform' then "metadata_relationships"."role" = 'platform'
    when 'game_mode' then "metadata_relationships"."role" = 'game_mode'
    when 'player_perspective' then "metadata_relationships"."role" = 'player_perspective'
    else false end)
);
--> statement-breakpoint
CREATE TABLE "metadata_sources" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"identity_id" uuid NOT NULL,
	"type" text NOT NULL,
	"provider" text NOT NULL,
	"scope" text NOT NULL,
	"external_id" text NOT NULL,
	"name" text NOT NULL,
	"aliases" text[] DEFAULT '{}'::text[] NOT NULL,
	"linked_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "metadata_source_id_type_unique" UNIQUE("id","type")
);
--> statement-breakpoint
ALTER TABLE "metadata_redirects" ADD CONSTRAINT "metadata_redirects_identity_id_metadata_identities_id_fk" FOREIGN KEY ("identity_id") REFERENCES "public"."metadata_identities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "metadata_rejections" ADD CONSTRAINT "metadata_rejections_source_id_metadata_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."metadata_sources"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "metadata_rejections" ADD CONSTRAINT "metadata_rejections_rejected_source_id_metadata_sources_id_fk" FOREIGN KEY ("rejected_source_id") REFERENCES "public"."metadata_sources"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "metadata_relationships" ADD CONSTRAINT "metadata_relationships_entry_id_catalog_id_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."catalog"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "metadata_relationships" ADD CONSTRAINT "metadata_relationships_source_id_type_metadata_sources_id_type_fk" FOREIGN KEY ("source_id","type") REFERENCES "public"."metadata_sources"("id","type") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "metadata_sources" ADD CONSTRAINT "metadata_sources_identity_id_type_metadata_identities_id_type_fk" FOREIGN KEY ("identity_id","type") REFERENCES "public"."metadata_identities"("id","type") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "metadata_relationship_entry_idx" ON "metadata_relationships" USING btree ("entry_id");--> statement-breakpoint
CREATE UNIQUE INDEX "metadata_source_ref_idx" ON "metadata_sources" USING btree ("type","provider","scope","external_id");--> statement-breakpoint
CREATE INDEX "metadata_source_identity_idx" ON "metadata_sources" USING btree ("identity_id");