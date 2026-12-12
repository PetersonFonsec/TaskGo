import {
  Injectable,
  ForbiddenException,
  UnauthorizedException,
  ConflictException,
} from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { NotificationOutboxService } from '../notification/notification-outbox.service';
import type { AuthenticatedIdentity } from '../../shared/auth/authenticated-identity';

@Injectable()
export class OrderTransitionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationOutboxService,
  ) {}
  async transition(
    id: bigint,
    user: AuthenticatedIdentity,
    from: 'AGENDADO' | 'EM_DESLOCAMENTO',
    to: 'EM_DESLOCAMENTO' | 'EM_ANDAMENTO',
    event: 'PROVIDER_ON_THE_WAY' | 'SERVICE_STARTED',
  ) {
    if (!user?.id) throw new UnauthorizedException();
    if (user.role !== 'PRESTADOR') throw new ForbiddenException();
    const outcome = await this.prisma.$transaction(async (tx) => {
      const result = await tx.order.updateMany({
        where: {
          id,
          status: from,
          service: {
            providerId: BigInt(user.id),
            provider: { status: 'APPROVED' },
          },
          payment: { method: 'PIX', status: { in: ['CAPTURED', 'PAGO'] } },
        },
        data: { status: to },
      });
      if (result.count !== 1) {
        const order = await tx.order.findFirst({
          where: { id, service: { providerId: BigInt(user.id) } },
          select: {
            status: true,
            service: { select: { provider: { select: { status: true } } } },
            payment: { select: { method: true, status: true } },
          },
        });
        if (!order)
          throw new ForbiddenException(
            'Pedido indisponível para este prestador',
          );
        if (order.service.provider.status !== 'APPROVED')
          throw new ForbiddenException(
            'O prestador precisa estar aprovado para realizar o serviço',
          );
        if (
          order.payment?.method !== 'PIX' ||
          !['CAPTURED', 'PAGO'].includes(order.payment.status)
        )
          throw new ConflictException(
            'O PIX deste pedido ainda não está confirmado como pago',
          );
        if (order.status !== from)
          throw new ConflictException(
            from === 'EM_DESLOCAMENTO'
              ? 'Para iniciar o serviço, o pedido precisa estar em deslocamento'
              : 'Para sair para o atendimento, o pedido precisa estar agendado',
          );
        throw new ConflictException(
          'O pedido foi atualizado. Atualize a página e tente novamente',
        );
      }
      await tx.orderTimeline.create({
        data: {
          orderId: id,
          event,
          createdBy: 'PRESTADOR',
          createdAt: new Date(),
        },
      });
      if (event === 'PROVIDER_ON_THE_WAY')
        await this.notifications.enqueueOrder(tx, 'on-the-way', id);
      return { id: id.toString(), status: to };
    });
    return outcome;
  }
}
