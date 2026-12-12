# Notifications

NotificationService owns event content and channel delivery. WelcomeEmailHandler resolves the registered user and delegates to notifyWelcome. Links resolve NOTIFICATION_FRONTEND_URL, then FRONTEND_URL, then the first
PUBLIC_FRONTEND_ORIGINS, then localhost locally. Invalid protocols and non-HTTPS
production URLs fail configuration.

## Durable order notifications

The same transaction records the transition, timeline and notification intents.
Creation targets the provider. Acceptance, refusal/cancellation by the provider,
departure and completion by the provider target the client. Payment confirmation
(checkout or reconciliation) and expiration target both parties. Client confirmation
queues a provider notice and an email-only review invitation to the client.
Other notices use independent email, push and in-app jobs. IDs include the order,
event, recipient and channel. No historical events are backfilled.

Outside NODE_ENV=test, NotificationModule polls every five seconds, processes at
most 25 jobs per cycle, claims one at a time with SKIP LOCKED and renews a
two-minute lease every 30 seconds. Crashed workers leave work recoverable after
lease expiry. Failures back off up to one hour without discarding jobs. Successful
channels are not retried because another channel failed. Set
NOTIFICATION_OUTBOX_ENABLED=false to pause consumption (enqueue continues).
Apply the migration before deploying writers/worker. Tests call runOnce().

In-app uses a unique event_key, preventing duplicates after a crash between
insert and acknowledgment. Push retries recheck live sessions and only target
pending devices after a recorded result. A crash before recording an external
response can still cause duplicate delivery. See [push retries](../push/README.md).

Email retries reuse the job ID. Inspect email_review_at and email_last_error for
terminal failures separately from pending jobs. See [email retry limits and
retention](../../../../../docs/email-notifications.md) before rollout or replay.

Monitor pending count, oldest created_at/available_at and attempts in
notification_outbox. Investigate recurring deferred-delivery logs. Logs omit
recipients, bodies and credentials. Payloads contain PII; apply the team's
retention policy before deleting delivered rows, noting deletion also removes
event-level deduplication history.
