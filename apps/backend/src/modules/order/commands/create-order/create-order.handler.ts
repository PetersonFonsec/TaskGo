import {
  orderIntentFingerprint,
  IntentPayload,
} from '../../policies/order-intent.policy';
import { isAddressCovered } from '../../policies/service-coverage.policy';
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { CommandHandler, ICommandHandler } from '@nestjs/cqrs';
import {
  OrderChannel,
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
  Prisma,
} from '@prisma/client';

import { PrismaService } from '../../../../prisma/prisma.service';
import { BookingAvailabilityPolicy } from '../../policies/booking-availability.policy';
import { NotificationOutboxService } from '../../../notification/notification-outbox.service';
import { CreateOrderCommand } from './create-order.command';

const IDEMPOTENCY_KEY = /^[A-Za-z0-9-]{16,100}$/;
export const IDEMPOTENCY_KEY_PAYLOAD_MISMATCH =
  'IDEMPOTENCY_KEY_PAYLOAD_MISMATCH';
type Db = PrismaService | Prisma.TransactionClient;

@CommandHandler(CreateOrderCommand)
export class CreateOrderHandler implements ICommandHandler<CreateOrderCommand> {
  constructor(
    private readonly prisma: PrismaService,
    private readonly availability: BookingAvailabilityPolicy,
    private readonly notifications: NotificationOutboxService,
  ) {}

  async execute({ payload, idempotencyKey }: CreateOrderCommand) {
    const {
      clientId,
      serviceId,
      scheduledFor,
      paymentMethod,
      addressId,
      channel,
    } = payload;
    if (
      !clientId ||
      !/^[1-9]\d*$/.test(serviceId) ||
      !addressId ||
      !scheduledFor
    )
      throw new BadRequestException(
        'serviceId, addressId and scheduledFor are required',
      );
    if (idempotencyKey !== undefined && !IDEMPOTENCY_KEY.test(idempotencyKey))
      throw new BadRequestException('Invalid Idempotency-Key');
    // Repetição de uma criação já concluída: devolve o pedido original antes de
    // qualquer validação de horário (o horário já está ocupado por ele mesmo).
    const replay = await this.findReplay(
      this.prisma,
      clientId,
      idempotencyKey,
      payload,
    );
    if (replay) return replay;
    if (paymentMethod && paymentMethod !== PaymentMethod.PIX)
      throw new BadRequestException('Only PIX is supported');
    const scheduledAt = new Date(scheduledFor);
    if (
      !Number.isFinite(scheduledAt.getTime()) ||
      scheduledAt.getTime() <= Date.now() ||
      scheduledAt.getTime() > Date.now() + 90 * 86400000
    )
      throw new BadRequestException('Choose a future scheduled slot');
    const fingerprint = idempotencyKey ? orderIntentFingerprint(payload) : null;
    const transaction = this.prisma.$transaction(async (tx) => {
      const service = await tx.service.findUnique({
        where: { id: BigInt(serviceId) },
        include: {
          provider: {
            include: {
              serviceAreas: { where: { active: true } },
              user: { select: { id: true, email: true, name: true } },
            },
          },
        },
      });
      if (!service) throw new NotFoundException('Service not found');
      // All booking writers serialize on the provider, including bookings for different services.
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(${service.providerId})::text`;
      // Com o lock: uma requisição concorrente com a mesma chave já terminou.
      const concurrent = await this.findReplay(
        tx,
        clientId,
        idempotencyKey,
        payload,
      );
      if (concurrent)
        return { order: concurrent, service, replayed: true as const };
      if (service.status !== 'ATIVO' || service.provider.status !== 'APPROVED')
        throw new BadRequestException('Service is not available');
      const address = await tx.address.findFirst({
        where: {
          id: BigInt(addressId),
          userId: BigInt(clientId),
          active: true,
        },
      });
      if (
        !address ||
        !address.street ||
        !address.city ||
        !address.state ||
        !address.cep ||
        address.lat === null ||
        address.lng === null ||
        !Number.isFinite(address.lat) ||
        !Number.isFinite(address.lng) ||
        Math.abs(address.lat) > 90 ||
        Math.abs(address.lng) > 180
      )
        throw new BadRequestException(
          'Select a complete active address belonging to the client',
        );
      const covered = isAddressCovered(service.provider.serviceAreas, address);
      if (!covered)
        throw new BadRequestException(
          'Address is outside the provider service area',
        );
      const slot = await this.availability.ensureAvailable(
        service,
        scheduledAt,
        tx,
      );
      const {
        street,
        number,
        complement,
        neighborhood,
        city,
        state,
        cep,
        lat,
        lng,
      } = address;
      const order = await tx.order.create({
        data: {
          clientId: BigInt(clientId),
          serviceId: service.id,
          status: OrderStatus.AGUARDANDO_APROVACAO,
          estimatedPrice: service.basePrice,
          finalPrice: service.basePrice,
          scheduledFor: scheduledAt,
          scheduledEnd: new Date(slot.endsAt),
          priceAdjusted: false,
          channel: channel ?? OrderChannel.WEB,
          idempotencyKey: idempotencyKey ?? null,
          idempotencyFingerprint: fingerprint,
          payment: {
            create: {
              method: paymentMethod || PaymentMethod.PIX,
              status: PaymentStatus.CREATED,
              amount: service.basePrice,
            },
          },
          addressSnap: {
            create: {
              street,
              number,
              complement,
              neighborhood,
              city,
              state,
              cep,
              lat,
              lng,
            },
          },
          orderTimeline: {
            create: {
              event: 'REQUESTED',
              createdBy: 'CLIENTE',
              createdAt: new Date(),
            },
          },
        },
        include: { payment: true, addressSnap: true },
      });
      await this.notifications.enqueueOrder(tx, 'requested', order.id);
      return { order, service, replayed: false as const };
    });
    const result = await transaction.catch(async (error: unknown) => {
      // Mesma chave criada em paralelo sob o lock de outro prestador: o
      // índice único recusou a segunda; compara com o pedido que ficou.
      const replayed =
        idempotencyKey &&
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
          ? await this.findReplay(
              this.prisma,
              clientId,
              idempotencyKey,
              payload,
            )
          : null;
      if (!replayed) throw error;
      return { order: replayed, service: null, replayed: true as const };
    });
    if (result.replayed) return result.order;
    return result.order;
  }

  /**
   * Pedido já criado por este cliente com esta chave. Só é uma repetição se a
   * intenção for a mesma (impressão digital igual); senão é 409 definitivo.
   */
  private async findReplay(
    db: Db,
    clientId: string,
    idempotencyKey: string | undefined,
    payload: IntentPayload,
  ) {
    if (!idempotencyKey) return null;
    const order = await db.order.findFirst({
      where: { clientId: BigInt(clientId), idempotencyKey },
      include: { payment: true, addressSnap: true },
    });
    if (!order) return null;
    // Sem impressão digital gravada não há como provar a mesma intenção.
    if (order.idempotencyFingerprint !== orderIntentFingerprint(payload))
      throw new ConflictException({
        message: 'Idempotency-Key already used for a different order',
        errorCode: IDEMPOTENCY_KEY_PAYLOAD_MISMATCH,
      });
    return order;
  }
}
