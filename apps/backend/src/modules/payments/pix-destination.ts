import { BadRequestException } from '@nestjs/common';
import { PixDestination } from './payment-gateway';

export function normalizePixDestination(input: PixDestination): PixDestination {
  const key = ['CPF', 'CNPJ', 'PHONE'].includes(input.type)
    ? input.key.replace(/[\s().+-]/g, '')
    : input.key.trim();
  const patterns = {
    CPF: /^\d{11}$/,
    CNPJ: /^\d{14}$/,
    PHONE: /^(?:55)?\d{10,11}$/,
    EMAIL: /^[^\s@]+@[^\s@]+\.[^\s@]+$/,
    RANDOM: /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i,
  };
  if (!patterns[input.type]?.test(key))
    throw new BadRequestException('Chave PIX inválida para o tipo informado');
  return { key, type: input.type };
}
