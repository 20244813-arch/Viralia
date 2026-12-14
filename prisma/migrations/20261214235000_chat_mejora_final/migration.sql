-- AlterTable
ALTER TABLE "ChatMessage" DROP COLUMN "proposals",
ADD COLUMN     "basedOnId" TEXT,
ADD COLUMN     "raw" TEXT;

-- AlterTable
ALTER TABLE "Hook" ADD COLUMN     "airtableError" TEXT,
ADD COLUMN     "airtableRecordId" TEXT,
ADD COLUMN     "airtableSentAt" TIMESTAMP(3),
ADD COLUMN     "airtableSkipped" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "airtableStatus" TEXT;

-- AlterTable
ALTER TABLE "HookVersion" DROP COLUMN "airtableRecordId",
DROP COLUMN "sentAt",
ADD COLUMN     "body" TEXT,
ADD COLUMN     "finalAt" TIMESTAMP(3),
ADD COLUMN     "messageId" TEXT,
ADD COLUMN     "position" INTEGER;

-- CreateIndex
CREATE UNIQUE INDEX "HookVersion_hookId_position_key" ON "HookVersion"("hookId", "position");

-- AddForeignKey
ALTER TABLE "Review" ADD CONSTRAINT "Review_versionId_fkey" FOREIGN KEY ("versionId") REFERENCES "HookVersion"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HookVersion" ADD CONSTRAINT "HookVersion_messageId_fkey" FOREIGN KEY ("messageId") REFERENCES "ChatMessage"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Una sola versión FINAL por hook (= por pasaje)
CREATE UNIQUE INDEX "HookVersion_una_final" ON "HookVersion" ("hookId") WHERE "isFinal";
