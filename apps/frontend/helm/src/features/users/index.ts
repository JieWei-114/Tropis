import { lazy } from 'react';

// Public surface of the users feature — pages import from here only.
export { UserTable } from './components/UserTable';
export { UserModal } from './components/UserModal';
export { directoryQuery, useUsers } from './api/queries';
export { useUserPoints, useUserSearch, useSimilarUsers } from './api/queries';
export { useInvitationChain, useInvited } from './api/queries';
export {
  useCreateUser,
  useReplaceUser,
  useDeleteUser,
  useUploadAvatar,
  useSetUserRoles,
} from './api/mutations';
export { useUserView } from './useUserView';
export type { Role } from './roles';

/** Loaded when it is opened. */
export const Invitations = lazy(() => import('./components/Invitations'));
export const InvitedList = lazy(() =>
  import('./components/Invitations').then((m) => ({ default: m.InvitedList })),
);

/** Loaded when the map is opened. */
export const SimilarityMap = lazy(() => import('./components/SimilarityMap'));
