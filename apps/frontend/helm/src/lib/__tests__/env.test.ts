import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const load = async () => (await import('../env')).env;

describe('env', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    delete window.__TROPIS_CONFIG__;
    document.body.textContent = '';
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('the image: /config.js wins over what the build knew', async () => {
    vi.stubEnv('VITE_RUNTIME_CONFIG', 'true');
    vi.stubEnv('VITE_API_BASE_URL', 'https://build.example');
    window.__TROPIS_CONFIG__ = {
      VITE_API_BASE_URL: 'https://api.staging.example',
      VITE_TENANT_ID: 'acme',
      VITE_TRACES_SAMPLE_RATIO: '0.1',
    };
    expect(await load()).toMatchObject({
      VITE_API_BASE_URL: 'https://api.staging.example',
      VITE_TENANT_ID: 'acme',
      VITE_TRACES_SAMPLE_RATIO: 0.1,
    });
  });

  // Reproduces the gap: production linked every tool to a port on the
  // reader's own machine.
  it('links the tools that are named, and in production no others', async () => {
    vi.stubEnv(
      'VITE_TOOL_URLS',
      'grafana=https://g.example/a, jaeger=https://j',
    );
    expect((await load()).VITE_TOOL_URLS).toEqual({
      grafana: 'https://g.example/a',
      jaeger: 'https://j',
    });
    vi.resetModules();
    vi.unstubAllEnvs();
    expect((await load()).VITE_TOOL_URLS).toBeUndefined();
    vi.resetModules();
    vi.stubEnv('DEV', false);
    expect((await load()).VITE_TOOL_URLS).toEqual({});
  });

  it('a shell or a dev server: the values of the build', async () => {
    vi.stubEnv('VITE_API_BASE_URL', 'https://build.example');
    expect((await load()).VITE_API_BASE_URL).toBe('https://build.example');
  });

  it('the image without /config.js says so instead of calling localhost', async () => {
    vi.stubEnv('VITE_RUNTIME_CONFIG', 'true');
    await expect(load()).rejects.toThrow('/config.js');
    expect(document.body.textContent).toContain('Reload the page');
  });
});
