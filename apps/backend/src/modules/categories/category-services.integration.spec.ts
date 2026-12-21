import { integrationDatabase } from '../../../test/integration-database';
import { ConflictException, NotFoundException } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { PrismaService } from '../../prisma/prisma.service';
import { CategoryServicesService } from './category-services.service';

const databaseUrl = integrationDatabase('PROXI_TEST_DATABASE_URL');
const describeDatabase = databaseUrl ? describe : describe.skip;

describeDatabase('Subcategory normalized-name uniqueness (PostgreSQL)', () => {
  const schema = `catalog_${randomUUID().replaceAll('-', '')}`;
  const url = new URL(databaseUrl ?? 'postgresql://unused/unused');
  url.searchParams.set('schema', schema);
  const prisma = new PrismaClient({
    datasources: { db: { url: url.toString() } },
  });
  const service = new CategoryServicesService(prisma as PrismaService);
  let schemaCreated = false;
  const backend = resolve(__dirname, '../../..');
  const migration = readFileSync(
    resolve(
      backend,
      'src/prisma/migrations/20261125100000_subcategory_normalized_name_unique/migration.sql',
    ),
    'utf8',
  );

  function execute(sql: string) {
    return spawnSync(
      resolve(backend, 'node_modules/.bin/prisma'),
      ['db', 'execute', '--url', url.toString(), '--stdin'],
      {
        cwd: backend,
        input: `SET search_path TO "${schema}";\n${sql}`,
        encoding: 'utf8',
        timeout: 20_000,
      },
    );
  }

  beforeAll(async () => {
    await prisma.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);
    schemaCreated = true;
    const setup = execute(`
      CREATE TABLE categories (id BIGSERIAL PRIMARY KEY, name TEXT NOT NULL, "isActive" BOOLEAN NOT NULL DEFAULT true);
      CREATE TABLE subcategories (
        id BIGSERIAL PRIMARY KEY, "categoryId" BIGINT NOT NULL REFERENCES categories(id),
        name TEXT NOT NULL, slug TEXT NOT NULL, description TEXT, icon TEXT,
        "sortOrder" INTEGER NOT NULL DEFAULT 0, "isActive" BOOLEAN NOT NULL DEFAULT true,
        "createdAt" TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updatedAt" TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE ("categoryId", slug)
      );
      INSERT INTO categories (id, name) VALUES (1, 'Limpeza'), (2, 'Manutenção');
    `);
    if (setup.status !== 0) throw new Error(setup.stderr);
  });

  afterAll(async () => {
    if (schemaCreated)
      await prisma.$executeRawUnsafe(
        `DROP SCHEMA IF EXISTS "${schema}" CASCADE`,
      );
    await prisma.$disconnect();
  });

  beforeEach(async () => {
    if (!schemaCreated) throw new Error('Missing catalog test schema');
    await prisma.subcategory.deleteMany();
    await prisma.$executeRawUnsafe(
      `DROP INDEX IF EXISTS "${schema}".subcategories_category_id_normalized_name_key`,
    );
    const result = execute(migration);
    if (result.status !== 0) throw new Error(result.stderr);
  });

  it('aborts preflight without deleting or renaming existing duplicates', async () => {
    await prisma.$executeRawUnsafe(
      `DROP INDEX "${schema}".subcategories_category_id_normalized_name_key`,
    );
    await service.create('1', { name: 'Faxina' });
    await service.create('1', { name: ' FAXINA ' });
    const result = execute(migration);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('Duplicate subcategory names');
    expect(
      await prisma.subcategory.findMany({
        select: { name: true },
        orderBy: { id: 'asc' },
      }),
    ).toEqual([{ name: 'Faxina' }, { name: ' FAXINA ' }]);
    await prisma.subcategory.deleteMany();
    const clean = execute(migration);
    if (clean.status !== 0) throw new Error(clean.stderr);
    expect(clean.status).toBe(0);
  });

  it('allows only one of two concurrent normalized-equivalent creates and returns 409', async () => {
    const results = await Promise.allSettled([
      service.create('1', { name: 'Faxina' }),
      service.create('1', { name: ' FAXINA ' }),
    ]);
    expect(results.filter(({ status }) => status === 'fulfilled')).toHaveLength(
      1,
    );
    const failure = results.find(
      (result) => result.status === 'rejected',
    ) as PromiseRejectedResult;
    expect(failure.reason).toBeInstanceOf(ConflictException);
    expect(failure.reason.getStatus()).toBe(409);
    expect(await prisma.subcategory.count({ where: { categoryId: 1n } })).toBe(
      1,
    );
    await expect(
      service.create('2', { name: 'FAXINA' }),
    ).resolves.toMatchObject({ categoryId: 2n });
  });

  it('rejects conflicting renames and keeps the original persisted name', async () => {
    await service.create('1', { name: 'Faxina' });
    const second = await service.create('1', { name: 'Diarista' });
    await expect(
      service.update('1', second.id.toString(), { name: 'faxina' }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(
      await prisma.subcategory.findUnique({
        where: { id: second.id },
        select: { name: true },
      }),
    ).toEqual({ name: 'Diarista' });
  });

  it('allows only one of two concurrent renames to the same normalized name', async () => {
    const first = await service.create('1', { name: 'Original A' });
    const second = await service.create('1', { name: 'Original B' });
    const results = await Promise.allSettled([
      service.update('1', first.id.toString(), { name: 'Novo nome' }),
      service.update('1', second.id.toString(), { name: ' NOVO NOME ' }),
    ]);
    expect(results.filter(({ status }) => status === 'fulfilled')).toHaveLength(
      1,
    );
    const rejected = results.find(
      ({ status }) => status === 'rejected',
    ) as PromiseRejectedResult;
    expect(rejected.reason).toBeInstanceOf(ConflictException);
    expect(rejected.reason.getStatus()).toBe(409);
    const rows = await prisma.subcategory.findMany({ orderBy: { id: 'asc' } });
    expect(
      rows.filter(({ name }) => name.trim().toLowerCase() === 'novo nome'),
    ).toHaveLength(1);
    expect(rows.filter(({ name }) => name.startsWith('Original'))).toHaveLength(
      1,
    );
  });

  it('scopes updates and deletes to the parent category', async () => {
    const item = await service.create('1', { name: 'Faxina' });
    const id = item.id.toString();
    await expect(
      service.update('2', id, { name: 'Nova' }),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.remove('2', id)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(
      await prisma.subcategory.findUnique({ where: { id: item.id } }),
    ).toMatchObject({ categoryId: 1n, name: 'Faxina' });
    await service.remove('1', id);
    expect(await prisma.subcategory.count()).toBe(0);
  });

  it('enforces the constraint for direct writers and inactive records', async () => {
    await service.create('1', { name: 'Faxina', isActive: false });
    await expect(
      prisma.subcategory.create({
        data: {
          categoryId: 1n,
          name: ' FAXINA ',
          slug: randomUUID(),
        },
      }),
    ).rejects.toMatchObject({ code: 'P2002' });
    await expect(
      service.create('1', { name: 'faxina' }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(await prisma.subcategory.count()).toBe(1);
  });

  it('keeps accents and internal whitespace significant and permits editing the same record', async () => {
    for (const name of ['Cafe', 'Café', 'Limpeza geral', 'Limpeza  geral'])
      await service.create('1', { name });
    const item = await service.create('1', { name: 'Faxina' });
    await expect(
      service.update('1', item.id.toString(), { name: ' FAXINA ' }),
    ).resolves.toMatchObject({ id: item.id, name: ' FAXINA ' });
    expect(await prisma.subcategory.count()).toBe(5);
  });
});
