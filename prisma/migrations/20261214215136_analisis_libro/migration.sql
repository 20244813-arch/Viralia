-- AlterTable
ALTER TABLE "Book" ADD COLUMN     "fileName" TEXT;

-- AlterTable
ALTER TABLE "BookAnalysis" ADD COLUMN     "attempts" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "checks" JSONB,
ADD COLUMN     "libraryId" TEXT,
ADD COLUMN     "method" TEXT;

-- AlterTable
ALTER TABLE "Hook" ADD COLUMN     "text" TEXT NOT NULL DEFAULT '';

-- AlterTable
ALTER TABLE "Passage" ADD COLUMN     "body" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "bodyVerified" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "checks" JSONB,
ADD COLUMN     "finalSpoiler" BOOLEAN NOT NULL DEFAULT false;

-- AddForeignKey
ALTER TABLE "BookAnalysis" ADD CONSTRAINT "BookAnalysis_libraryId_fkey" FOREIGN KEY ("libraryId") REFERENCES "PatternLibrary"("id") ON DELETE SET NULL ON UPDATE CASCADE;
