ALTER TABLE "explorer_field_overrides" ALTER COLUMN "enabled" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "explorer_field_overrides" ADD COLUMN "alias" text;--> statement-breakpoint
ALTER TABLE "explorer_field_overrides" ADD CONSTRAINT "explorer_field_overrides_nonempty_check" CHECK ("explorer_field_overrides"."enabled" is not null or "explorer_field_overrides"."alias" is not null);--> statement-breakpoint
ALTER TABLE "explorer_field_overrides" ADD CONSTRAINT "explorer_field_overrides_alias_check" CHECK ("explorer_field_overrides"."alias" is null or (length(btrim("explorer_field_overrides"."alias")) > 0 and length("explorer_field_overrides"."alias") <= 60 and "explorer_field_overrides"."alias" = btrim("explorer_field_overrides"."alias")));--> statement-breakpoint
INSERT INTO "explorer_field_overrides" ("user_id", "field_id", "alias")
SELECT DISTINCT ON (me."user_id", entry."key")
  me."user_id",
  entry."key",
  btrim(left(btrim(entry."value"->>'alias'), 60))
FROM "media_explorers" me,
  LATERAL jsonb_each(me."working"->'display'->'tableSettings'->'columnOptions') AS entry("key", "value")
WHERE jsonb_typeof(me."working"->'display'->'tableSettings'->'columnOptions') = 'object'
  AND jsonb_typeof(entry."value") = 'object'
  AND jsonb_typeof(entry."value"->'alias') = 'string'
  AND length(btrim(left(btrim(entry."value"->>'alias'), 60))) > 0
ORDER BY me."user_id", entry."key", me."position" ASC, me."id" ASC
ON CONFLICT ("user_id", "field_id") DO UPDATE
  SET "alias" = COALESCE("explorer_field_overrides"."alias", EXCLUDED."alias");--> statement-breakpoint
UPDATE "media_explorers" me
SET "working" = CASE
  WHEN cleaned."opts" = '{}'::jsonb THEN me."working" #- '{display,tableSettings,columnOptions}'
  ELSE jsonb_set(me."working", '{display,tableSettings,columnOptions}', cleaned."opts", false)
END
FROM (
  SELECT
    m."id",
    COALESCE(
      (
        SELECT jsonb_object_agg(e."key", e."value" - 'alias')
        FROM jsonb_each(m."working"->'display'->'tableSettings'->'columnOptions') AS e("key", "value")
        WHERE (e."value" - 'alias') <> '{}'::jsonb
      ),
      '{}'::jsonb
    ) AS "opts"
  FROM "media_explorers" m
  WHERE jsonb_typeof(m."working"->'display'->'tableSettings'->'columnOptions') = 'object'
) cleaned
WHERE me."id" = cleaned."id";--> statement-breakpoint
UPDATE "explorer_presets" ep
SET "config" = CASE
  WHEN cleaned."opts" = '{}'::jsonb THEN ep."config" #- '{tableSettings,columnOptions}'
  ELSE jsonb_set(ep."config", '{tableSettings,columnOptions}', cleaned."opts", false)
END
FROM (
  SELECT
    p."id",
    COALESCE(
      (
        SELECT jsonb_object_agg(e."key", e."value" - 'alias')
        FROM jsonb_each(p."config"->'tableSettings'->'columnOptions') AS e("key", "value")
        WHERE (e."value" - 'alias') <> '{}'::jsonb
      ),
      '{}'::jsonb
    ) AS "opts"
  FROM "explorer_presets" p
  WHERE p."kind" = 'display'
    AND jsonb_typeof(p."config"->'tableSettings'->'columnOptions') = 'object'
) cleaned
WHERE ep."id" = cleaned."id";