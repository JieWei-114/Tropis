// @ts-check
import eslint from '@eslint/js';
import eslintPluginPrettierRecommended from 'eslint-plugin-prettier/recommended';
import globals from 'globals';
import tseslint from 'typescript-eslint';

// Module code logs through createLogger() with an explicit event name;
// Nest's Logger and PinoLogger records carry no event.
const LOGGER_IMPORTS = [
  {
    name: '@nestjs/common',
    importNames: ['Logger'],
    message: 'Use createLogger() from kernel/observability/logger.',
  },
  {
    name: 'nestjs-pino',
    importNames: ['PinoLogger', 'InjectPinoLogger'],
    message: 'Use createLogger() from kernel/observability/logger.',
  },
];

const MONGO_CONNECTION_IMPORTS = [
  {
    name: '@nestjs/mongoose',
    importNames: ['InjectConnection', 'getConnectionToken'],
    message:
      'Use your own models (MongooseModule.forFeature + @InjectModel); the connection belongs to infrastructure/documents.',
  },
  {
    name: 'mongoose',
    importNames: ['default', 'connection', 'createConnection', 'model'],
    message:
      'Use your own models (MongooseModule.forFeature + @InjectModel); the connection belongs to infrastructure/documents.',
  },
];

export default tseslint.config(
  {
    ignores: ['eslint.config.mjs', 'src/gen/**', '**/authz.wasm.ts'],
  },
  eslint.configs.recommended,
  ...tseslint.configs.recommendedTypeChecked,
  eslintPluginPrettierRecommended,
  {
    languageOptions: {
      globals: {
        ...globals.node,
        ...globals.jest,
      },
      sourceType: 'commonjs',
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  {
    rules: {
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-floating-promises': 'error',
      // A `_` in front says it is there for the signature.
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_' },
      ],
      'prettier/prettier': ['error', { endOfLine: 'auto' }],
      // Every record goes through the logger (kernel/observability/logger.ts)
      // so it carries trace ids, redaction and the shared record shape.
      'no-console': 'error',
      // The raw Mongo connection reaches any collection by name; repositories
      // get their own models from MongooseModule.forFeature instead, so
      // every collection keeps one owner (src/config/data-owners.ts).
      'no-restricted-imports': [
        'error',
        { paths: [...LOGGER_IMPORTS, ...MONGO_CONNECTION_IMPORTS] },
      ],
    },
  },
  {
    files: ['src/kernel/observability/**'],
    rules: {
      'no-restricted-imports': ['error', { paths: MONGO_CONNECTION_IMPORTS }],
    },
  },
  {
    // The documents capability owns the connection (health, transactions,
    // the collection-owner check); tests read the stores directly to check
    // what the code wrote.
    files: [
      'src/infrastructure/documents/adapters/**',
      'src/**/__tests__/**',
      'test/**',
    ],
    rules: {
      'no-restricted-imports': ['error', { paths: LOGGER_IMPORTS }],
    },
  },
  {
    // What a test takes from a mock or a parsed answer is `any`, and
    // `expect(mock.method)` names a method without calling it.
    files: ['src/**/__tests__/**', 'test/**'],
    rules: {
      '@typescript-eslint/no-unsafe-argument': 'off',
      '@typescript-eslint/no-unsafe-assignment': 'off',
      '@typescript-eslint/no-unsafe-call': 'off',
      '@typescript-eslint/no-unsafe-member-access': 'off',
      '@typescript-eslint/no-unsafe-return': 'off',
      '@typescript-eslint/unbound-method': 'off',
    },
  },
  {
    // A port takes its tenant as an argument (docs/architecture.md, store
    // fences): one read from the ambient scope can be lost or be another's.
    files: ['src/infrastructure/**'],
    ignores: ['src/**/__tests__/**'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector:
            'ImportSpecifier[imported.name=/^(currentTenant|requireTenant|TenantContext)$/]',
          message: 'Take the TenantId as an argument.',
        },
      ],
    },
  },
  {
    // One-off CLI scripts print to the terminal and, with no Nest app to
    // inject models, open their own Mongo connection (scripts/lib/db.ts).
    files: ['scripts/**'],
    rules: {
      'no-console': 'off',
      'no-restricted-imports': ['error', { paths: LOGGER_IMPORTS }],
    },
  },
  {
    // The migrate job has no Nest app either, and changes collections, not
    // models.
    files: ['src/infrastructure/migrations/adapters/**'],
    rules: {
      'no-restricted-imports': ['error', { paths: LOGGER_IMPORTS }],
    },
  },
);
