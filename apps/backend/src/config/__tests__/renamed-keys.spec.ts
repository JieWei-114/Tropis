import { applyRenamedKeys, RENAMED_KEYS } from '../renamed-keys';

describe('applyRenamedKeys', () => {
  // A deployment still on MINIO_* must keep working for one release.
  it('fills an unset new key from its old name, and names the old keys used', () => {
    // Arrange
    const env: NodeJS.ProcessEnv = {
      MINIO_ENDPOINT: 's3.example.com',
      MINIO_ACCESS_KEY: 'a',
    };

    // Act
    const used = applyRenamedKeys(env);

    // Assert
    expect(env.S3_ENDPOINT).toBe('s3.example.com');
    expect(env.S3_ACCESS_KEY).toBe('a');
    expect(used).toEqual(['MINIO_ENDPOINT', 'MINIO_ACCESS_KEY']);
  });

  it('keeps the new key when both are set', () => {
    const env: NodeJS.ProcessEnv = {
      MINIO_BUCKET: 'old',
      S3_BUCKET: 'new',
    };
    applyRenamedKeys(env);
    expect(env.S3_BUCKET).toBe('new');
  });

  it('treats an empty old key as unset', () => {
    const env: NodeJS.ProcessEnv = { MINIO_PORT: '' };
    expect(applyRenamedKeys(env)).toEqual([]);
    expect(env.S3_PORT).toBeUndefined();
  });

  it('maps every old MINIO_* key to an S3_* key', () => {
    for (const [old, current] of Object.entries(RENAMED_KEYS)) {
      expect(current).toBe(old.replace(/^MINIO_/, 'S3_'));
    }
  });
});
