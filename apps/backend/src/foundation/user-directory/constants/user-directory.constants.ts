/**
 * The search index and vector collection holding user profiles. Both are
 * read models of the user store: rebuilt from it, never written elsewhere.
 * The names are stored data (the index, the vector rows): a rename is a
 * reindex.
 */
export const USER_SEARCH_INDEX = 'users';
export const USER_VECTOR_COLLECTION = 'user-profile';
