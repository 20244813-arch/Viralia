-- CreateEnum
CREATE TYPE "Platform" AS ENUM ('TIKTOK', 'INSTAGRAM');

-- CreateEnum
CREATE TYPE "SourceKind" AS ENUM ('PROPIA', 'EXTERNA');

-- CreateEnum
CREATE TYPE "AnalysisStatus" AS ENUM ('PENDIENTE', 'PROCESANDO', 'LISTO', 'INCOMPLETO', 'ERROR');

-- CreateEnum
CREATE TYPE "JobStatus" AS ENUM ('PENDIENTE', 'PROCESANDO', 'LISTO', 'ERROR');

-- CreateEnum
CREATE TYPE "VersionOrigin" AS ENUM ('GENERADO', 'CHAT', 'MANUAL');

-- CreateTable
CREATE TABLE "Video" (
    "id" TEXT NOT NULL,
    "dedupeKey" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "platform" "Platform" NOT NULL,
    "account" TEXT NOT NULL,
    "views" INTEGER,
    "likes" INTEGER,
    "saves" INTEGER,
    "comments" INTEGER,
    "shares" INTEGER,
    "usesAltMetric" BOOLEAN NOT NULL DEFAULT false,
    "publishedAt" TIMESTAMP(3),
    "caption" TEXT,
    "knownHookText" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Video_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VideoSource" (
    "id" TEXT NOT NULL,
    "videoId" TEXT NOT NULL,
    "kind" "SourceKind" NOT NULL,
    "airtableTable" TEXT NOT NULL,
    "airtableRecordId" TEXT NOT NULL,
    "originAccount" TEXT,
    "label" TEXT,
    "syncedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "VideoSource_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VideoAnalysis" (
    "id" TEXT NOT NULL,
    "videoId" TEXT NOT NULL,
    "status" "AnalysisStatus" NOT NULL DEFAULT 'PENDIENTE',
    "method" TEXT NOT NULL,
    "model" TEXT,
    "data" JSONB,
    "hookType" TEXT,
    "tropes" TEXT[],
    "emotion" TEXT,
    "incompleteReason" TEXT,
    "error" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "airtableWrittenAt" TIMESTAMP(3),
    "analyzedAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "VideoAnalysis_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StyleGuide" (
    "id" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "sourceTitle" TEXT,
    "data" JSONB NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT false,
    "editedByHand" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StyleGuide_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Book" (
    "id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "author" TEXT,
    "manuscriptText" TEXT NOT NULL,
    "structure" JSONB NOT NULL,
    "sourceFormat" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Book_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BookAnalysis" (
    "id" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "params" JSONB NOT NULL,
    "status" "JobStatus" NOT NULL DEFAULT 'PENDIENTE',
    "phase" TEXT,
    "progress" JSONB,
    "styleGuideId" TEXT,
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "BookAnalysis_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PatternLibrary" (
    "id" TEXT NOT NULL,
    "analysisId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "videoIds" TEXT[],
    "data" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PatternLibrary_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Candidate" (
    "id" TEXT NOT NULL,
    "analysisId" TEXT NOT NULL,
    "chapterRange" TEXT NOT NULL,
    "data" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Candidate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Passage" (
    "id" TEXT NOT NULL,
    "analysisId" TEXT NOT NULL,
    "rank" INTEGER NOT NULL,
    "title" TEXT NOT NULL,
    "chapter" TEXT NOT NULL,
    "pages" TEXT,
    "fullText" TEXT NOT NULL,
    "screenQuote" TEXT NOT NULL,
    "sceneSummary" TEXT NOT NULL,
    "tropes" TEXT[],
    "risk" TEXT NOT NULL,
    "fullTextVerified" BOOLEAN NOT NULL DEFAULT false,
    "screenQuoteVerified" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "Passage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Hook" (
    "id" TEXT NOT NULL,
    "passageId" TEXT NOT NULL,
    "hookKey" TEXT NOT NULL,
    "angle" TEXT NOT NULL,
    "hookType" TEXT NOT NULL,
    "why" TEXT NOT NULL,
    "proof" JSONB NOT NULL,
    "proofVerified" BOOLEAN NOT NULL DEFAULT false,
    "suggestedFormat" TEXT NOT NULL,

    CONSTRAINT "Hook_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HookVariation" (
    "id" TEXT NOT NULL,
    "hookId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "text" TEXT NOT NULL,

    CONSTRAINT "HookVariation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Review" (
    "id" TEXT NOT NULL,
    "hookId" TEXT NOT NULL,
    "versionId" TEXT,
    "score" INTEGER NOT NULL,
    "proofValid" BOOLEAN NOT NULL,
    "faithful" BOOLEAN NOT NULL,
    "followsGuide" BOOLEAN NOT NULL,
    "notes" TEXT NOT NULL,
    "bestVariation" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Review_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HookVersion" (
    "id" TEXT NOT NULL,
    "hookId" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "note" TEXT,
    "origin" "VersionOrigin" NOT NULL,
    "isFinal" BOOLEAN NOT NULL DEFAULT false,
    "airtableRecordId" TEXT,
    "sentAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HookVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ChatMessage" (
    "id" TEXT NOT NULL,
    "hookId" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "proposals" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ChatMessage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Job" (
    "id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "status" "JobStatus" NOT NULL DEFAULT 'PENDIENTE',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "maxAttempts" INTEGER NOT NULL DEFAULT 4,
    "runAfter" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lockedAt" TIMESTAMP(3),
    "result" JSONB,
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Job_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ApiCall" (
    "id" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "purpose" TEXT NOT NULL,
    "mock" BOOLEAN NOT NULL,
    "inputTokens" INTEGER NOT NULL DEFAULT 0,
    "outputTokens" INTEGER NOT NULL DEFAULT 0,
    "cacheReadTokens" INTEGER NOT NULL DEFAULT 0,
    "cacheWriteTokens" INTEGER NOT NULL DEFAULT 0,
    "costUsd" DECIMAL(10,6) NOT NULL,
    "ok" BOOLEAN NOT NULL,
    "bookAnalysisId" TEXT,
    "videoId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ApiCall_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Video_dedupeKey_key" ON "Video"("dedupeKey");

-- CreateIndex
CREATE INDEX "Video_account_idx" ON "Video"("account");

-- CreateIndex
CREATE INDEX "Video_views_idx" ON "Video"("views");

-- CreateIndex
CREATE INDEX "VideoSource_videoId_idx" ON "VideoSource"("videoId");

-- CreateIndex
CREATE UNIQUE INDEX "VideoSource_airtableTable_airtableRecordId_key" ON "VideoSource"("airtableTable", "airtableRecordId");

-- CreateIndex
CREATE UNIQUE INDEX "VideoAnalysis_videoId_key" ON "VideoAnalysis"("videoId");

-- CreateIndex
CREATE INDEX "VideoAnalysis_status_idx" ON "VideoAnalysis"("status");

-- CreateIndex
CREATE UNIQUE INDEX "StyleGuide_version_key" ON "StyleGuide"("version");

-- CreateIndex
CREATE UNIQUE INDEX "PatternLibrary_analysisId_version_key" ON "PatternLibrary"("analysisId", "version");

-- CreateIndex
CREATE INDEX "Candidate_analysisId_idx" ON "Candidate"("analysisId");

-- CreateIndex
CREATE INDEX "Passage_analysisId_rank_idx" ON "Passage"("analysisId", "rank");

-- CreateIndex
CREATE UNIQUE INDEX "HookVariation_hookId_position_key" ON "HookVariation"("hookId", "position");

-- CreateIndex
CREATE INDEX "Review_hookId_idx" ON "Review"("hookId");

-- CreateIndex
CREATE INDEX "HookVersion_hookId_idx" ON "HookVersion"("hookId");

-- CreateIndex
CREATE INDEX "ChatMessage_hookId_createdAt_idx" ON "ChatMessage"("hookId", "createdAt");

-- CreateIndex
CREATE INDEX "Job_status_runAfter_idx" ON "Job"("status", "runAfter");

-- CreateIndex
CREATE INDEX "ApiCall_createdAt_idx" ON "ApiCall"("createdAt");

-- CreateIndex
CREATE INDEX "ApiCall_bookAnalysisId_idx" ON "ApiCall"("bookAnalysisId");

-- AddForeignKey
ALTER TABLE "VideoSource" ADD CONSTRAINT "VideoSource_videoId_fkey" FOREIGN KEY ("videoId") REFERENCES "Video"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VideoAnalysis" ADD CONSTRAINT "VideoAnalysis_videoId_fkey" FOREIGN KEY ("videoId") REFERENCES "Video"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BookAnalysis" ADD CONSTRAINT "BookAnalysis_bookId_fkey" FOREIGN KEY ("bookId") REFERENCES "Book"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PatternLibrary" ADD CONSTRAINT "PatternLibrary_analysisId_fkey" FOREIGN KEY ("analysisId") REFERENCES "BookAnalysis"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Candidate" ADD CONSTRAINT "Candidate_analysisId_fkey" FOREIGN KEY ("analysisId") REFERENCES "BookAnalysis"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Passage" ADD CONSTRAINT "Passage_analysisId_fkey" FOREIGN KEY ("analysisId") REFERENCES "BookAnalysis"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Hook" ADD CONSTRAINT "Hook_passageId_fkey" FOREIGN KEY ("passageId") REFERENCES "Passage"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HookVariation" ADD CONSTRAINT "HookVariation_hookId_fkey" FOREIGN KEY ("hookId") REFERENCES "Hook"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Review" ADD CONSTRAINT "Review_hookId_fkey" FOREIGN KEY ("hookId") REFERENCES "Hook"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HookVersion" ADD CONSTRAINT "HookVersion_hookId_fkey" FOREIGN KEY ("hookId") REFERENCES "Hook"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChatMessage" ADD CONSTRAINT "ChatMessage_hookId_fkey" FOREIGN KEY ("hookId") REFERENCES "Hook"("id") ON DELETE CASCADE ON UPDATE CASCADE;
