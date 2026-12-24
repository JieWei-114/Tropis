import type { OnModuleInit } from '@nestjs/common';
import { isTenantId, type TenantId } from '../../kernel/keyspace';
import type { CapabilityHealth } from '../capability';
import {
  VECTOR_DIMENSIONS,
  type VectorDriver,
  type VectorItem,
  type VectorMatch,
  type VectorMetadata,
  type VectorPort,
  type VectorSearchOptions,
} from './vector.port';

export class VectorValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'VectorValidationError';
  }
}

const COLLECTION_PATTERN = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;
const MAX_K = 100;
/** 2000 embeddings are about 6 MB as numbers: what one request may hold. */
const MAX_LIST = 2000;

/** VectorPort over any VectorDriver; the single place its rules are enforced. */
export class VectorClient implements VectorPort, OnModuleInit {
  constructor(private readonly driver: VectorDriver) {}

  /** Lets the engine prepare its storage; Nest calls hooks on this wrapper only. */
  async onModuleInit(): Promise<void> {
    await (this.driver as Partial<OnModuleInit>).onModuleInit?.();
  }

  upsert(
    tenantId: TenantId,
    collection: string,
    id: string,
    embedding: number[],
    metadata: VectorMetadata = {},
  ): Promise<void> {
    return this.guard(() => {
      this.assertScope(tenantId, collection);
      assertId(id);
      assertEmbedding(embedding);
      return this.driver.upsert(tenantId, collection, id, embedding, metadata);
    });
  }

  get(
    tenantId: TenantId,
    collection: string,
    id: string,
  ): Promise<number[] | null> {
    return this.guard(() => {
      this.assertScope(tenantId, collection);
      assertId(id);
      return this.driver.get(tenantId, collection, id);
    });
  }

  similar(
    tenantId: TenantId,
    collection: string,
    embedding: number[],
    k: number,
    options: VectorSearchOptions = {},
  ): Promise<VectorMatch[]> {
    return this.guard(() => {
      this.assertScope(tenantId, collection);
      assertEmbedding(embedding);
      if (!Number.isInteger(k) || k <= 0 || k > MAX_K) {
        throw new VectorValidationError(
          `k must be an integer in 1..${MAX_K}, got ${k}`,
        );
      }
      const excludeIds = options.excludeIds ?? [];
      excludeIds.forEach(assertId);
      return this.driver.similar(
        tenantId,
        collection,
        embedding,
        k,
        excludeIds,
      );
    });
  }

  list(
    tenantId: TenantId,
    collection: string,
    limit: number,
  ): Promise<VectorItem[]> {
    return this.guard(() => {
      this.assertScope(tenantId, collection);
      if (!Number.isInteger(limit) || limit <= 0 || limit > MAX_LIST) {
        throw new VectorValidationError(
          `limit must be an integer in 1..${MAX_LIST}, got ${limit}`,
        );
      }
      return this.driver.list(tenantId, collection, limit);
    });
  }

  delete(tenantId: TenantId, collection: string, id: string): Promise<void> {
    return this.guard(() => {
      this.assertScope(tenantId, collection);
      assertId(id);
      return this.driver.delete(tenantId, collection, id);
    });
  }

  health(): Promise<CapabilityHealth> {
    return this.driver.health();
  }

  private assertScope(tenantId: TenantId, collection: string): void {
    if (!isTenantId(tenantId)) {
      throw new VectorValidationError(
        `Invalid tenant id ${JSON.stringify(tenantId)}`,
      );
    }
    if (
      typeof collection !== 'string' ||
      !COLLECTION_PATTERN.test(collection)
    ) {
      throw new VectorValidationError(
        `Collection ${JSON.stringify(collection)} must be lowercase kebab-case`,
      );
    }
  }

  private guard<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return fn();
    } catch (err) {
      return Promise.reject(err as Error);
    }
  }
}

function assertId(id: string): void {
  if (typeof id !== 'string' || id.length === 0) {
    throw new VectorValidationError(
      'Vector item id must be a non-empty string',
    );
  }
}

function assertEmbedding(embedding: number[]): void {
  if (
    !Array.isArray(embedding) ||
    embedding.length !== VECTOR_DIMENSIONS ||
    !embedding.every((v) => typeof v === 'number' && Number.isFinite(v))
  ) {
    throw new VectorValidationError(
      `Embedding must be ${VECTOR_DIMENSIONS} finite numbers`,
    );
  }
}
