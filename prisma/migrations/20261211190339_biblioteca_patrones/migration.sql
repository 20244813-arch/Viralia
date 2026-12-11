/*
  Warnings:

  - Added the required column `filters` to the `PatternLibrary` table without a default value. This is not possible if the table is not empty.
  - Added the required column `method` to the `PatternLibrary` table without a default value. This is not possible if the table is not empty.

*/
-- AlterTable
ALTER TABLE "ApiCall" ADD COLUMN     "patternLibraryId" TEXT;

-- AlterTable
ALTER TABLE "PatternLibrary" ADD COLUMN     "attempts" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "checks" JSONB,
ADD COLUMN     "error" TEXT,
ADD COLUMN     "filters" JSONB NOT NULL,
ADD COLUMN     "finishedAt" TIMESTAMP(3),
ADD COLUMN     "method" TEXT NOT NULL,
ADD COLUMN     "model" TEXT,
ADD COLUMN     "status" "JobStatus" NOT NULL DEFAULT 'PENDIENTE',
ALTER COLUMN "analysisId" DROP NOT NULL,
ALTER COLUMN "data" DROP NOT NULL;

-- CreateIndex
CREATE INDEX "PatternLibrary_status_idx" ON "PatternLibrary"("status");
