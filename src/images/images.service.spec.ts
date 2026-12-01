import { ImagesService } from './images.service';
import type { ImageProvider, StockImage } from './providers/image-provider';

function image(provider: 'pixabay' | 'shutterstock', id: string): StockImage {
  return {
    provider,
    id,
    description: '',
    previewUrl: `https://${provider}.test/preview/${id}.jpg`,
    fullUrl: `https://${provider}.test/full/${id}.jpg`,
    width: 640,
    height: 427,
    aspect: 1.5,
    author: 'Ada',
    link: `https://${provider}.test/photos/${id}`,
  };
}

function provider(
  id: 'pixabay' | 'shutterstock',
  over: Partial<ImageProvider> & { terms?: any } = {},
): ImageProvider {
  return {
    id,
    isConfigured: true,
    search: jest.fn().mockResolvedValue({ images: [image(id, '1')], totalCount: 1 }),
    ...over,
    terms: {
      label: id,
      homepage: '',
      license: id === 'pixabay' ? 'free' : 'paid',
      delivery: id === 'pixabay' ? 'copy' : 'hotlink',
      creditInApp: null,
      cacheSeconds: 86400,
      minPerPage: 1,
      maxPerPage: 100,
      ...(over.terms || {}),
    },
  } as ImageProvider;
}

function build(providers: ImageProvider[]) {
  const store = new Map<string, any>();
  const cache: any = {
    get: jest.fn(async (k: string) => store.get(k) ?? null),
    set: jest.fn(async (k: string, v: any) => void store.set(k, v)),
    setMany: jest.fn(async (entries: Array<[string, any]>) => {
      for (const [k, v] of entries) store.set(k, v);
    }),
  };
  const copies: any = {
    copy: jest.fn(async (org: string, p: string, id: string) => ({
      key: `uploads/${org}/stock-${p}-${id}.jpg`,
      url: `https://cdn.test/uploads/${org}/stock-${p}-${id}.jpg`,
    })),
  };
  const shutterstock: any = { isCollectionsConfigured: false };
  return { service: new ImagesService(providers, cache, copies, shutterstock), cache, copies };
}

describe('ImagesService', () => {
  afterEach(() => delete process.env.IMAGE_PROVIDERS);

  it('offers providers in IMAGE_PROVIDERS order and skips unconfigured ones', () => {
    const { service } = build([
      provider('pixabay', { isConfigured: false }),
      provider('shutterstock'),
    ]);
    expect(service.enabled().map((p) => p.id)).toEqual(['shutterstock']);

    process.env.IMAGE_PROVIDERS = 'shutterstock, pixabay';
    const both = build([provider('pixabay'), provider('shutterstock')]);
    expect(both.service.enabled().map((p) => p.id)).toEqual(['shutterstock', 'pixabay']);

    process.env.IMAGE_PROVIDERS = 'pixabay';
    expect(both.service.enabled().map((p) => p.id)).toEqual(['pixabay']);
  });

  it('asks the provider once for a repeated search', async () => {
    const pixabay = provider('pixabay');
    const { service } = build([pixabay]);
    await service.search('Coffee  shop', { perPage: 20 });
    const again = await service.search('coffee shop', { perPage: 20 });
    expect(pixabay.search).toHaveBeenCalledTimes(1);
    expect(again.images[0].id).toBe('1');
    // A different page is a different search.
    await service.search('coffee shop', { perPage: 20, page: 2 });
    expect(pixabay.search).toHaveBeenCalledTimes(2);
  });

  it('copies a photo from a copy provider and saves our URL with its source', async () => {
    const { service, copies } = build([provider('pixabay')]);
    const placed = await service.place('org1', image('pixabay', '42'), true);
    expect(copies.copy).toHaveBeenCalledWith(
      'org1', 'pixabay', '42', 'https://pixabay.test/full/42.jpg', true,
    );
    expect(placed).toEqual({
      url: 'https://cdn.test/uploads/org1/stock-pixabay-42.jpg',
      key: 'uploads/org1/stock-pixabay-42.jpg',
      source: {
        provider: 'pixabay',
        id: '42',
        author: 'Ada',
        link: 'https://pixabay.test/photos/42',
      },
    });
  });

  it("keeps a hotlink provider's own URL", async () => {
    const { service, copies } = build([provider('shutterstock')]);
    const placed = await service.place('org1', image('shutterstock', '7'), true);
    expect(copies.copy).not.toHaveBeenCalled();
    expect(placed.url).toBe('https://shutterstock.test/preview/7.jpg');
    expect(placed.key).toBeUndefined();
  });

  it('refreshes an expired download URL once', async () => {
    const getById = jest.fn().mockResolvedValue({
      ...image('pixabay', '42'),
      fullUrl: 'https://pixabay.test/fresh/42.jpg',
    });
    const { service, copies } = build([provider('pixabay', { getById })]);
    copies.copy.mockRejectedValueOnce(new Error('Download failed with 403'));
    const placed = await service.place('org1', image('pixabay', '42'), false);
    expect(copies.copy).toHaveBeenLastCalledWith(
      'org1', 'pixabay', '42', 'https://pixabay.test/fresh/42.jpg', false,
    );
    expect(placed.url).toContain('stock-pixabay-42');
  });

  it('places an editor pick from the cached search, never from a browser URL', async () => {
    const pixabay = provider('pixabay');
    const { service, copies } = build([pixabay]);
    await service.search('coffee');
    await service.placeById('org1', 'pixabay', '1');
    expect(copies.copy).toHaveBeenCalledWith(
      'org1', 'pixabay', '1', 'https://pixabay.test/full/1.jpg', false,
    );
    await expect(service.placeById('org1', 'pixabay', '999')).rejects.toThrow(
      /no longer available/,
    );
  });

  it('drops a pick that fails to place instead of failing the fill', async () => {
    const { service, copies } = build([provider('pixabay')]);
    copies.copy.mockRejectedValueOnce(new Error('nope'));
    const placed = await service.placeAll('org1', [
      { token: 'a', image: image('pixabay', '1') },
      { token: 'b', image: image('pixabay', '2') },
    ]);
    expect(placed.map((p) => p.token)).toEqual(['b']);
  });

  it('lists paid photos to license and only counts free ones', () => {
    const { service } = build([provider('pixabay'), provider('shutterstock')]);
    const result = service.licensing([
      { token: 'a', replacement: 'u1', shutterstockId: 'SS-1' }, // legacy shape
      { token: 'b', replacement: 'u1', source: { provider: 'shutterstock', id: 'SS-1' } },
      { token: 'c', replacement: 'u2', source: { provider: 'pixabay', id: '9' } },
      { token: 'd', replacement: 'u2', source: { provider: 'pixabay', id: '9' } },
      { token: 'e', replacement: 'upload' },
    ]);
    expect(result.images.map((i) => [i.shutterstockId, i.uses])).toEqual([['SS-1', 2]]);
    expect(result.freeImages).toEqual([{ provider: 'pixabay', label: 'pixabay', count: 1 }]);
  });
});
