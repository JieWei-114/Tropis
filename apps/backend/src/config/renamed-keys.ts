/**
 * Configuration keys that were renamed, old → new. A deployment that still
 * sets an old key keeps working for one release: before validation the old
 * value fills the new key (when that is unset), and a warning names every
 * old key still in use. Remove an entry one release after its rename; the
 * schema and the code only know the new names.
 */
export const RENAMED_KEYS: Readonly<Record<string, string>> = {
  // The object store is any S3-compatible service, whichever runs locally.
  MINIO_ENDPOINT: 'S3_ENDPOINT',
  MINIO_PORT: 'S3_PORT',
  MINIO_USE_SSL: 'S3_USE_SSL',
  MINIO_ACCESS_KEY: 'S3_ACCESS_KEY',
  MINIO_SECRET_KEY: 'S3_SECRET_KEY',
  MINIO_BUCKET: 'S3_BUCKET',
};

const unset = (v: string | undefined) => v === undefined || v === '';

/**
 * Copies each old key's value to its new key when the new key is unset;
 * returns the old keys that were used, so the caller can warn about them.
 * The new key always wins when both are set.
 */
export function applyRenamedKeys(
  env: NodeJS.ProcessEnv,
  renamed: Readonly<Record<string, string>> = RENAMED_KEYS,
): string[] {
  const used: string[] = [];
  for (const [old, current] of Object.entries(renamed)) {
    if (unset(env[old])) continue;
    used.push(old);
    if (unset(env[current])) env[current] = env[old];
  }
  return used;
}
