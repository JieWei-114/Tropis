import { OnApplicationShutdown, OnModuleInit } from '@nestjs/common';
import { Client } from '@elastic/elasticsearch';
import { createLogger } from '../../../../kernel/observability/logger';
import type { MutualTls } from '../../../connections/tls';
import { probeCapability, type CapabilityHealth } from '../../../capability';
import type {
  SearchDocument,
  SearchDriver,
  SearchEngineQuery,
  SearchFieldMapping,
  SearchIndexDefinition,
  SearchResult,
} from '../../search.port';
import { SEARCH_TENANT_FIELD } from '../../search.port';

const TENANT_TEMPLATE = {
  tenant_keyword: {
    match: SEARCH_TENANT_FIELD,
    mapping: { type: 'keyword' as const },
  },
};

/** How often a version not published yet is looked up again. */
const PUBLISHED_CHECK_MS = 30_000;

interface IndexVersion {
  /** This process's index: `<index>_v<version>`. */
  versioned: string;
  /** Whether queries read it. */
  published: boolean;
  checkedAt: number;
}

function errorType(err: unknown): string | undefined {
  return (err as { meta?: { body?: { error?: { type?: string } } } }).meta?.body
    ?.error?.type;
}

export interface ElasticsearchOptions {
  node: string;
  username?: string;
  password?: string;
  tls?: MutualTls;
}

