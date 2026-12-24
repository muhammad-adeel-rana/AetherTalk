DROP INDEX messages_pending_idx;
CREATE INDEX messages_pending_idx ON messages (recipient_id, server_ts, id) WHERE delivered_at IS NULL;
