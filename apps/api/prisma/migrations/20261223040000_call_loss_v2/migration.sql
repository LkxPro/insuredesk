BEGIN;
CREATE TABLE IF NOT EXISTS ticket_call_loss_details (
 "ticketId" text PRIMARY KEY REFERENCES tickets(id) ON DELETE CASCADE,
 "callSessionId" text NOT NULL UNIQUE, "callStartedAt" timestamptz NOT NULL,
 "customerPhone" text, "calledNumber" text, "endStatus" text, "endStatusLabel" text,
 "skillGroup" text, "queueDurationSeconds" integer, "agentAccount" text, "triggerReason" text,
 raw jsonb, "createdAt" timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE ticket_call_loss_details ADD COLUMN IF NOT EXISTS "calledNumber" text;
CREATE INDEX IF NOT EXISTS ticket_call_loss_details_started_idx ON ticket_call_loss_details("callStartedAt");
ALTER TABLE tickets ADD COLUMN IF NOT EXISTS "lossPhoneKey" text,
 ADD COLUMN IF NOT EXISTS "lossPending" integer NOT NULL DEFAULT 0 CHECK ("lossPending">=0);
CREATE INDEX IF NOT EXISTS tickets_loss_open_idx ON tickets("kindId","lossPhoneKey","createdAt" DESC,id DESC)
 WHERE "deletedAt" IS NULL AND status <> 'completed';
ALTER TABLE process_logs ADD COLUMN IF NOT EXISTS "clientMutationId" text;
CREATE UNIQUE INDEX IF NOT EXISTS process_logs_operator_mutation_key ON process_logs("operatorId","clientMutationId");
CREATE TABLE IF NOT EXISTS call_loss_events (
 "callSessionId" text PRIMARY KEY, "ticketId" text NOT NULL REFERENCES tickets(id) ON DELETE RESTRICT,
 "eventType" text NOT NULL CHECK ("eventType" IN ('CREATE','REMIND')),
 "customerPhone" text, "phoneKey" text, "calledNumber" text, "callStartedAt" timestamptz NOT NULL,
 "receivedAt" timestamptz NOT NULL DEFAULT now(), raw jsonb, "processLogId" text UNIQUE,
 "siteKey" text, "configVersion" integer
);
CREATE INDEX IF NOT EXISTS loss_ticket_date_idx ON call_loss_events("ticketId","receivedAt" DESC);
CREATE INDEX IF NOT EXISTS loss_line_date_idx ON call_loss_events("calledNumber","callStartedAt");
CREATE UNIQUE INDEX IF NOT EXISTS loss_first_idx ON call_loss_events("ticketId") WHERE "eventType"='CREATE';
CREATE TABLE IF NOT EXISTS call_loss_config (
 id integer PRIMARY KEY DEFAULT 1 CHECK(id=1),version integer NOT NULL DEFAULT 1,
 "masterEnabled" boolean NOT NULL DEFAULT true,"scheduleStart" text,"scheduleEnd" text,
 "enabledEndStatuses" text[] NOT NULL DEFAULT '{}',"emptyAgentAsLoss" boolean NOT NULL DEFAULT false,
 "shenghuaEnabled" boolean NOT NULL DEFAULT false,"chunkeEnabled" boolean NOT NULL DEFAULT false,
 "shenghuaManagerId" text REFERENCES users(id) ON DELETE SET NULL,"chunkeManagerId" text REFERENCES users(id) ON DELETE SET NULL,
 "shenghuaWeight" integer NOT NULL DEFAULT 50 CHECK("shenghuaWeight" BETWEEN 0 AND 100),
 "chunkeWeight" integer NOT NULL DEFAULT 50 CHECK("chunkeWeight" BETWEEN 0 AND 100),
 cursor integer NOT NULL DEFAULT 0 CHECK(cursor BETWEEN 0 AND 99),
 "updatedBy" text,"updatedAt" timestamptz NOT NULL DEFAULT now(), CHECK("shenghuaWeight"+"chunkeWeight"=100)
);
INSERT INTO call_loss_config(id) VALUES(1) ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS call_loss_audit (
 id bigserial PRIMARY KEY, action text NOT NULL, actor text NOT NULL, payload jsonb NOT NULL, at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS call_loss_blocked (
 "callSessionId" text PRIMARY KEY,reason text NOT NULL,"calledNumber" text,"configVersion" integer NOT NULL,"receivedAt" timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS call_loss_lines (
 "calledNumberRaw" text PRIMARY KEY,"calledNumberDisplay" text NOT NULL,"skillGroups" text[] NOT NULL DEFAULT '{}',
 enabled boolean NOT NULL DEFAULT true,"firstSeenAt" timestamptz NOT NULL DEFAULT now(),"lastPushAt" timestamptz NOT NULL DEFAULT now(),
 "updatedBy" text,"updatedAt" timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS loss_display_idx ON call_loss_lines("calledNumberDisplay");
CREATE OR REPLACE FUNCTION call_loss_phone(p text) RETURNS text LANGUAGE sql IMMUTABLE STRICT AS $$
 SELECT CASE WHEN n ~ '^1[0-9]{10}$' THEN n END FROM
 (SELECT regexp_replace(regexp_replace(p,'[[:space:]()-]','','g'),'^(0086|[+]86|86)(1[0-9]{10})$','\2') n) q
$$;
CREATE OR REPLACE FUNCTION call_loss_sync_key() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF EXISTS(SELECT 1 FROM ticket_kinds WHERE id=NEW."kindId" AND key='call_loss') THEN
  NEW."lossPhoneKey":=call_loss_phone(NEW."contactPhone");
 ELSE NEW."lossPhoneKey":=NULL; END IF;
 RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER call_loss_sync_key BEFORE INSERT OR UPDATE OF "contactPhone","kindId" ON tickets FOR EACH ROW EXECUTE FUNCTION call_loss_sync_key();
UPDATE tickets t SET "lossPhoneKey"=call_loss_phone(t."contactPhone") FROM ticket_kinds k
 WHERE t."kindId"=k.id AND k.key='call_loss' AND t."deletedAt" IS NULL AND t.status<>'completed'
 AND t."lossPhoneKey" IS DISTINCT FROM call_loss_phone(t."contactPhone");
INSERT INTO call_loss_events("callSessionId","ticketId","eventType","customerPhone","phoneKey","calledNumber","callStartedAt","receivedAt",raw)
 SELECT "callSessionId","ticketId",'CREATE',"customerPhone",call_loss_phone("customerPhone"),"calledNumber","callStartedAt","createdAt",raw FROM ticket_call_loss_details ON CONFLICT ("callSessionId") DO NOTHING;
INSERT INTO call_loss_lines("calledNumberRaw","calledNumberDisplay","skillGroups","firstSeenAt","lastPushAt")
 SELECT "calledNumber",regexp_replace("calledNumber",'^0086',''),array_remove(array_agg(DISTINCT "skillGroup"),NULL),min("createdAt"),max("createdAt")
 FROM ticket_call_loss_details WHERE nullif(trim("calledNumber"),'') IS NOT NULL GROUP BY "calledNumber" ON CONFLICT DO NOTHING;
COMMIT;
