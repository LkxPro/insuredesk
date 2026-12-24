UPDATE tickets t SET source=b.source FROM call_loss_source_backup b WHERE b."ticketId"=t.id AND t.source='call_loss';
