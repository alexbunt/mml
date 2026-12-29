CREATE TABLE "candidate_blocks" (
	"provider" text NOT NULL,
	"media_type" text NOT NULL,
	"external_id" text NOT NULL,
	"title" text NOT NULL,
	"normalized_title" text NOT NULL,
	"year" integer,
	"allow_manual" boolean DEFAULT false NOT NULL,
	CONSTRAINT "candidate_blocks_provider_media_type_external_id_pk" PRIMARY KEY("provider","media_type","external_id")
);
