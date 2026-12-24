/** Invalidating `all` refetches every list of users: directory, search, neighbours. */
export const userKeys = {
  all: () => ['users'] as const,
  list: () => ['users', 'list'] as const,
  points: () => ['users', 'points'] as const,
  search: (q: string) => ['users', 'search', q] as const,
  similar: (id: string) => ['users', 'similar', id] as const,
  invitations: (id: string) => ['users', 'invitations', id] as const,
  /** Outside `all`: a changed name does not change the picture. */
  avatar: (id: string) => ['user-avatar', id] as const,
};
