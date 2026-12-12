import { ForbiddenException, Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { PixDestination } from './payment-gateway';
import { normalizePixDestination } from './pix-destination';

@Injectable()
export class PayoutDestinationService {
  constructor(private readonly prisma: PrismaService) {}
  private async provider(userId: string) {
    const provider = await this.prisma.provider.findUnique({
      where: { id: BigInt(userId) },
      select: { id: true },
    });
    if (!provider)
      throw new ForbiddenException('Disponível apenas para prestadores');
    return provider.id;
  }
  async get(userId: string) {
    const providerId = await this.provider(userId);
    const profile = await this.prisma.providerPayoutProfile.findUnique({
      where: { providerId },
      select: { pixKey: true, pixKeyType: true },
    });
    return { key: profile?.pixKey ?? '', type: profile?.pixKeyType ?? 'CPF' };
  }
  async settlements(userId: string) {
    const providerId = await this.provider(userId);
    const rows = await this.prisma.paymentSettlement.findMany({
      where: { payment: { order: { service: { providerId } } } },
      orderBy: { createdAt: 'desc' },
      take: 50,
      select: {
        amountCents: true,
        status: true,
        completedAt: true,
        payment: { select: { orderId: true } },
      },
    });
    return rows.map((row) => ({
      orderId: row.payment.orderId.toString(),
      amount: row.amountCents / 100,
      status: row.status,
      completedAt: row.completedAt,
    }));
  }
  async save(userId: string, input: PixDestination) {
    const providerId = await this.provider(userId);
    const destination = normalizePixDestination(input);
    await this.prisma.providerPayoutProfile.upsert({
      where: { providerId },
      create: {
        providerId,
        pixKey: destination.key,
        pixKeyType: destination.type,
      },
      update: { pixKey: destination.key, pixKeyType: destination.type },
    });
    // Existing payments retain the destination captured at checkout.
    return destination;
  }
}
