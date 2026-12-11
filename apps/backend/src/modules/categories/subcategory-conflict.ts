import { ConflictException } from '@nestjs/common';

/** Uniqueness is enforced by PostgreSQL, including concurrent writers. */
export function rethrowSubcategoryConflict(error: unknown): never {
  if (
    error &&
    typeof error === 'object' &&
    'code' in error &&
    error.code === 'P2002'
  ) {
    throw new ConflictException(
      'Já existe um serviço com esse nome ou identificador nesta categoria.',
    );
  }
  throw error;
}
