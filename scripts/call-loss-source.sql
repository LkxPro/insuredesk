BEGIN;
CREATE TABLE IF NOT EXISTS call_loss_source_backup ("ticketId" text PRIMARY KEY,source text NOT NULL);
INSERT INTO call_loss_source_backup SELECT t.id,t.source FROM tickets t JOIN ticket_kinds k ON k.id=t."kindId"
 JOIN ticket_call_loss_details d ON d."ticketId"=t.id WHERE k.key='call_loss' AND t.source='external_channel' ON CONFLICT DO NOTHING;
UPDATE tickets t SET source='call_loss' FROM call_loss_source_backup b WHERE b."ticketId"=t.id AND t.source=b.source;
COMMIT;
