import type { SearchIndexDefinition } from '../../../infrastructure/search/search.port';

/**
 * The search index and vector collection holding user profiles. Both are
 * read models of the user store: rebuilt from it, never written elsewhere.
 * The names are stored data (the index, the vector rows): a rename is a
 * reindex.
 */
export const USER_SEARCH_INDEX = 'users';
export const USER_VECTOR_COLLECTION = 'user-profile';

/**
 * The mapping of USER_SEARCH_INDEX. Changing the type or analyzer of a field
 * takes the next version, which is served once a rebuild has filled it
 * (docs/deployment.md#search-index-versions).
 */
export const USER_SEARCH_MAPPING: SearchIndexDefinition = {
  version: 1,
  fields: {
    id: { type: 'keyword' },
    name: { type: 'text', analyzer: 'standard' },
    email: { type: 'text', analyzer: 'standard' },
    status: { type: 'keyword' },
    age: { type: 'integer' },
  },
};
