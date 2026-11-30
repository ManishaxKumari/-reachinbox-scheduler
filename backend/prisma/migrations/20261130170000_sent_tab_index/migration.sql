-- CreateIndex
CREATE INDEX "emails_userId_status_updatedAt_idx" ON "emails"("userId", "status", "updatedAt");

