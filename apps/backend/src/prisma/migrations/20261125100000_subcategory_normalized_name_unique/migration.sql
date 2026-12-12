-- The database owns normalization so every writer (including seeds and bulk
-- imports) follows the same rule: case-insensitive, ignoring outer ASCII spaces.
-- Accents and internal whitespace remain significant.
BEGIN;
LOCK TABLE "subcategories" IN SHARE ROW EXCLUSIVE MODE;

-- Never delete or rename production catalog data implicitly. Abort with a
-- diagnosis before adding the constraint; see README.md for remediation.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "subcategories"
    GROUP BY "categoryId", lower(btrim("name"))
    HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'Duplicate subcategory names: resolve categoryId + lower(btrim(name)) conflicts before retrying this migration';
  END IF;
END $$;

CREATE UNIQUE INDEX "subcategories_category_id_normalized_name_key"
ON "subcategories" ("categoryId", lower(btrim("name")));
COMMIT;
