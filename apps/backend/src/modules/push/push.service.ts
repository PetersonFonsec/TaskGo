import { Injectable, Logger } from '@nestjs/common';
import { DevicePlatform, Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';

import { PrismaService } from '../../prisma/prisma.service';
import { lockSession } from '../auth/session-lock';
import { PushMessage, PushTransport } from './push-transport';

interface PushClaim {
  id: string;
  leaseToken: string;
}

interface Device {
  id: bigint;
  token: string;
  session_family_id: string;
}

// A new session on the same device must not inherit a pending delivery.
function fingerprint(device: Device): string {
  return createHash('sha256')
    .update(`${device.id}/${device.session_family_id}`)
    .digest('hex');
}

@Injectable()
export class PushService {
  private readonly logger = new Logger(PushService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly transport: PushTransport,
  ) {}

  /**
   * Registra (ou transfere) o token para o usuário e a sessão atuais. Um token
   * pertence a um aparelho só: se outra conta entrou no mesmo aparelho, ele
   * muda de dono e de sessão, e a conta anterior deixa de receber nele.
   *
   * Só registra se a sessão estiver ativa e for do usuário. A checagem e a
   * gravação rodam sob o mesmo bloqueio de sessão usado no logout, então um
   * logout concorrente nunca deixa o aparelho vinculado. Devolve false quando
   * a sessão não está ativa.
   */
  async registerDevice(
    userId: bigint,
    token: string,
    platform: DevicePlatform,
    sessionFamilyId: string,
  ): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      await lockSession(tx, sessionFamilyId);
      const [active] = await tx.$queryRaw<Array<{ id: bigint }>>`
        SELECT id FROM refresh_tokens
         WHERE family_id = ${sessionFamilyId}
           AND usuario_id = ${userId}
           AND revoked_at IS NULL
           AND used_at IS NULL
           AND expires_at > (now() AT TIME ZONE 'UTC')
         LIMIT 1`;
      if (!active) return false;
      await tx.deviceToken.upsert({
        where: { token },
        create: { userId, token, platform, sessionFamilyId },
        update: { userId, platform, sessionFamilyId, lastSeenAt: new Date() },
      });
      return true;
    });
  }

  /**
   * Remove o aparelho do usuário. Uma sessão só remove os aparelhos dela ou
   * os registrados sem sessão; nunca os de outra sessão da mesma conta.
   */
  async unregisterDevice(
    userId: bigint,
    token: string,
    sessionFamilyId: string | null = null,
  ): Promise<void> {
    await this.prisma.deviceToken.deleteMany({
      where: sessionFamilyId
        ? {
            userId,
            token,
            OR: [{ sessionFamilyId }, { sessionFamilyId: null }],
          }
        : { userId, token, sessionFamilyId: null },
    });
  }

  /**
   * Nunca rejeita: o push complementa o e-mail e não pode travar o pedido.
   * Só envia para aparelhos ligados a uma sessão ativa do usuário. Registros
   * legados sem sessão não recebem e são apagados aqui; o app volta a
   * registrá-los depois de um novo login.
   */
  async sendToUser(userId: bigint, message: PushMessage): Promise<void> {
    try {
      await this.sendToUserOrThrow(userId, message);
    } catch (error) {
      this.logger.error(`Falha ao enviar push: ${(error as Error).name}`);
    }
  }

  /** Delivery-aware API used by the outbox. Transient errors must propagate. */
  async sendToUserOrThrow(
    userId: bigint,
    message: PushMessage,
    claim?: PushClaim,
  ): Promise<void> {
    await this.prisma.deviceToken.deleteMany({
      where: { userId, sessionFamilyId: null },
    });
    const eligible = await this.prisma.$queryRaw<Device[]>`
        SELECT d.id, d.token, d.session_family_id FROM device_tokens d
         WHERE d.usuario_id = ${userId}
           AND EXISTS (
             SELECT 1 FROM refresh_tokens r
              WHERE r.family_id = d.session_family_id
                AND r.usuario_id = d.usuario_id
                AND r.revoked_at IS NULL
                AND r.used_at IS NULL
                AND r.expires_at > (now() AT TIME ZONE 'UTC'))`;
    const devices = claim
      ? await this.pendingDevices(claim, eligible)
      : eligible;
    if (devices.length === 0) return;
    const { invalidTokens, failedTokens } = await this.transport.send(
      devices.map((device) => device.token),
      message,
    );
    if (claim) {
      const failed = new Set(failedTokens);
      const invalid = new Set(invalidTokens);
      const pending = devices.filter(
        ({ token }) => failed.has(token) && !invalid.has(token),
      );
      await this.prisma.$transaction(async (tx) => {
        await this.saveProgress(tx, claim, pending);
        const obsolete = devices.filter(({ token }) => invalid.has(token));
        if (obsolete.length) {
          await tx.deviceToken.deleteMany({
            where: {
              userId,
              OR: obsolete.map(({ id, session_family_id }) => ({
                id,
                sessionFamilyId: session_family_id,
              })),
            },
          });
        }
      });
      if (pending.length) throw new Error('Push delivery incomplete');
      return;
    }
    if (invalidTokens.length > 0) {
      await this.prisma.deviceToken.deleteMany({
        where: { token: { in: invalidTokens } },
      });
    }
    if (failedTokens?.length) throw new Error('Push delivery incomplete');
  }

  private async pendingDevices(
    claim: PushClaim,
    eligible: Device[],
  ): Promise<Device[]> {
    // Freeze the initial audience even if the transport throws before returning a result.
    const [row] = await this.prisma.$queryRaw<{ pending: string[] }[]>`
      UPDATE notification_outbox
      SET push_pending_devices = COALESCE(push_pending_devices, ${JSON.stringify(eligible.map(fingerprint))}::jsonb)
      WHERE id = ${claim.id} AND channel = 'push' AND lease_token = ${claim.leaseToken}
        AND lease_until > now() AND delivered_at IS NULL
      RETURNING push_pending_devices AS pending`;
    if (!row) throw new Error('Push lease lost');
    const pending = new Set(row.pending);
    const devices = eligible.filter((device) =>
      pending.has(fingerprint(device)),
    );
    if (!devices.length && pending.size)
      await this.saveProgress(this.prisma, claim, []);
    return devices;
  }

  private async saveProgress(
    tx: Prisma.TransactionClient,
    claim: PushClaim,
    pending: Device[],
  ) {
    const updated = await tx.$executeRaw`
      UPDATE notification_outbox SET push_pending_devices = ${JSON.stringify(pending.map(fingerprint))}::jsonb
      WHERE id = ${claim.id} AND channel = 'push' AND lease_token = ${claim.leaseToken}
        AND lease_until > now() AND delivered_at IS NULL`;
    if (!updated) throw new Error('Push lease lost');
  }
}
