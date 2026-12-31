BEGIN;
-- CreateTable
CREATE TABLE "ks_cases" (
    "ticketId" TEXT NOT NULL,
    "entity" TEXT NOT NULL,
    "payChannel" TEXT NOT NULL,
    "mode" TEXT NOT NULL,
    "stage" TEXT NOT NULL,
    "confirmedBy" TEXT,
    "note" TEXT,
    "updatedAt" TIMESTAMPTZ NOT NULL,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ks_cases_pkey" PRIMARY KEY ("ticketId")
);

-- CreateTable
CREATE TABLE "ks_transfers" (
    "id" TEXT NOT NULL,
    "ticketId" TEXT NOT NULL,
    "method" TEXT NOT NULL,
    "cents" INTEGER NOT NULL,
    "encrypted" TEXT NOT NULL,
    "masked" TEXT NOT NULL,
    "changeReason" TEXT,
    "amountReason" TEXT,
    "state" TEXT NOT NULL,
    "creatorId" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ NOT NULL,
    "batchId" TEXT,
    "paidAt" TIMESTAMPTZ,
    "resultAt" TIMESTAMPTZ,
    "resultBy" TEXT,
    "resultNote" TEXT,
    "remindedAt" TIMESTAMPTZ,

    CONSTRAINT "ks_transfers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ks_proofs" (
    "transferId" TEXT NOT NULL,
    "mime" TEXT NOT NULL,
    "bytes" BYTEA NOT NULL,
    "digest" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ks_proofs_pkey" PRIMARY KEY ("transferId")
);

-- CreateTable
CREATE TABLE "ks_batches" (
    "id" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "count" INTEGER NOT NULL,
    "total" BIGINT NOT NULL,
    "createdBy" TEXT NOT NULL,
    "financeId" TEXT,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ NOT NULL,
    "oaNo" TEXT,
    "connector" TEXT,
    "submittedAt" TIMESTAMPTZ,
    "remindedAt" TIMESTAMPTZ,
    "lastError" TEXT,
    "lastSync" TIMESTAMPTZ,

    CONSTRAINT "ks_batches_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ks_settings" (
    "id" INTEGER NOT NULL,
    "value" JSONB NOT NULL,
    "updatedAt" TIMESTAMPTZ NOT NULL,
    "actor" TEXT NOT NULL,

    CONSTRAINT "ks_settings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ks_logs" (
    "id" TEXT NOT NULL,
    "ticketId" TEXT,
    "batchId" TEXT,
    "transferId" TEXT,
    "actor" TEXT NOT NULL,
    "event" TEXT NOT NULL,
    "detail" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ks_logs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ks_cases_stage_updatedAt_idx" ON "ks_cases"("stage", "updatedAt");

-- CreateIndex
CREATE INDEX "ks_transfers_ticketId_createdAt_idx" ON "ks_transfers"("ticketId", "createdAt");

-- CreateIndex
CREATE INDEX "ks_transfers_state_createdAt_idx" ON "ks_transfers"("state", "createdAt");

-- CreateIndex
CREATE INDEX "ks_transfers_batchId_idx" ON "ks_transfers"("batchId");

-- CreateIndex
CREATE UNIQUE INDEX "ks_proofs_digest_key" ON "ks_proofs"("digest");

-- CreateIndex
CREATE UNIQUE INDEX "ks_batches_oaNo_key" ON "ks_batches"("oaNo");

-- CreateIndex
CREATE INDEX "ks_batches_state_createdAt_idx" ON "ks_batches"("state", "createdAt");

-- CreateIndex
CREATE INDEX "ks_logs_ticketId_createdAt_idx" ON "ks_logs"("ticketId", "createdAt");

-- CreateIndex
CREATE INDEX "ks_logs_batchId_createdAt_idx" ON "ks_logs"("batchId", "createdAt");

-- AddForeignKey
ALTER TABLE "ks_cases" ADD CONSTRAINT "ks_cases_ticketId_fkey" FOREIGN KEY ("ticketId") REFERENCES "tickets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ks_transfers" ADD CONSTRAINT "ks_transfers_ticketId_fkey" FOREIGN KEY ("ticketId") REFERENCES "ks_cases"("ticketId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ks_transfers" ADD CONSTRAINT "ks_transfers_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "ks_batches"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ks_proofs" ADD CONSTRAINT "ks_proofs_transferId_fkey" FOREIGN KEY ("transferId") REFERENCES "ks_transfers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE UNIQUE INDEX ks_single_outstanding ON ks_transfers("ticketId") WHERE state IN ('waiting','batched','review','paid');
ALTER TABLE ks_transfers ADD CONSTRAINT ks_amount CHECK (cents>0), ADD CONSTRAINT ks_transfer_state CHECK (state IN ('waiting','batched','review','paid','failed','void'));
ALTER TABLE ks_batches ADD CONSTRAINT ks_totals CHECK ("count" > 0 AND total>0);
REVOKE ALL ON ks_cases,ks_transfers,ks_batches,ks_settings,ks_logs,ks_proofs FROM PUBLIC;
DO $$ BEGIN
 IF EXISTS (SELECT FROM pg_roles WHERE rolname='etl_ro') THEN
 REVOKE ALL ON ks_cases,ks_transfers,ks_batches,ks_settings,ks_logs,ks_proofs FROM etl_ro;
 END IF;
END $$;
COMMIT;
