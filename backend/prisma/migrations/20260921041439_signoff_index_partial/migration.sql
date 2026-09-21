-- Replaces the one-signature-per-role index with two partial indexes.
--
-- The original was a plain UNIQUE ... NULLS NOT DISTINCT over both target
-- columns at once. It worked, but it had a problem beyond taste: Prisma CAN
-- represent a plain unique index, so it saw one in the database that was not
-- in the datamodel and wanted to DROP it on the next migrate. The partial
-- indexes elsewhere in this schema never had that problem precisely because
-- Prisma cannot represent a WHERE clause and so leaves them alone.
--
-- Splitting it in two is also the clearer statement of the rule. A signoff
-- targets a batch or a single card — never both, by CHECK — so what is
-- actually being said is:
--
--   one signature per role per BATCH
--   one signature per role per CARD
--
-- which is two separate uniqueness rules that the single combined index was
-- expressing only by way of NULLS NOT DISTINCT.

DROP INDEX "report_card_signoffs_one_per_role";

CREATE UNIQUE INDEX report_card_signoffs_one_per_role_per_batch
  ON "report_card_signoffs" (report_card_batch_id, signer_role)
  WHERE report_card_batch_id IS NOT NULL;

CREATE UNIQUE INDEX report_card_signoffs_one_per_role_per_card
  ON "report_card_signoffs" (report_card_id, signer_role)
  WHERE report_card_id IS NOT NULL;
