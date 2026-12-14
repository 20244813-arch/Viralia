-- AlterTable
ALTER TABLE "BookAnalysis" ADD COLUMN     "review" JSONB;

-- AlterTable
ALTER TABLE "Review" ADD COLUMN     "bestOption" INTEGER;
