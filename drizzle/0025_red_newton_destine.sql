CREATE TABLE "catalog_removed_references" (
	"provider" text NOT NULL,
	"media_type" text NOT NULL,
	"external_id" text NOT NULL,
	"removed_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "catalog_removed_references_provider_media_type_external_id_pk" PRIMARY KEY("provider","media_type","external_id")
);
