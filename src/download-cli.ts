import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import * as cache from '@actions/cache';
import * as core from '@actions/core';
import * as tc from '@actions/tool-cache';

const CLI_REPO = 'game-ci/cli';
const ROLLING_EDGE_TAG = 'edge';
const RELEASE_TAG = /^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

/** Only release names of game-ci/cli reach the download URL, so no input can point it elsewhere. */
function assertCliVersion(version: string): void {
  const valid = version === 'latest' || version === ROLLING_EDGE_TAG || RELEASE_TAG.test(version);
  if (!valid) {
    throw new Error(
      `Invalid cliVersion "${version}": use "latest", "edge" or a release tag such as "v0.1.0".`,
    );
  }
}

export function assetNameFor(platform: NodeJS.Platform, arch: string): string {
  const targets: Partial<Record<NodeJS.Platform, Partial<Record<string, string>>>> = {
    linux: { x64: 'linux-x64', arm64: 'linux-arm64' },
    darwin: { x64: 'macos-x64', arm64: 'macos-arm64' },
    win32: { x64: 'windows-x64' },
  };

  const target = targets[platform]?.[arch];
  if (!target)
    throw new Error(`Unsupported platform/arch for the game-ci CLI: ${platform}/${arch}`);

  const extension = platform === 'win32' ? 'zip' : 'tar.gz';

  return `game-ci-${target}.${extension}`;
}

/** The binary's name once extracted - matches release-cli.yml's per-platform `binary` matrix value. */
export function binaryNameFor(platform: NodeJS.Platform): string {
  return platform === 'win32' ? 'game-ci.exe' : 'game-ci';
}

/**
 * Downloads (or reuses a cached copy of) the game-ci CLI release archive
 * matching the current runner, extracts it, and returns the path to the
 * binary inside.
 *
 * The archive - not a bare binary - is what's published: cli.ts resolves
 * its own static assets (default-build-script/, platforms/*,
 * unity-config/services-config.json.template, all needed for Docker
 * volume mounts) relative to its own directory on disk, and those assets
 * aren't embedded in the compiled binary itself. dist/ ships as the
 * binary's sibling inside the archive - see game-ci/cli#73.
 *
 * Cached via @actions/cache (GitHub's cache service), keyed by the
 * resolved release tag, so repeat jobs on ephemeral, GitHub-hosted
 * runners skip the download entirely - @actions/tool-cache alone only
 * survives for the life of one runner's disk, which GitHub-hosted
 * runners don't persist between jobs. "latest" is resolved to its
 * concrete tag first (via the GitHub Releases API) so it still hits the
 * cache without ever pinning a job to a stale version: a fresh release
 * resolves to a new tag, and the cache simply misses once for it.
 *
 * "edge" is the rolling build of game-ci/cli's main branch: its assets
 * change under the same tag, so it is downloaded on every run and never
 * cached.
 *
 * @param version A release tag (e.g. "v0.1.0"), "latest", or "edge".
 */
export async function downloadCli(version: string, githubToken?: string): Promise<string> {
  assertCliVersion(version);
  const asset = assetNameFor(process.platform, process.arch);
  const binaryName = binaryNameFor(process.platform);
  const resolvedVersion =
    version === 'latest' ? await resolveLatestTag(fetch, githubToken) : version;

  const cacheable = resolvedVersion !== ROLLING_EDGE_TAG;

  const cached = cacheable ? await restoreFromCache(resolvedVersion, binaryName) : null;
  if (cached) return cached;

  const url = `https://github.com/${CLI_REPO}/releases/download/${resolvedVersion}/${asset}`;

  core.info(`Downloading game-ci CLI ${resolvedVersion} from ${url}`);
  const archivePath = await tc.downloadTool(url);
  const digest = createHash('sha256')
    .update(await fs.readFile(archivePath))
    .digest('hex');
  core.info(`Downloaded ${asset} (sha256 ${digest})`);
  const extractedDir =
    process.platform === 'win32'
      ? await tc.extractZip(archivePath)
      : await tc.extractTar(archivePath);

  const binaryPath = path.join(extractedDir, binaryName);
  if (process.platform !== 'win32') {
    await fs.chmod(binaryPath, 0o755);
  }

  if (cacheable) await saveToCache(resolvedVersion, binaryName, extractedDir);

  return binaryPath;
}

