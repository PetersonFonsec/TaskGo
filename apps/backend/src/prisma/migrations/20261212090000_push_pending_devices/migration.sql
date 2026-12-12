-- NULL until the first push attempt, then only pending device/session fingerprints.
ALTER TABLE notification_outbox ADD COLUMN push_pending_devices JSONB;
