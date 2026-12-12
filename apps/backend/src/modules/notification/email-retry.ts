import { ResendDeliveryError } from './resend-email.transport';

const MAX_ATTEMPTS = 24;

export class EmailReviewRequired extends Error {
  constructor(
    readonly reason:
      | 'window_elapsed'
      | 'attempts_exhausted'
      | 'transport_changed'
      | 'smtp_unconfirmed',
  ) {
    super(reason);
  }
}

// The DB computes the window on claim, including recovery of an expired lease.
export function checkEmailClaim(
  job: {
    attempts: number;
    email_expired: boolean;
    email_transport: string | null;
  },
  provider?: string,
) {
  if (job.email_expired) throw new EmailReviewRequired('window_elapsed');
  if (job.attempts > MAX_ATTEMPTS)
    throw new EmailReviewRequired('attempts_exhausted');
  if (job.email_transport && job.email_transport !== provider)
    throw new EmailReviewRequired('transport_changed');
  // An SMTP claim may have completed before the process lost its lease.
  if (provider === 'smtp' && job.attempts > 1)
    throw new EmailReviewRequired('smtp_unconfirmed');
}

export function emailFailure(
  error: unknown,
  attempts: number,
  transport: string | null,
) {
  if (error instanceof EmailReviewRequired)
    return { reason: error.reason, review: true, ambiguous: true };
  if (!transport)
    return {
      reason: 'unconfigured',
      review: attempts >= MAX_ATTEMPTS,
      ambiguous: false,
    };
  const resend = error instanceof ResendDeliveryError ? error : undefined;
  const classification = resend?.classification ?? 'ambiguous';
  return {
    reason: resend
      ? `${classification}/${resend.status ?? 'network'}/${resend.code}`
      : 'ambiguous',
    review:
      classification === 'permanent' ||
      attempts >= MAX_ATTEMPTS ||
      transport === 'smtp',
    ambiguous: classification === 'ambiguous',
  };
}