/** Resolves "latest" to its concrete release tag so it can be cached like any other version. */
export async function resolveLatestTag(
  fetchFn: typeof fetch = fetch,
  githubToken?: string,
): Promise<string> {
  const headers: Record<string, string> = { Accept: 'application/vnd.github+json' };
  // Actions runners share IPs across many concurrent jobs from unrelated
  // repos/orgs, so the unauthenticated rate limit (60 req/hour per IP) gets
  // exhausted by traffic this job never generated - confirmed live via this
  // repo's own large test matrix (85 jobs), which failed widely with
  // "GitHub API returned 403" once every job resolved "latest", and again
  // live on a consumer's matrix (game-ci/unity-test-runner#328).
  //
  // The first fix here checked process.env.GITHUB_TOKEN/GH_TOKEN, believing
  // that covered it. It does not: GitHub Actions does not inject GITHUB_TOKEN
  // into a JS action's process environment automatically - a calling
  // workflow has to set it explicitly via env:, which #328's reporter's
  // workflow (and, realistically, most consumers') never had reason to do.
  // So this was unauthenticated for effectively every consumer, not just the
  // rare ones under heavy load.
  //
  // The githubToken *input* is different: it defaults to `${{ github.token
  // }}`, which GitHub Actions populates on every run whether or not the
  // workflow author does anything - so passing it here is the one path that
  // actually reaches "authenticated by default" instead of "authenticated
  // only for workflows that happen to also set GITHUB_TOKEN for some other
  // reason". The env vars stay as a fallback for the CLI/install.sh path,
  // which has no Action input to read from.
  const token = githubToken || process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
  if (token) headers.Authorization = `Bearer ${token}`;

  const response = await fetchFn(`https://api.github.com/repos/${CLI_REPO}/releases/latest`, {
    headers,
  });
  if (!response.ok) {
    throw new Error(
      `Failed to resolve the latest game-ci CLI release: GitHub API returned ${response.status}.`,
    );
  }
  const body = (await response.json()) as { tag_name?: string };
  if (!body.tag_name) {
    throw new Error('Failed to resolve the latest game-ci CLI release: response had no tag_name.');
  }
  return body.tag_name;
}

function cacheDirFor(version: string): string {
  return path.join(os.tmpdir(), 'game-ci-cli-cache', version);
}

function cacheKeyFor(version: string, binaryName: string): string {
  return `game-ci-cli-${version}-${binaryName}`;
}

async function restoreFromCache(version: string, binaryName: string): Promise<string | null> {
  if (!cache.isFeatureAvailable()) return null;

  const cacheDir = cacheDirFor(version);
  try {
    const hitKey = await cache.restoreCache([cacheDir], cacheKeyFor(version, binaryName));
    if (!hitKey) return null;

    const binaryPath = path.join(cacheDir, binaryName);
    // Cache restore doesn't guarantee the executable bit survives.
    if (process.platform !== 'win32') await fs.chmod(binaryPath, 0o755);

    core.info(`Restored game-ci CLI ${version} from cache`);
    return binaryPath;
  } catch (error) {
    core.warning(
      `Failed to restore game-ci CLI from cache: ${error instanceof Error ? error.message : String(error)}`,
    );
    return null;
  }
}

async function saveToCache(
  version: string,
  binaryName: string,
  extractedDir: string,
): Promise<void> {
  if (!cache.isFeatureAvailable()) return;

  const cacheDir = cacheDirFor(version);
  try {
    await fs.mkdir(path.dirname(cacheDir), { recursive: true });
    await fs.cp(extractedDir, cacheDir, { recursive: true });
    await cache.saveCache([cacheDir], cacheKeyFor(version, binaryName));
  } catch (error) {
    // A cache miss on save (e.g. another concurrent job already saved this
    // key) isn't fatal - the download itself already succeeded.
    core.warning(
      `Failed to save game-ci CLI to cache: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
