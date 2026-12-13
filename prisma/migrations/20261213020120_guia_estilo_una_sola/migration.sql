/*
  Warnings:

  - You are about to drop the column `editedByHand` on the `StyleGuide` table. All the data in the column will be lost.
  - You are about to drop the column `parentId` on the `StyleGuide` table. All the data in the column will be lost.
  - You are about to drop the column `version` on the `StyleGuide` table. All the data in the column will be lost.

*/
-- DropIndex
DROP INDEX "StyleGuide_version_key";

-- AlterTable
ALTER TABLE "StyleGuide" DROP COLUMN "editedByHand",
DROP COLUMN "parentId",
DROP COLUMN "version";
