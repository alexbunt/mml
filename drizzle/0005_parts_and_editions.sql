CREATE TABLE "editions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"entry_id" uuid NOT NULL,
	"title" text NOT NULL,
	"runtime" integer,
	"pages" integer,
	"identifiers" text[]
);
--> statement-breakpoint
CREATE TABLE "ownership" (
	"user_id" text NOT NULL,
	"edition_id" uuid NOT NULL,
	CONSTRAINT "ownership_user_id_edition_id_pk" PRIMARY KEY("user_id","edition_id")
);
--> statement-breakpoint
CREATE TABLE "ownership_mutations" (
	"user_id" text NOT NULL,
	"id" uuid NOT NULL,
	CONSTRAINT "ownership_mutations_user_id_id_pk" PRIMARY KEY("user_id","id")
);
--> statement-breakpoint
ALTER TABLE "catalog" ADD COLUMN "parent_id" uuid GENERATED ALWAYS AS ((metadata ->> 'parentId')::uuid) STORED;--> statement-breakpoint
ALTER TABLE "catalog" ADD COLUMN "volume_id" uuid GENERATED ALWAYS AS ((metadata ->> 'volumeId')::uuid) STORED;--> statement-breakpoint
ALTER TABLE "editions" ADD CONSTRAINT "editions_entry_id_catalog_id_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."catalog"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ownership" ADD CONSTRAINT "ownership_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ownership" ADD CONSTRAINT "ownership_edition_id_editions_id_fk" FOREIGN KEY ("edition_id") REFERENCES "public"."editions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ownership_mutations" ADD CONSTRAINT "ownership_mutations_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "editions_entry_id_idx" ON "editions" USING btree ("entry_id");--> statement-breakpoint
ALTER TABLE "catalog" ADD CONSTRAINT "catalog_parent_id_catalog_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."catalog"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalog" ADD CONSTRAINT "catalog_volume_id_catalog_id_fk" FOREIGN KEY ("volume_id") REFERENCES "public"."catalog"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "catalog_part_address_idx" ON "catalog" USING btree ("parent_id","format",(metadata -> 'number')) WHERE "catalog"."parent_id" is not null;--> statement-breakpoint
ALTER TABLE "catalog" ADD CONSTRAINT "catalog_part_address_check" CHECK (case
        when "catalog"."format" in ('season', 'episode', 'volume', 'chapter', 'issue') then
          "catalog"."parent_id" is not null
          and case when jsonb_typeof("catalog"."metadata" -> 'number') = 'number' then
            ("catalog"."metadata" -> 'number')::numeric >= 0
            and mod(("catalog"."metadata" -> 'number')::numeric, 1) = 0
          else false end
        else "catalog"."parent_id" is null
      end);--> statement-breakpoint
ALTER TABLE "catalog" ADD CONSTRAINT "catalog_volume_link_check" CHECK ("catalog"."volume_id" is null or "catalog"."format" in ('chapter', 'issue'));