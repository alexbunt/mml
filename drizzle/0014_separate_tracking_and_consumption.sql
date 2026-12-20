INSERT INTO "tracking" (
	"user_id",
	"entry_id",
	"version",
	"last_mutation_id",
	"deleted",
	"status",
	"priority",
	"rating",
	"favourite",
	"tags",
	"progress",
	"queue_order",
	"history",
	"updated_at"
)
SELECT
	t."user_id",
	series."id",
	1,
	NULL,
	false,
	'backlog',
	'normal',
	NULL,
	false,
	'{}'::text[],
	'{"format":"series","percentage":0}'::jsonb,
	0,
	'[]'::jsonb,
	max(t."updated_at")
FROM "tracking" t
JOIN "catalog" part ON part."id" = t."entry_id"
LEFT JOIN "catalog" season ON season."id" = part."parent_id" AND part."format" = 'episode'
JOIN "catalog" series ON series."id" = CASE
	WHEN part."format" = 'season' THEN part."parent_id"
	WHEN part."format" = 'episode' THEN season."parent_id"
END
WHERE t."deleted" = false
	AND part."format" IN ('season', 'episode')
	AND series."format" = 'series'
GROUP BY t."user_id", series."id"
ON CONFLICT ("user_id", "entry_id") DO NOTHING;
--> statement-breakpoint
UPDATE "tracking" t
SET "deleted" = true, "version" = t."version" + 1
FROM "catalog" c
WHERE c."id" = t."entry_id"
	AND t."deleted" = false
	AND c."format" IN ('season', 'episode')
	AND t."status" <> 'queued';
