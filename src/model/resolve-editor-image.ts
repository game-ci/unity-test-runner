import { getExecOutput } from '@actions/exec';

interface ImageSelection {
  customImage?: string;
  repository: string;
  generation: string;
}

async function isLocal(image: string): Promise<boolean> {
  const { exitCode, stderr } = await getExecOutput('docker', ['image', 'inspect', image], {
    silent: true,
    ignoreReturnCode: true,
  });
  if (exitCode === 0) return true;
  if (stderr.includes(`No such image: ${image}`)) return false;
  throw new Error(`Docker could not inspect ${image}: ${stderr.trim()}`);
}

export async function resolveEditorImage(
  image: string,
  { customImage, repository, generation }: ImageSelection,
  inspect = isLocal,
  request: (url: string, options: RequestInit) => Promise<Response> = fetch,
): Promise<string> {
  if (customImage || generation || repository !== 'unityci/editor') return image;

  const generation4 = `${image.slice(0, -1)}4`;
  for (const candidate of [image, generation4]) {
    if (await inspect(candidate)) return candidate;

    const tag = candidate.slice('unityci/editor:'.length);
    const url = `https://hub.docker.com/v2/repositories/unityci/editor/tags/${encodeURIComponent(tag)}/`;
    let status: number;
    try {
      const response = await request(url, { signal: AbortSignal.timeout(5000) });
      status = response.status;
      await response.body?.cancel();
    } catch (error) {
      throw new Error(
        `Could not check ${candidate} on Docker Hub. Set containerRegistryImageVersion or customImage to use a known image.`,
        { cause: error },
      );
    }
    if (status === 200) return candidate;
    if (status !== 404) {
      throw new Error(
        `Docker Hub returned HTTP ${status} while checking ${candidate}. Set containerRegistryImageVersion or customImage to use a known image.`,
      );
    }
  }

  throw new Error(`Unity editor images ${image} and ${generation4} are unavailable on Docker Hub.`);
}
