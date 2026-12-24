import { applyRenamedKeys } from '../renamed-keys';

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

  it('keeps the new key when both are set, and treats an empty old one as unset', () => {
    const env: NodeJS.ProcessEnv = {
      MINIO_BUCKET: 'old',
      S3_BUCKET: 'new',
      MINIO_PORT: '',
    };
    expect(applyRenamedKeys(env)).not.toContain('MINIO_PORT');
    expect(env.S3_BUCKET).toBe('new');
    expect(env.S3_PORT).toBeUndefined();
  });
});
