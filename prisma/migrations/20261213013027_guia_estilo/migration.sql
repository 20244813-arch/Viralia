-- AlterTable
ALTER TABLE "ApiCall" ADD COLUMN     "styleGuideId" TEXT;

-- AlterTable
ALTER TABLE "StyleGuide" ADD COLUMN     "bookId" TEXT,
ADD COLUMN     "error" TEXT,
ADD COLUMN     "finishedAt" TIMESTAMP(3),
ADD COLUMN     "method" TEXT,
ADD COLUMN     "model" TEXT,
ADD COLUMN     "pages" INTEGER,
ADD COLUMN     "parentId" TEXT,
ADD COLUMN     "parts" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN     "sourceFiles" TEXT[],
ADD COLUMN     "sourceKind" TEXT NOT NULL DEFAULT 'texto',
ADD COLUMN     "status" "JobStatus" NOT NULL DEFAULT 'LISTO',
ALTER COLUMN "data" DROP NOT NULL;

-- AddForeignKey
ALTER TABLE "StyleGuide" ADD CONSTRAINT "StyleGuide_bookId_fkey" FOREIGN KEY ("bookId") REFERENCES "Book"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Solo una guía activa: índice único parcial (Prisma no lo expresa en el esquema)
CREATE UNIQUE INDEX "StyleGuide_una_activa" ON "StyleGuide" ("isActive") WHERE "isActive";
