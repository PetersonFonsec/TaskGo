CREATE TABLE notification_outbox (
  id TEXT PRIMARY KEY,
  channel TEXT NOT NULL CHECK (channel IN ('email', 'push', 'in-app')),
  payload JSONB NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  available_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  lease_until TIMESTAMPTZ,
  lease_token TEXT,
  delivered_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX notification_outbox_pending_idx ON notification_outbox (available_at)
  WHERE delivered_at IS NULL;
ALTER TABLE notificacoes ADD COLUMN event_key TEXT;
CREATE UNIQUE INDEX notificacoes_event_key_unique ON notificacoes(event_key);
