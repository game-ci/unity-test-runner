import { describe, expect, it, vi } from 'vitest';
import { resolveEditorImage } from './resolve-editor-image';

const image = 'unityci/editor:ubuntu-6000.7.0f1-linux-il2cpp-3';
const defaults = { repository: 'unityci/editor', generation: '' };
const uncached = async () => false;

describe('resolveEditorImage', () => {
  it('keeps a cached generation 3 image without contacting the registry', async () => {
    const request = vi.fn();
    await expect(resolveEditorImage(image, defaults, async () => true, request)).resolves.toBe(
      image,
    );
    expect(request).not.toHaveBeenCalled();
  });

  it.each([200, 404])('chooses a published image when generation 3 returns %s', async (status) => {
    const request = vi.fn(async (url: string) => {
      return new Response(null, { status: url.endsWith('-3/') ? status : 200 });
    });
    await expect(resolveEditorImage(image, defaults, uncached, request)).resolves.toBe(
      status === 200 ? image : image.replace(/-3$/, '-4'),
    );
    expect(request).toHaveBeenCalledTimes(status === 200 ? 1 : 2);
  });

  it('reports a registry failure without selecting another generation', async () => {
    const request = vi.fn(async () => new Response(null, { status: 503 }));
    await expect(resolveEditorImage(image, defaults, uncached, request)).rejects.toThrow(
      'HTTP 503',
    );
    expect(request).toHaveBeenCalledTimes(1);
  });

  it.each([
    { generation: '3' },
    { customImage: 'example/editor:custom' },
    { repository: 'example/editor' },
  ])('bypasses discovery for %o', async (override) => {
    const inspect = vi.fn();
    await expect(resolveEditorImage(image, { ...defaults, ...override }, inspect)).resolves.toBe(
      image,
    );
    expect(inspect).not.toHaveBeenCalled();
  });
});
