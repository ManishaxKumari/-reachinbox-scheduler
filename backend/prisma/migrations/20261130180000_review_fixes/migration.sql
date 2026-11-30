-- DropIndex
DROP INDEX "emails_status_scheduledAt_idx";

-- AlterTable
ALTER TABLE "batches" ADD COLUMN     "requestHash" TEXT;

-- AlterTable
ALTER TABLE "emails" ADD COLUMN     "version" INTEGER NOT NULL DEFAULT 0;

-- CreateIndex
CREATE INDEX "emails_status_id_idx" ON "emails"("status", "id");


-- Bump emails.version on every UPDATE, whatever code path does it (Prisma, raw SQL, psql).
-- The search index uses it as an external version, so it must strictly increase.
CREATE OR REPLACE FUNCTION emails_bump_version() RETURNS trigger AS $$
BEGIN
  NEW."version" := OLD."version" + 1;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER emails_bump_version
BEFORE UPDATE ON "emails"
FOR EACH ROW EXECUTE FUNCTION emails_bump_version();
