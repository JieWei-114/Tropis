/** Invalidating `all` refetches every list of users: directory, search, neighbours. */
export const userKeys = {
  all: () => ['users'] as const,
  list: () => ['users', 'list'] as const,
  detail: (id: string) => ['users', 'detail', id] as const,
  points: () => ['users', 'points'] as const,
  search: (q: string) => ['users', 'search', q] as const,
  similar: (id: string) => ['users', 'similar', id] as const,
};
