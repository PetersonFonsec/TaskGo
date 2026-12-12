-- Legacy rows are handled on claim. No backfill or payload changes.
ALTER TABLE notification_outbox
  ADD COLUMN email_first_attempt_at TIMESTAMPTZ,
  ADD COLUMN email_transport TEXT,
  ADD COLUMN email_last_error TEXT,
  ADD COLUMN email_ambiguous_at TIMESTAMPTZ,
  ADD COLUMN email_review_at TIMESTAMPTZ;
