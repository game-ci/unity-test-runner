import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs/promises';
import * as cache from '@actions/cache';
import * as core from '@actions/core';
import * as tc from '@actions/tool-cache';
import { downloadCli, resolveLatestTag } from './download-cli';

vi.mock('@actions/core');
vi.mock('@actions/cache');
vi.mock('@actions/tool-cache');
vi.mock('node:fs/promises');

// `edge` is a rolling prerelease: game-ci/cli replaces its assets on every
// push to main. Cached under its tag name, a job would keep the first edge
// binary it ever saw.
describe('downloadCli', () => {
  beforeEach(() => {
    vi.mocked(cache.isFeatureAvailable).mockReturnValue(true);
    vi.mocked(cache.restoreCache).mockResolvedValue(undefined);
    vi.mocked(cache.saveCache).mockResolvedValue(1);
    vi.mocked(tc.downloadTool).mockResolvedValue('/tmp/archive');
    vi.mocked(tc.extractTar).mockResolvedValue('/tmp/extracted');
    vi.mocked(tc.extractZip).mockResolvedValue('/tmp/extracted');
    vi.mocked(fs.readFile).mockResolvedValue(Buffer.from('archive'));
  });

  afterEach(() => {
    vi.resetAllMocks();
  });

  it('caches a release tag', async () => {
    await downloadCli('v0.1.83');

    expect(cache.restoreCache).toHaveBeenCalledOnce();
    expect(cache.saveCache).toHaveBeenCalledOnce();
  });

  it('downloads the rolling edge build on every run, without the cache', async () => {
    await downloadCli('edge');

    expect(tc.downloadTool).toHaveBeenCalledWith(
      expect.stringMatching(/^https:\/\/github\.com\/game-ci\/cli\/releases\/download\/edge\//),
    );
    expect(cache.restoreCache).not.toHaveBeenCalled();
    expect(cache.saveCache).not.toHaveBeenCalled();
  });

  it('logs the SHA-256 of the archive it downloaded', async () => {
    await downloadCli('edge');

    expect(core.info).toHaveBeenCalledWith(
      expect.stringContaining(
        'sha256 0eb3e36bfb24dcd9bb1d1bece1531216b59539a8fde17ee80224af0653c92aa3',
      ),
    );
  });

  it.each(['../../../evil/repo/releases/download/v1', 'v1.0.0/../x', 'main', ''])(
    'rejects %j, which is not a release of game-ci/cli',
    async (version) => {
      await expect(downloadCli(version)).rejects.toThrow(/Invalid cliVersion/);
      expect(tc.downloadTool).not.toHaveBeenCalled();
    },
  );
});

// A GitHub Actions JS step does not automatically receive GITHUB_TOKEN in
// process.env - a calling workflow has to set it explicitly via env:. Most
// consumers never had reason to, which is exactly what game-ci/unity-test-
// runner#328 hit: resolveLatestTag() fell back to no token at all, GitHub's
// unauthenticated rate limit (60 req/hour, shared across every job on the
// runner's IP) was exhausted by an unrelated matrix, and "latest" resolution
// failed with a 403 despite the "authenticated when possible" comment above
// it. The githubToken *input* is different - it defaults to `${{ github.token
// }}`, which Actions populates on every run with no consumer action needed -
// so these assertions exist to keep that the primary path, not an
// occasionally-set env var.
describe('resolveLatestTag', () => {
  const originalGithubToken = process.env.GITHUB_TOKEN;
  const originalGhToken = process.env.GH_TOKEN;

  beforeEach(() => {
    delete process.env.GITHUB_TOKEN;
    delete process.env.GH_TOKEN;
  });

  afterEach(() => {
    if (originalGithubToken === undefined) delete process.env.GITHUB_TOKEN;
    else process.env.GITHUB_TOKEN = originalGithubToken;
    if (originalGhToken === undefined) delete process.env.GH_TOKEN;
    else process.env.GH_TOKEN = originalGhToken;
  });

  function fakeFetch(tagName = 'v0.1.0') {
    return vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ tag_name: tagName }),
    });
  }

  it('authenticates with the githubToken input even when no env var is set', async () => {
    const fetchFn = fakeFetch();

    await resolveLatestTag(fetchFn as any, 'gha-token-from-input');

    const headers = fetchFn.mock.calls[0][1].headers;
    expect(headers.Authorization).toBe('Bearer gha-token-from-input');
  });

  it('falls back to GITHUB_TOKEN when no input token is passed', async () => {
    process.env.GITHUB_TOKEN = 'env-github-token';
    const fetchFn = fakeFetch();

    await resolveLatestTag(fetchFn as any);

    const headers = fetchFn.mock.calls[0][1].headers;
    expect(headers.Authorization).toBe('Bearer env-github-token');
  });

  it('sends no Authorization header when neither is available', async () => {
    const fetchFn = fakeFetch();

    await resolveLatestTag(fetchFn as any);

    const headers = fetchFn.mock.calls[0][1].headers;
    expect(headers.Authorization).toBeUndefined();
  });

  it('surfaces the response status when GitHub rejects the request', async () => {
    const fetchFn = vi.fn().mockResolvedValue({ ok: false, status: 403 });

    await expect(resolveLatestTag(fetchFn as any)).rejects.toThrow(/GitHub API returned 403/);
  });
});
