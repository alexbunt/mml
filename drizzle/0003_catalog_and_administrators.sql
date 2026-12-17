-- Never publish legacy personal metadata as a shared catalog without consent.
LOCK TABLE "movies" IN ACCESS EXCLUSIVE MODE;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "movies") THEN
    RAISE EXCEPTION 'Catalog migration requires an empty legacy movies table; existing data was not changed.';
  END IF;
END;
$$;
--> statement-breakpoint
CREATE TABLE "mml_administration" (
	"singleton" boolean PRIMARY KEY DEFAULT true NOT NULL,
	"bootstrap_pending" boolean NOT NULL,
	"administrator_count" integer,
	CONSTRAINT "mml_administration_singleton" CHECK ("mml_administration"."singleton"),
	CONSTRAINT "mml_last_administrator" CHECK ("mml_administration"."administrator_count" > 0)
);
--> statement-breakpoint
CREATE TABLE "catalog" (
	"id" uuid PRIMARY KEY NOT NULL,
	"title" text NOT NULL,
	"year" integer,
	"tmdb_id" integer,
	"poster" text,
	"overview" text NOT NULL,
	"runtime" integer,
	CONSTRAINT "catalog_tmdb_id_unique" UNIQUE("tmdb_id")
);
--> statement-breakpoint
CREATE TABLE "catalog_mutations" (
	"user_id" text NOT NULL,
	"id" uuid NOT NULL,
	"entry_id" uuid NOT NULL,
	"collect" boolean NOT NULL,
	CONSTRAINT "catalog_mutations_user_id_id_pk" PRIMARY KEY("user_id","id")
);
--> statement-breakpoint
DROP INDEX "movies_user_tmdb_active_unique";--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN "admin" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "catalog_mutations" ADD CONSTRAINT "catalog_mutations_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalog_mutations" ADD CONSTRAINT "catalog_mutations_entry_id_catalog_id_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."catalog"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "movies" ADD CONSTRAINT "movies_id_catalog_id_fk" FOREIGN KEY ("id") REFERENCES "public"."catalog"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "movies" DROP COLUMN "title";--> statement-breakpoint
ALTER TABLE "movies" DROP COLUMN "year";--> statement-breakpoint
ALTER TABLE "movies" DROP COLUMN "tmdb_id";--> statement-breakpoint
ALTER TABLE "movies" DROP COLUMN "poster";--> statement-breakpoint
ALTER TABLE "movies" DROP COLUMN "overview";--> statement-breakpoint
ALTER TABLE "movies" DROP COLUMN "runtime";
--> statement-breakpoint
INSERT INTO "mml_administration" ("bootstrap_pending")
SELECT NOT EXISTS (SELECT 1 FROM "user");
--> statement-breakpoint
CREATE FUNCTION "mml_lock_administration"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  -- Take the same lock as the API, before acquiring any user row locks.
  PERFORM "singleton" FROM "mml_administration" FOR UPDATE;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "mml_lock_administration"
BEFORE INSERT OR UPDATE OF "admin" OR DELETE ON "user"
FOR EACH STATEMENT EXECUTE FUNCTION "mml_lock_administration"();
--> statement-breakpoint
CREATE FUNCTION "mml_track_administrators"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  delta integer;
BEGIN
  IF TG_OP = 'TRUNCATE' THEN
    RAISE check_violation USING
      CONSTRAINT = 'mml_last_administrator',
      MESSAGE = 'Cannot truncate user accounts.';
  ELSIF TG_OP = 'INSERT' THEN
    -- Run after the insert so skipped inserts cannot claim bootstrap.
    IF NOT NEW."admin" AND (SELECT "bootstrap_pending" FROM "mml_administration") THEN
      UPDATE "user" SET "admin" = true WHERE "id" = NEW."id";
      RETURN NULL;
    END IF;
    delta := NEW."admin"::integer;
  ELSIF TG_OP = 'DELETE' THEN
    delta := -OLD."admin"::integer;
  ELSE
    delta := NEW."admin"::integer - OLD."admin"::integer;
  END IF;

  -- NULL means no admin has ever been appointed. Once non-NULL the count cannot reach zero.
  IF delta <> 0 THEN
    UPDATE "mml_administration"
    SET "administrator_count" = coalesce("administrator_count", 0) + delta,
        "bootstrap_pending" = false;
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "mml_track_administrators"
AFTER INSERT OR UPDATE OF "admin" OR DELETE ON "user"
FOR EACH ROW EXECUTE FUNCTION "mml_track_administrators"();
--> statement-breakpoint
CREATE TRIGGER "mml_prevent_user_truncate"
BEFORE TRUNCATE ON "user"
FOR EACH STATEMENT EXECUTE FUNCTION "mml_track_administrators"();