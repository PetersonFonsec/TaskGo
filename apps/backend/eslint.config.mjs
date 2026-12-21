// @ts-check
import eslint from '@eslint/js';
import eslintPluginPrettierRecommended from 'eslint-plugin-prettier/recommended';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: ['eslint.config.mjs'],
  },
  eslint.configs.recommended,
  ...tseslint.configs.recommended,
  eslintPluginPrettierRecommended,
  {
    languageOptions: {
      globals: {
        ...globals.node,
        ...globals.jest,
      },
      ecmaVersion: 5,
      sourceType: 'module',
    },
  },
  {
    rules: {
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
    },
  },
  {
    files: ['src/**/*.service.ts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: [
            'TSParameterProperty[parameter.typeAnnotation.typeAnnotation.typeName.name=/^(PrismaService|PrismaClient)$/]',
            'PropertyDefinition[typeAnnotation.typeAnnotation.typeName.name=/^(PrismaService|PrismaClient)$/]',
          ]
            .map(
              (field) =>
                field + ":not([accessibility='private'][readonly=true])",
            )
            .join(', '),
          message: 'Keep Prisma dependencies private readonly in services.',
        },
      ],
    },
  },
  {
    files: ['src/**/*.controller.ts'],
    // The health probe is an infrastructure endpoint, not a business controller.
    ignores: ['src/app.controller.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: '@prisma/client',
              importNames: ['PrismaClient', 'Prisma'],
              message:
                'Controllers must delegate persistence to application services or handlers. Enum imports remain allowed.',
            },
          ],
          patterns: [
            {
              group: ['**/prisma.service', '**/prisma.service.ts'],
              message:
                'Do not inject PrismaService into business controllers; delegate to a service or handler.',
            },
          ],
        },
      ],
    },
  },
);
