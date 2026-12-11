import type { AuthenticatedIdentity } from '../../../../shared/auth/authenticated-identity';
export class ProviderOnTheWayCommand {
  constructor(
    public readonly id: bigint,
    public readonly actor: AuthenticatedIdentity,
  ) {}
}
export class StartOrderCommand {
  constructor(
    public readonly id: bigint,
    public readonly actor: AuthenticatedIdentity,
  ) {}
}
