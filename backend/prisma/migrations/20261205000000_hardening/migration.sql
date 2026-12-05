-- CreateEnum
CREATE TYPE "EscalationKind" AS ENUM ('no_start', 'problem');

-- DropIndex
DROP INDEX "EscalationLog_unitId_electionId_key";

-- AlterTable
ALTER TABLE "AssistRequest" ADD COLUMN     "notifiedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "Buddy" ADD COLUMN     "lastInboundAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "Election" ADD COLUMN     "activatedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "EscalationLog" ADD COLUMN     "attempts" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "dedupKey" TEXT,
ADD COLUMN     "kind" "EscalationKind" NOT NULL DEFAULT 'no_start',
ADD COLUMN     "lastError" TEXT,
ADD COLUMN     "notifiedAt" TIMESTAMP(3);

UPDATE "EscalationLog" SET "dedupKey" = 'no_start:' || "unitId" WHERE "dedupKey" IS NULL;
ALTER TABLE "EscalationLog" ALTER COLUMN "dedupKey" SET NOT NULL;
-- existing escalations were already notified under the old flow
UPDATE "EscalationLog" SET "notifiedAt" = "triggeredAt", "attempts" = 1;

-- AlterTable
ALTER TABLE "FieldReporter" ADD COLUMN     "lockedAt" TIMESTAMP(3),
ADD COLUMN     "pinFailures" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "Nudge" ADD COLUMN     "templateName" TEXT;


-- AlterTable
ALTER TABLE "Rider" ADD COLUMN     "releaseCode" TEXT;

-- AlterTable
ALTER TABLE "StaffUser" ADD COLUMN     "deactivatedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "WardReportCard" ADD COLUMN     "baselineAt" TIMESTAMP(3),
ADD COLUMN     "baselineScore" DOUBLE PRECISION;

-- CreateTable
CREATE TABLE "UnitElectionState" (
    "id" TEXT NOT NULL,
    "unitId" TEXT NOT NULL,
    "electionId" TEXT NOT NULL,
    "currentStatus" "UnitStatusValue" NOT NULL DEFAULT 'unknown',
    "statusUpdatedAt" TIMESTAMP(3),
    "votingStartedAt" TIMESTAMP(3),
    "lastProblemAt" TIMESTAMP(3),

    CONSTRAINT "UnitElectionState_pkey" PRIMARY KEY ("id")
);

-- Data: carry the unit status that existed on PollingUnit into the ACTIVE
-- election's state (older elections never had per-election state)
INSERT INTO "UnitElectionState" ("id", "unitId", "electionId", "currentStatus", "statusUpdatedAt", "votingStartedAt")
SELECT 'ues_' || pu."id", pu."id", e."id", pu."currentStatus", pu."statusUpdatedAt", pu."votingStartedAt"
FROM "PollingUnit" pu
CROSS JOIN (SELECT "id" FROM "Election" WHERE "isActive" ORDER BY "date" DESC LIMIT 1) e
WHERE pu."statusUpdatedAt" IS NOT NULL OR pu."votingStartedAt" IS NOT NULL;

-- AlterTable
ALTER TABLE "PollingUnit" DROP COLUMN "currentStatus",
DROP COLUMN "statusUpdatedAt",
DROP COLUMN "votingStartedAt",
ADD COLUMN     "puDigits" TEXT NOT NULL DEFAULT '';
UPDATE "PollingUnit" SET "puDigits" = regexp_replace("inecPuCode", '[^0-9]', '', 'g');

-- CreateIndex
CREATE INDEX "UnitElectionState_electionId_votingStartedAt_idx" ON "UnitElectionState"("electionId", "votingStartedAt");

-- CreateIndex
CREATE UNIQUE INDEX "UnitElectionState_unitId_electionId_key" ON "UnitElectionState"("unitId", "electionId");

-- CreateIndex
CREATE INDEX "EscalationLog_electionId_notifiedAt_idx" ON "EscalationLog"("electionId", "notifiedAt");

-- CreateIndex
CREATE UNIQUE INDEX "EscalationLog_electionId_dedupKey_key" ON "EscalationLog"("electionId", "dedupKey");

-- CreateIndex
CREATE INDEX "FieldReporter_unitId_idx" ON "FieldReporter"("unitId");

-- CreateIndex
CREATE INDEX "Nudge_state_idx" ON "Nudge"("state");

-- CreateIndex
CREATE INDEX "PollingUnit_puDigits_idx" ON "PollingUnit"("puDigits");

-- CreateIndex
CREATE UNIQUE INDEX "Rider_releaseCode_key" ON "Rider"("releaseCode");

-- CreateIndex
CREATE INDEX "UnitStatus_electionId_idx" ON "UnitStatus"("electionId");

-- AddForeignKey
ALTER TABLE "UnitElectionState" ADD CONSTRAINT "UnitElectionState_unitId_fkey" FOREIGN KEY ("unitId") REFERENCES "PollingUnit"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UnitElectionState" ADD CONSTRAINT "UnitElectionState_electionId_fkey" FOREIGN KEY ("electionId") REFERENCES "Election"("id") ON DELETE CASCADE ON UPDATE CASCADE;

