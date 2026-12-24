// Public surface of the users feature — pages import from here only.
export { UserTable } from './components/UserTable';
export { UserModal } from './components/UserModal';
export { directoryQuery, useUsers } from './api/queries';
export { useUserSearch, useSimilarUsers } from './api/queries';
export {
  useCreateUser,
  useReplaceUser,
  useDeleteUser,
  useUploadAvatar,
  useSetUserRoles,
} from './api/mutations';
export { useUserView } from './useUserView';
export type { Role } from './roles';
