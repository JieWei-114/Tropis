// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getReleases, parseNotes } from '../server/releases';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('releases', () => {
  it("reads Release Please's notes as text", () => {
    const notes = [
      '## [1.1.0](https://x) (2026-12-20)',
      '### Features',
      '* **helm:** browse every event ([#12](https://x)) ([abc1234](https://x))',
      '* a [map](https://x) of `users`',
      '### Reverts',
    ].join('\n\n');
    expect(parseNotes(notes)).toEqual([
      {
        title: 'Features',
        changes: ['helm: browse every event', 'a map of users'],
      },
    ]);
  });

  it('keeps what it knew when GitHub does not answer', async () => {
    // Arrange
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const release = {
      tag_name: 'v1.0.0',
      name: null,
      body: '* first',
      html_url: 'https://x/v1.0.0',
      published_at: '2026-12-01T00:00:00Z',
      draft: false,
      prerelease: false,
    };
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 403 }))
      .mockResolvedValueOnce(
        Response.json([
          { ...release, tag_name: 'desktop-latest', prerelease: true },
          { ...release, tag_name: 'sdk-v2.0.0' },
          release,
          { ...release, draft: true },
        ]),
      )
      .mockRejectedValueOnce(new Error('timeout'));
    vi.stubGlobal('fetch', fetchMock);

    // Act
    const [never, known, away] = [
      await getReleases(),
      await getReleases(),
      await getReleases(),
    ];

    // Assert
    expect(never).toBeNull();
    expect(known?.map(({ version }) => version)).toEqual(['v1.0.0']);
    expect(away).toEqual(known);
  });
});
