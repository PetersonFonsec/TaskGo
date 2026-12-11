import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { AuthenticatedIdentity } from '../../../shared/auth/authenticated-identity';

export function participantWhere(
  id: bigint,
  actor: AuthenticatedIdentity,
): Prisma.OrderWhereInput {
  if (!actor?.id) throw new UnauthorizedException();
  if (actor.role === 'CLIENTE') return { id, clientId: BigInt(actor.id) };
  if (actor.role === 'PRESTADOR')
    return { id, service: { providerId: BigInt(actor.id) } };
  throw new ForbiddenException();
}
