# Notifications

NotificationService owns event content and channel delivery. The legacy
NotificationEmailService resolves IDs and delegates; it owns no templates or URL
rules. Links resolve NOTIFICATION_FRONTEND_URL, then FRONTEND_URL, then the first
PUBLIC_FRONTEND_ORIGINS, then localhost locally. Invalid protocols and non-HTTPS
production URLs fail configuration.

## Durable order notifications

Creation and provider departure call NotificationOutboxService.enqueueOrder in
the order/timeline transaction. Each event has separate email, push and in-app
jobs with recipient/content snapshots. Existing events are not backfilled.
Other events retain best-effort delivery.

Outside NODE_ENV=test, NotificationModule polls every five seconds, processes at
most 25 jobs per cycle, claims one at a time with SKIP LOCKED and renews a
two-minute lease every 30 seconds. Crashed workers leave work recoverable after
lease expiry. Failures back off up to one hour without discarding jobs. Successful
channels are not retried because another channel failed. Set
NOTIFICATION_OUTBOX_ENABLED=false to pause consumption (enqueue continues).
Apply the migration before deploying writers/worker. Tests call runOnce().

In-app uses a unique event_key, preventing duplicates after a crash between
insert and acknowledgment. Email uses a stable idempotency key; protection depends
on transport/provider and retention window. SMTP and FCM cannot guarantee
exactly-once: a crash/timeout after external send but before acknowledgment can
resend. Push data includes eventId for consumer deduplication. Partial multi-device
failure can retry already successful devices. Delivery is at-least-once.
Missing email transport and failed push deliveries remain pending.

Monitor pending count, oldest created_at/available_at and attempts in
notification_outbox. Investigate recurring deferred-delivery logs. Logs omit
recipients, bodies and credentials. Payloads contain PII; apply the team's
retention policy before deleting delivered rows, noting deletion also removes
event-level deduplication history.