export class ElasticsearchSearchDriver
  implements SearchDriver, OnModuleInit, OnApplicationShutdown
{
  private readonly logger = createLogger('search');
  private readonly es: Client;
  private readonly versions = new Map<string, IndexVersion>();

  constructor(options: ElasticsearchOptions, client?: Client) {
    this.es =
      client ??
      new Client({
        node: options.node,
        auth: options.username
          ? { username: options.username, password: options.password ?? '' }
          : undefined,
        tls: options.tls,
        maxRetries: 3,
        requestTimeout: 10_000,
      });
  }

  async onModuleInit(): Promise<void> {
    try {
      const info = await this.es.info();
      this.logger.info('connected', 'Elasticsearch connected', {
        'db.elasticsearch.cluster.name': info.cluster_name,
      });
    } catch (err) {
      this.logger.warn(
        'unreachable',
        'Elasticsearch is not reachable on startup; search is unavailable',
        {},
        err,
      );
    }
  }

  async onApplicationShutdown(): Promise<void> {
    await this.es.close().catch(() => undefined);
  }

  /**
   * The index of a version is `<index>_v<version>`; queries read the alias
   * `<index>`, which points at one of them. An installation from before
   * versions has a plain index under that name: it is served, and written to,
   * like an older version until publishIndex() replaces it.
   *
   * Creates this version with an explicit mapping (and the alias when nothing
   * has the name yet), or adds missing fields to it. A dynamic template keeps
   * the tenant field a keyword even where a mapping update is skipped, and an
   * index whose tenant field is mapped otherwise is refused: a text field
   * would let the tenant filter match on tokens (`acme` inside `acme-corp`).
   */
  async ensureIndex(
    index: string,
    { version, fields }: SearchIndexDefinition,
  ): Promise<void> {
    const versioned = `${index}_v${version}`;
    this.versions.set(index, { versioned, published: false, checkedAt: 0 });
    const taken = await this.es.indices.exists({ index });
    if (await this.create(versioned, fields, taken ? undefined : index)) {
      this.logger.info('index-created', 'Search index created', {
        'search.index': versioned,
      });
    } else {
      // An index created before a field existed gets the field added; a field
      // that already exists with another type is left alone (and logged): it
      // needs a new version.
      await this.es.indices
        .putMapping({
          index: versioned,
          dynamic_templates: [TENANT_TEMPLATE],
          properties: fields,
        })
        .catch((err: unknown) =>
          this.logger.warn(
            'mapping-not-updated',
            'Search index mapping not updated',
            { 'search.index': versioned },
            err,
          ),
        );
      if (!taken)
        await this.es.indices.putAlias({ index: versioned, name: index });
    }
    if (!(await this.isPublished(index))) {
      this.logger.warn(
        'index-not-published',
        'Queries still read another version of a search index; rebuild it to move them (docs/deployment.md#search-index-versions)',
        { 'search.index': versioned },
      );
      await this.assertTenantKeyword(index);
    }
    await this.assertTenantKeyword(versioned);
  }

  /** False when it was there already. */
  private async create(
    index: string,
    properties: Record<string, SearchFieldMapping>,
    alias: string | undefined,
  ): Promise<boolean> {
    if (await this.es.indices.exists({ index })) return false;
    try {
      await this.es.indices.create({
        index,
        mappings: { dynamic_templates: [TENANT_TEMPLATE], properties },
        ...(alias && { aliases: { [alias]: {} } }),
      });
      return true;
    } catch (err) {
      if (errorType(err) === 'resource_already_exists_exception') return false;
      throw err;
    }
  }

  private async assertTenantKeyword(index: string): Promise<void> {
    const mapping = await this.es.indices.getMapping({ index });
    for (const [name, entry] of Object.entries(mapping)) {
      const tenant = entry.mappings?.properties?.[SEARCH_TENANT_FIELD] as
        | { type?: string }
        | undefined;
      if (tenant?.type !== 'keyword') {
        throw new Error(
          `Search index ${name} maps ${SEARCH_TENANT_FIELD} as ${tenant?.type ?? 'nothing'}, not keyword; writes are refused until it is deleted and rebuilt`,
        );
      }
    }
  }

  /** What the alias points at; empty when the name is a plain index. */
  private async servedVersions(index: string): Promise<string[]> {
    const served = await this.es.indices.getAlias(
      { name: index },
      { ignore: [404] },
    );
    return 'error' in served ? [] : Object.keys(served);
  }

  /**
   * Whether queries read this process's version. A no is asked again now and
   * then, since another process publishes it.
   */
  private async isPublished(index: string): Promise<boolean> {
    const state = this.versions.get(index);
    if (!state) return true;
    if (
      !state.published &&
      Date.now() - state.checkedAt >= PUBLISHED_CHECK_MS
    ) {
      state.published = (await this.servedVersions(index)).includes(
        state.versioned,
      );
      state.checkedAt = Date.now();
    }
    return state.published;
  }

  /**
   * One request, so a query finds the old index or the new one, never none.
   * What the name stood for before goes with it: a copy nobody writes to any
   * more would only keep personal data around.
   */
  async publishIndex(index: string): Promise<void> {
    const { versioned } = this.versions.get(index)!;
    const served = await this.servedVersions(index);
    if (served.length === 1 && served[0] === versioned) return;
    await this.es.indices.refresh({ index: versioned });
    const old = served.length
      ? served.filter((name) => name !== versioned)
      : [index];
    await this.es.indices.updateAliases({
      actions: [
        ...old.map((name) => ({ remove_index: { index: name } })),
        { add: { index: versioned, alias: index } },
      ],
    });
    this.logger.info(
      'index-published',
      'Queries read the new version of the search index',
      { 'search.index': versioned, 'search.index_deleted': old.join(',') },
    );
  }

  /**
   * Writes go through the name queries read, so they follow it wherever it is
   * moved, and to this process's version as well until it is the one.
   */
  async put(index: string, docId: string, doc: SearchDocument): Promise<void> {
    if (await this.isPublished(index)) {
      await this.es.index({ index, id: docId, document: doc });
      return;
    }
    await this.es.index({
      index: this.versions.get(index)!.versioned,
      id: docId,
      document: doc,
    });
    try {
      await this.es.index({ index, id: docId, document: doc });
    } catch (err) {
      // The older mapping may not take what the new one was made for; it is
      // replaced soon, and must not hold back the write that counts.
      if ((err as { statusCode?: number }).statusCode !== 400) throw err;
      this.logger.warn(
        'old-index-refused',
        'The version of the search index being replaced refused a document',
        { 'search.index': index },
        err,
      );
    }
  }

  /**
   * Treats "not there" as success: without `ignore: [404]` a delete of a
   * never-indexed id (an earlier indexing failure, a redelivered delete)
   * turns an already-satisfied delete into a permanent handler failure.
   */
  async delete(index: string, docId: string): Promise<void> {
    const names = (await this.isPublished(index))
      ? [index]
      : [this.versions.get(index)!.versioned, index];
    for (const name of names) {
      await this.es.delete({ index: name, id: docId }, { ignore: [404] });
    }
  }

  async search(
    index: string,
    query: SearchEngineQuery,
  ): Promise<SearchResult<SearchDocument>> {
    const result = await this.es.search<SearchDocument>({
      index,
      from: query.from,
      size: query.size,
      query: {
        bool: {
          must: {
            multi_match: {
              query: query.text,
              fields: query.fields,
              // A field an older index version holds as a number does not
              // match text; without this it would fail the whole query.
              lenient: true,
              ...(query.fuzzy ? { fuzziness: 'AUTO' } : {}),
            },
          },
          filter: { term: { [query.filter.field]: query.filter.value } },
        },
      },
    });

    const total =
      typeof result.hits.total === 'number'
        ? result.hits.total
        : (result.hits.total?.value ?? 0);

    return {
      hits: result.hits.hits
        .map((h) => h._source)
        .filter((s): s is SearchDocument => s !== undefined),
      total,
    };
  }

  health(): Promise<CapabilityHealth> {
    return probeCapability('elasticsearch', () => this.es.ping());
  }
}
