-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "Language" AS ENUM ('en', 'pcm', 'ha', 'yo', 'ig');

-- CreateEnum
CREATE TYPE "LiteracyLevel" AS ENUM ('standard', 'simplified');

-- CreateEnum
CREATE TYPE "PvcStatus" AS ENUM ('unknown', 'confirmed', 'uncollected');

-- CreateEnum
CREATE TYPE "AssistType" AS ENUM ('none', 'audio', 'nsl', 'physical');

-- CreateEnum
CREATE TYPE "UnitStatusValue" AS ENUM ('unknown', 'materials_arrived', 'bvas_ok', 'voting_started', 'problem');

-- CreateEnum
CREATE TYPE "ReporterRole" AS ENUM ('corps', 'observer', 'adhoc', 'volunteer');

-- CreateEnum
CREATE TYPE "NudgeTrigger" AS ENUM ('risk_alert', 'status_update', 'escalation', 'reminder', 'checklist');

-- CreateEnum
CREATE TYPE "Channel" AS ENUM ('whatsapp', 'sms', 'ussd', 'web');

-- CreateEnum
CREATE TYPE "NudgeState" AS ENUM ('queued', 'sent', 'delivered', 'read', 'failed', 'fell_back');

-- CreateEnum
CREATE TYPE "ChecklistStatus" AS ENUM ('pending', 'done', 'escalated');

-- CreateEnum
CREATE TYPE "StaffRole" AS ENUM ('admin', 'inec', 'cso', 'coordinator');

-- CreateEnum
CREATE TYPE "AssistRequestStatus" AS ENUM ('open', 'matched', 'completed', 'cancelled');

-- CreateEnum
CREATE TYPE "MediaKind" AS ENUM ('audio', 'nsl_video');

-- CreateEnum
CREATE TYPE "Availability" AS ENUM ('morning', 'afternoon', 'evening', 'anytime');

