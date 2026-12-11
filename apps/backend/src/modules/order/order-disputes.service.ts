import {
  Injectable,
  BadRequestException,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import type { AuthenticatedIdentity } from '../../shared/auth/authenticated-identity';
import { OpenDisputeDto, ResolveDisputeDto } from './dto/order-dispute.dto';
@Injectable()
export class OrderDisputesService {
  constructor(private readonly prisma: PrismaService) {}
  async open(id: bigint, body: OpenDisputeDto, actor: AuthenticatedIdentity) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM pedidos WHERE id = ${id} FOR UPDATE`;
      const order = await tx.order.findFirst({
        where: {
          id,
          OR: [
            { clientId: BigInt(actor.id) },
            { service: { providerId: BigInt(actor.id) } },
          ],
        },
      });
      if (!order) throw new NotFoundException('Pedido não encontrado');
      if (
        !['EM_ANDAMENTO', 'AGUARDANDO_CONFIRMACAO_CLIENTE'].includes(
          order.status,
        )
      )
        throw new BadRequestException(
          'Problemas podem ser reportados durante ou após o atendimento, antes da confirmação',
        );
      const existing = await tx.orderDispute.findFirst({
        where: { orderId: id, status: { in: ['OPEN', 'UNDER_REVIEW'] } },
      });
      if (existing) return existing;
      return tx.orderDispute.create({
        data: {
          orderId: id,
          openedBy: actor.role,
          openedById: BigInt(actor.id),
          reason: body.reason,
          description: body.description,
          status: 'OPEN',
        },
      });
    });
  }
  async list(id: bigint, actor: AuthenticatedIdentity) {
    const order = await this.prisma.order.findFirst({
      where: {
        id,
        OR: [
          { clientId: BigInt(actor.id) },
          { service: { providerId: BigInt(actor.id) } },
        ],
      },
      select: { id: true },
    });
    if (!order) throw new NotFoundException('Pedido não encontrado');
    return this.prisma.orderDispute.findMany({
      where: { orderId: id },
      orderBy: { createdAt: 'desc' },
      take: 20,
    });
  }
  listOpen() {
    return this.prisma.orderDispute.findMany({
      where: { status: { in: ['OPEN', 'UNDER_REVIEW'] } },
      orderBy: { createdAt: 'asc' },
      take: 100,
    });
  }
  async resolve(id: bigint, body: ResolveDisputeDto, adminId: bigint) {
    const changed = await this.prisma.orderDispute.updateMany({
      where: { id, status: { in: ['OPEN', 'UNDER_REVIEW'] } },
      data: {
        status: body.status,
        resolution: body.resolution,
        resolvedAt: new Date(),
        resolvedById: adminId,
      },
    });
    if (!changed.count)
      throw new BadRequestException('Problema inexistente ou já encerrado');
    return { id, status: body.status };
  }
}
