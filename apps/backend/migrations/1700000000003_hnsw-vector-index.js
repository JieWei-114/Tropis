/**
 * Replaces the IVFFlat index on vector_embeddings with HNSW.
 *
 * IVFFlat learns its list centroids from the rows present when the index is
 * built; built on an empty table (as 1700000000000 did) the centroids mean
 * nothing, and with probes = 1 a query scans one list. The tenant and
 * collection predicates are applied after the index scan, so a tenant whose
 * rows sit in other lists got fewer than k results, often none. HNSW needs
 * no training, and the engine's similarity query turns on iterative index
 * scans (pgvector >= 0.8, hnsw.iterative_scan = relaxed_order), which keep
 * scanning until k rows pass the filters.
 *
 * Non-destructive: the new index is built before the old one is dropped,
 * and no row changes. Both statements run CONCURRENTLY (no transaction), so
 * writes continue while the index builds; IF [NOT] EXISTS makes a re-run
 * after a partial run safe.
 */

exports.shorthands = undefined;

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.up = (pgm) => {
  pgm.noTransaction();
  pgm.sql(`
    CREATE INDEX CONCURRENTLY IF NOT EXISTS vector_embeddings_embedding_hnsw_idx
    ON vector_embeddings USING hnsw (embedding vector_cosine_ops);
  `);
  pgm.sql('DROP INDEX CONCURRENTLY IF EXISTS vector_embeddings_embedding_idx;');
};

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.down = (pgm) => {
  pgm.noTransaction();
  pgm.sql(`
    CREATE INDEX CONCURRENTLY IF NOT EXISTS vector_embeddings_embedding_idx
    ON vector_embeddings USING ivfflat (embedding vector_cosine_ops)
    WITH (lists = 10);
  `);
  pgm.sql(
    'DROP INDEX CONCURRENTLY IF EXISTS vector_embeddings_embedding_hnsw_idx;',
  );
};