-- CreateTable
CREATE TABLE "Election" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "pollOpenTime" TEXT NOT NULL DEFAULT '08:30',
    "escalationThreshold" TEXT NOT NULL DEFAULT '10:00',
    "escalationOverrides" JSONB NOT NULL DEFAULT '{}',
    "pvcCollectionDeadline" TIMESTAMP(3),
    "isActive" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Election_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Ward" (
    "id" TEXT NOT NULL,
    "inecWardCode" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "lga" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "registeredVoters" INTEGER NOT NULL DEFAULT 0,
    "pvcCollectedEst" INTEGER NOT NULL DEFAULT 0,
    "pvcCoveragePct" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "historicalTurnoutPct" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "relocatedUnitCount" INTEGER NOT NULL DEFAULT 0,
    "inecOfficePhone" TEXT,
    "readinessScore" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "riskScore" DOUBLE PRECISION,
    "boundary" JSONB,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Ward_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PollingUnit" (
    "id" TEXT NOT NULL,
    "inecPuCode" TEXT NOT NULL,
    "wardId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "address" TEXT,
    "lat" DOUBLE PRECISION,
    "lng" DOUBLE PRECISION,
    "distanceToCollationKm" DOUBLE PRECISION,
    "histLateOpeningRate" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "bvasFailuresPrior" INTEGER NOT NULL DEFAULT 0,
    "floodedPrior" BOOLEAN NOT NULL DEFAULT false,
    "insecurityLevel" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "floodRiskForecast" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "relocated" BOOLEAN NOT NULL DEFAULT false,
    "relocationNotice" TEXT,
    "riskScore" DOUBLE PRECISION,
    "riskFactors" JSONB,
    "riskComputedAt" TIMESTAMP(3),
    "currentStatus" "UnitStatusValue" NOT NULL DEFAULT 'unknown',
    "statusUpdatedAt" TIMESTAMP(3),
    "votingStartedAt" TIMESTAMP(3),

    CONSTRAINT "PollingUnit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Buddy" (
    "id" TEXT NOT NULL,
    "phoneHash" TEXT NOT NULL,
    "phoneEnc" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "wardId" TEXT NOT NULL,
    "unitId" TEXT,
    "languagePref" "Language" NOT NULL DEFAULT 'en',
    "literacyLevel" "LiteracyLevel" NOT NULL DEFAULT 'standard',
    "availability" "Availability" NOT NULL DEFAULT 'anytime',
    "pvcConfirmed" BOOLEAN NOT NULL DEFAULT false,
    "consentAt" TIMESTAMP(3) NOT NULL,
    "registeredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "active" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "Buddy_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Rider" (
    "id" TEXT NOT NULL,
    "buddyId" TEXT,
    "wardId" TEXT NOT NULL,
    "unitId" TEXT,
    "name" TEXT,
    "pvcStatus" "PvcStatus" NOT NULL DEFAULT 'unknown',
    "assistNeeded" BOOLEAN NOT NULL DEFAULT false,
    "assistType" "AssistType" NOT NULL DEFAULT 'none',
    "availability" "Availability" NOT NULL DEFAULT 'anytime',
    "awaitingMatch" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "dissolvedAt" TIMESTAMP(3),

    CONSTRAINT "Rider_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ChecklistItem" (
    "id" TEXT NOT NULL,
    "riderId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "status" "ChecklistStatus" NOT NULL DEFAULT 'pending',
    "dueAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ChecklistItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FieldReporter" (
    "id" TEXT NOT NULL,
    "phoneHash" TEXT NOT NULL,
    "phoneEnc" TEXT NOT NULL,
    "name" TEXT,
    "role" "ReporterRole" NOT NULL,
    "unitId" TEXT NOT NULL,
    "verified" BOOLEAN NOT NULL DEFAULT false,
    "pinHash" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FieldReporter_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "UnitStatus" (
    "id" TEXT NOT NULL,
    "unitId" TEXT NOT NULL,
    "reporterId" TEXT NOT NULL,
    "electionId" TEXT,
    "status" "UnitStatusValue" NOT NULL,
    "timestamp" TIMESTAMP(3) NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lat" DOUBLE PRECISION,
    "lng" DOUBLE PRECISION,
    "syncedLate" BOOLEAN NOT NULL DEFAULT false,
    "channel" "Channel" NOT NULL,
    "clientId" TEXT,

    CONSTRAINT "UnitStatus_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Nudge" (
    "id" TEXT NOT NULL,
    "buddyId" TEXT NOT NULL,
    "unitId" TEXT,
    "trigger" "NudgeTrigger" NOT NULL,
    "content" TEXT NOT NULL,
    "language" "Language" NOT NULL,
    "channel" "Channel" NOT NULL,
    "state" "NudgeState" NOT NULL DEFAULT 'queued',
    "generatedBy" TEXT NOT NULL DEFAULT 'template',
    "providerMsgId" TEXT,
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sentAt" TIMESTAMP(3),
    "deliveredAt" TIMESTAMP(3),
    "readAt" TIMESTAMP(3),

    CONSTRAINT "Nudge_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ObserverContact" (
    "id" TEXT NOT NULL,
    "wardId" TEXT,
    "organisation" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "name" TEXT,
    "phoneEnc" TEXT,
    "email" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "ObserverContact_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EscalationLog" (
    "id" TEXT NOT NULL,
    "unitId" TEXT NOT NULL,
    "electionId" TEXT NOT NULL,
    "triggeredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "thresholdTime" TIMESTAMP(3) NOT NULL,
    "lastStatus" "UnitStatusValue" NOT NULL,
    "recipients" JSONB NOT NULL,
    "acknowledged" BOOLEAN NOT NULL DEFAULT false,
    "acknowledgedBy" TEXT,
    "acknowledgedAt" TIMESTAMP(3),

    CONSTRAINT "EscalationLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WardResult" (
    "id" TEXT NOT NULL,
    "wardId" TEXT NOT NULL,
    "electionId" TEXT NOT NULL,
    "votesCast" INTEGER NOT NULL,
    "registered" INTEGER NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'INEC official results',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WardResult_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WardReportCard" (
    "id" TEXT NOT NULL,
    "wardId" TEXT NOT NULL,
    "electionId" TEXT NOT NULL,
    "readinessScore" DOUBLE PRECISION NOT NULL,
    "avgOpeningMinutes" DOUBLE PRECISION,
    "unitsOpened" INTEGER NOT NULL DEFAULT 0,
    "unitsTotal" INTEGER NOT NULL DEFAULT 0,
    "escalations" INTEGER NOT NULL DEFAULT 0,
    "turnoutPct" DOUBLE PRECISION,
    "score" DOUBLE PRECISION NOT NULL,
    "band" TEXT NOT NULL,
    "baselineBand" TEXT,
    "lgaRank" INTEGER,
    "lastComputedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WardReportCard_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Volunteer" (
    "id" TEXT NOT NULL,
    "phoneHash" TEXT NOT NULL,
    "phoneEnc" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "wardId" TEXT NOT NULL,
    "assistTypes" "AssistType"[],
    "trained" BOOLEAN NOT NULL DEFAULT false,
    "isCoordinator" BOOLEAN NOT NULL DEFAULT false,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Volunteer_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AssistRequest" (
    "id" TEXT NOT NULL,
    "riderId" TEXT NOT NULL,
    "volunteerId" TEXT,
    "type" "AssistType" NOT NULL,
    "reason" TEXT NOT NULL,
    "note" TEXT,
    "status" "AssistRequestStatus" NOT NULL DEFAULT 'open',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "matchedAt" TIMESTAMP(3),

    CONSTRAINT "AssistRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StaffUser" (
    "id" TEXT NOT NULL,
    "phoneHash" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "organisation" TEXT,
    "role" "StaffRole" NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StaffUser_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MediaAsset" (
    "id" TEXT NOT NULL,
    "kind" "MediaKind" NOT NULL,
    "topic" TEXT NOT NULL,
    "language" "Language",
    "title" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "durationS" INTEGER,
    "reviewedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MediaAsset_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Sponsor" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Sponsor_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FundContribution" (
    "id" TEXT NOT NULL,
    "sponsorId" TEXT NOT NULL,
    "amountNgn" INTEGER NOT NULL,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FundContribution_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FundDisbursement" (
    "id" TEXT NOT NULL,
    "wardId" TEXT NOT NULL,
    "electionId" TEXT,
    "amountNgn" INTEGER NOT NULL,
    "purpose" TEXT NOT NULL,
    "fromBand" TEXT NOT NULL,
    "toBand" TEXT NOT NULL,
    "verifiedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FundDisbursement_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Ward_inecWardCode_key" ON "Ward"("inecWardCode");

-- CreateIndex
CREATE INDEX "Ward_state_lga_idx" ON "Ward"("state", "lga");

-- CreateIndex
CREATE UNIQUE INDEX "PollingUnit_inecPuCode_key" ON "PollingUnit"("inecPuCode");

-- CreateIndex
CREATE INDEX "PollingUnit_wardId_idx" ON "PollingUnit"("wardId");

-- CreateIndex
CREATE UNIQUE INDEX "Buddy_phoneHash_key" ON "Buddy"("phoneHash");

-- CreateIndex
CREATE INDEX "Buddy_wardId_idx" ON "Buddy"("wardId");

-- CreateIndex
CREATE INDEX "Rider_buddyId_idx" ON "Rider"("buddyId");

-- CreateIndex
CREATE INDEX "Rider_wardId_awaitingMatch_idx" ON "Rider"("wardId", "awaitingMatch");

-- CreateIndex
CREATE INDEX "Rider_unitId_idx" ON "Rider"("unitId");

-- CreateIndex
CREATE UNIQUE INDEX "ChecklistItem_riderId_key_key" ON "ChecklistItem"("riderId", "key");

-- CreateIndex
CREATE UNIQUE INDEX "FieldReporter_phoneHash_key" ON "FieldReporter"("phoneHash");

-- CreateIndex
CREATE UNIQUE INDEX "UnitStatus_clientId_key" ON "UnitStatus"("clientId");

-- CreateIndex
CREATE INDEX "UnitStatus_unitId_timestamp_idx" ON "UnitStatus"("unitId", "timestamp");

-- CreateIndex
CREATE UNIQUE INDEX "Nudge_providerMsgId_key" ON "Nudge"("providerMsgId");

-- CreateIndex
CREATE INDEX "Nudge_buddyId_createdAt_idx" ON "Nudge"("buddyId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "EscalationLog_unitId_electionId_key" ON "EscalationLog"("unitId", "electionId");

-- CreateIndex
CREATE UNIQUE INDEX "WardResult_wardId_electionId_key" ON "WardResult"("wardId", "electionId");

-- CreateIndex
CREATE UNIQUE INDEX "WardReportCard_wardId_electionId_key" ON "WardReportCard"("wardId", "electionId");

-- CreateIndex
CREATE UNIQUE INDEX "Volunteer_phoneHash_key" ON "Volunteer"("phoneHash");

-- CreateIndex
CREATE UNIQUE INDEX "StaffUser_phoneHash_key" ON "StaffUser"("phoneHash");

-- CreateIndex
CREATE INDEX "MediaAsset_topic_language_idx" ON "MediaAsset"("topic", "language");

-- AddForeignKey
ALTER TABLE "PollingUnit" ADD CONSTRAINT "PollingUnit_wardId_fkey" FOREIGN KEY ("wardId") REFERENCES "Ward"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Buddy" ADD CONSTRAINT "Buddy_wardId_fkey" FOREIGN KEY ("wardId") REFERENCES "Ward"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Buddy" ADD CONSTRAINT "Buddy_unitId_fkey" FOREIGN KEY ("unitId") REFERENCES "PollingUnit"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Rider" ADD CONSTRAINT "Rider_buddyId_fkey" FOREIGN KEY ("buddyId") REFERENCES "Buddy"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Rider" ADD CONSTRAINT "Rider_wardId_fkey" FOREIGN KEY ("wardId") REFERENCES "Ward"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Rider" ADD CONSTRAINT "Rider_unitId_fkey" FOREIGN KEY ("unitId") REFERENCES "PollingUnit"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChecklistItem" ADD CONSTRAINT "ChecklistItem_riderId_fkey" FOREIGN KEY ("riderId") REFERENCES "Rider"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FieldReporter" ADD CONSTRAINT "FieldReporter_unitId_fkey" FOREIGN KEY ("unitId") REFERENCES "PollingUnit"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UnitStatus" ADD CONSTRAINT "UnitStatus_unitId_fkey" FOREIGN KEY ("unitId") REFERENCES "PollingUnit"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UnitStatus" ADD CONSTRAINT "UnitStatus_reporterId_fkey" FOREIGN KEY ("reporterId") REFERENCES "FieldReporter"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UnitStatus" ADD CONSTRAINT "UnitStatus_electionId_fkey" FOREIGN KEY ("electionId") REFERENCES "Election"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Nudge" ADD CONSTRAINT "Nudge_buddyId_fkey" FOREIGN KEY ("buddyId") REFERENCES "Buddy"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Nudge" ADD CONSTRAINT "Nudge_unitId_fkey" FOREIGN KEY ("unitId") REFERENCES "PollingUnit"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ObserverContact" ADD CONSTRAINT "ObserverContact_wardId_fkey" FOREIGN KEY ("wardId") REFERENCES "Ward"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EscalationLog" ADD CONSTRAINT "EscalationLog_unitId_fkey" FOREIGN KEY ("unitId") REFERENCES "PollingUnit"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EscalationLog" ADD CONSTRAINT "EscalationLog_electionId_fkey" FOREIGN KEY ("electionId") REFERENCES "Election"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WardResult" ADD CONSTRAINT "WardResult_wardId_fkey" FOREIGN KEY ("wardId") REFERENCES "Ward"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WardResult" ADD CONSTRAINT "WardResult_electionId_fkey" FOREIGN KEY ("electionId") REFERENCES "Election"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WardReportCard" ADD CONSTRAINT "WardReportCard_wardId_fkey" FOREIGN KEY ("wardId") REFERENCES "Ward"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WardReportCard" ADD CONSTRAINT "WardReportCard_electionId_fkey" FOREIGN KEY ("electionId") REFERENCES "Election"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Volunteer" ADD CONSTRAINT "Volunteer_wardId_fkey" FOREIGN KEY ("wardId") REFERENCES "Ward"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssistRequest" ADD CONSTRAINT "AssistRequest_riderId_fkey" FOREIGN KEY ("riderId") REFERENCES "Rider"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssistRequest" ADD CONSTRAINT "AssistRequest_volunteerId_fkey" FOREIGN KEY ("volunteerId") REFERENCES "Volunteer"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FundContribution" ADD CONSTRAINT "FundContribution_sponsorId_fkey" FOREIGN KEY ("sponsorId") REFERENCES "Sponsor"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FundDisbursement" ADD CONSTRAINT "FundDisbursement_wardId_fkey" FOREIGN KEY ("wardId") REFERENCES "Ward"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

