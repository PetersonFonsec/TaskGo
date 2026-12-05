import type { AuthenticatedIdentity } from '../../../../shared/auth/authenticated-identity';
export class GetOrderSummaryQuery {
  constructor(
    public readonly id: bigint,
    public readonly actor: AuthenticatedIdentity,
  ) {}
}
