import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { createHash } from 'crypto';
import { ShutterstockService } from '../shutterstock/shutterstock.service';
import { wrapAffiliate, imagePageUrl } from '../shutterstock/affiliate';
import { ImageCache } from './image-cache';
import { sourceOf } from './image-source';
import { StockCopyService } from './stock-copy.service';
import {
  IMAGE_PROVIDERS,
  ImageProvider,
  ImageSource,
  ProviderId,
  SearchOptions,
  SearchResult,
  StockImage,
} from './providers/image-provider';

/** What a provider looks like to the browser. */
export interface ProviderInfo {
  id: ProviderId;
  label: string;
  homepage: string;
  license: 'free' | 'paid';
  credit: string | null;
}

/** A placed photo: the URL to save on the page, and where it came from. */
export interface PlacedImage {
  url: string;
  source: ImageSource;
  /** Bucket key when the photo was copied; the editor commits it on save. */
  key?: string;
}

export interface LicensingImage {
  shutterstockId: string;
  previewUrl: string;
  token: string;
  uses: number;
  licenseUrl: string;
}

export interface Licensing {
  /** Paid photos that must be licensed before the site is published. */
  images: LicensingImage[];
  collectionsEnabled: boolean;
  /** Free stock photos on the site, per source. Nothing to buy for these. */
  freeImages: Array<{ provider: ProviderId; label: string; count: number }>;
}

const PLACE_CONCURRENCY = 5;

/**
 * The one place stock photos are searched for and put on pages.
 *
 * Every caller — auto fill, the editor's search, keyword suggestions, the
 * licensing hand-off — goes through here, so caching, each provider's terms
 * and the choice of provider are handled once.
 *
 * Which providers are offered: IMAGE_PROVIDERS, a comma-separated list in
 * order of preference (the first is the default), e.g. `pixabay` or
 * `pixabay,shutterstock`. Unset means every provider that has a key, in the
 * order they are registered. A provider that is switched off still resolves
 * for photos already on pages (licensing, re-placing).
 */
@Injectable()
export class ImagesService {
  private readonly logger = new Logger(ImagesService.name);

  constructor(
    @Inject(IMAGE_PROVIDERS) private readonly providers: ImageProvider[],
    private readonly cache: ImageCache,
    private readonly copies: StockCopyService,
    private readonly shutterstock: ShutterstockService,
  ) {}

  /** Providers offered to users, default first. */
  enabled(): ImageProvider[] {
    const configured = this.providers.filter((p) => p.isConfigured);
    const wanted = (process.env.IMAGE_PROVIDERS || '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    if (!wanted.length) return configured;
    return wanted
      .map((id) => configured.find((p) => p.id === id))
      .filter((p): p is ImageProvider => !!p);
  }

  providerInfo(): ProviderInfo[] {
    return this.enabled().map((p) => ({
      id: p.id,
      label: p.terms.label,
      homepage: p.terms.homepage,
      license: p.terms.license,
      credit: p.terms.creditInApp,
    }));
  }

  /** The named provider if it is offered, else the default. */
  private resolve(providerId?: string): ImageProvider {
    const enabled = this.enabled();
    if (!enabled.length) {
      throw new ServiceUnavailableException('Stock photo search is not configured.');
    }
    if (!providerId) return enabled[0];
    const match = enabled.find((p) => p.id === providerId);
    if (!match) {
      throw new BadRequestException(`Unknown photo source "${providerId}".`);
    }
    return match;
  }

  async search(
    query: string,
    options: SearchOptions & { provider?: string } = {},
  ): Promise<SearchResult & { provider: ProviderId }> {
    const provider = this.resolve(options.provider);
    const params = {
      q: query.trim().toLowerCase().replace(/\s+/g, ' '),
      perPage: options.perPage ?? null,
      page: options.page ?? 1,
      orientation: options.orientation ?? null,
    };
    const key = `imgsearch:v1:${provider.id}:${createHash('sha1')
      .update(JSON.stringify(params))
      .digest('hex')}`;

    const cached = await this.cache.get<SearchResult>(key);
    if (cached) return { ...cached, provider: provider.id };

    const result = await provider.search(query, options);
    const ttl = provider.terms.cacheSeconds;
    await this.cache.set(key, result, ttl);
    // Each photo is also kept by id, so placing one from the editor needs no
    // second request to the provider (and no URL from the browser).
    await this.cache.setMany(
      result.images.map((image) => [this.imageKey(provider.id, image.id), image]),
      ttl,
    );
    return { ...result, provider: provider.id };
  }

  /** Put one search result on a page. */
  async place(orgId: string, image: StockImage, saved: boolean): Promise<PlacedImage> {
    const provider = this.providers.find((p) => p.id === image.provider);
    if (!provider) {
      throw new BadRequestException(`Unknown photo source "${image.provider}".`);
    }

    let url = image.previewUrl;
    let key: string | undefined;
    if (provider.terms.delivery === 'copy') {
      let copy;
      try {
        copy = await this.copies.copy(
          orgId,
          provider.id,
          image.id,
          image.fullUrl || image.previewUrl,
          saved,
        );
      } catch (error) {
        // The provider's download URL may have expired; ask for a fresh one once.
        const fresh = await provider.getById?.(image.id).catch(() => null);
        if (!fresh) throw error;
        copy = await this.copies.copy(
          orgId,
          provider.id,
          image.id,
          fresh.fullUrl || fresh.previewUrl,
          saved,
        );
      }
      url = copy.url;
      key = copy.key;
    }

    if (provider.onPlaced) {
      await provider.onPlaced(image).catch((error) =>
        this.logger.warn(`onPlaced failed for ${provider.id}:${image.id}: ${String(error)}`),
      );
    }

    return {
      url,
      key,
      source: {
        provider: provider.id,
        id: image.id,
        ...(image.author ? { author: image.author } : {}),
        ...(image.link ? { link: image.link } : {}),
      },
    };
  }

  /**
   * Place a photo the editor picked from search results. Only the provider and
   * id come from the browser; the URL is looked up here, so this can never be
   * pointed at an arbitrary address.
   */
  async placeById(orgId: string, providerId: string, id: string): Promise<PlacedImage> {
    const provider = this.providers.find((p) => p.id === providerId && p.isConfigured);
    if (!provider || !id) {
      throw new BadRequestException('Unknown photo.');
    }
    const image =
      (await this.cache.get<StockImage>(this.imageKey(provider.id, id))) ??
      (await provider.getById?.(id)) ??
      null;
    if (!image) {
      throw new NotFoundException('That photo is no longer available. Search again.');
    }
    return this.place(orgId, image, false);
  }

  /**
   * Place every pick of an auto fill. A photo that fails to place is dropped,
   * so its slot stays empty rather than failing the whole fill.
   */
  async placeAll<T extends { image: StockImage }>(
    orgId: string,
    picks: T[],
  ): Promise<Array<T & { placed: PlacedImage }>> {
    const out: Array<(T & { placed: PlacedImage }) | null> = new Array(picks.length).fill(null);
    let next = 0;
    const worker = async () => {
      while (next < picks.length) {
        const i = next++;
        try {
          // Fill writes the page itself, so the copy is kept straight away.
          out[i] = { ...picks[i], placed: await this.place(orgId, picks[i].image, true) };
        } catch (error) {
          this.logger.warn(
            `Could not place ${picks[i].image.provider}:${picks[i].image.id}: ${String(error)}`,
          );
        }
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(PLACE_CONCURRENCY, picks.length) }, worker),
    );
    return out.filter((p): p is T & { placed: PlacedImage } => !!p);
  }

  /**
   * The licensing hand-off for a set of saved image overrides: paid photos to
   * license (deduped, with a use count) and a count of free ones per source.
   */
  licensing(overrides: any[]): Licensing {
    const paid = new Map<string, Omit<LicensingImage, 'licenseUrl'>>();
    const free = new Map<ProviderId, Set<string>>();
    for (const o of overrides) {
      const source = sourceOf(o);
      if (!source) continue;
      const provider = this.providers.find((p) => p.id === source.provider);
      if (!provider) continue;
      if (provider.terms.license === 'free') {
        if (!free.has(provider.id)) free.set(provider.id, new Set());
        free.get(provider.id)!.add(source.id);
        continue;
      }
      // Shutterstock is the only paid source today; the hand-off (ids, links,
      // collection) is theirs. A second paid source needs its own section.
      if (provider.id !== 'shutterstock') continue;
      const existing = paid.get(source.id);
      if (existing) {
        existing.uses += 1;
      } else {
        paid.set(source.id, {
          shutterstockId: source.id,
          previewUrl: o.replacement,
          token: o.token,
          uses: 1,
        });
      }
    }
    return {
      images: [...paid.values()].map((i) => ({
        ...i,
        licenseUrl: wrapAffiliate(imagePageUrl(i.shutterstockId)),
      })),
      collectionsEnabled: this.shutterstock.isCollectionsConfigured,
      freeImages: [...free.entries()].map(([id, ids]) => ({
        provider: id,
        label: this.providers.find((p) => p.id === id)!.terms.label,
        count: ids.size,
      })),
    };
  }

  /** One link that bundles every paid photo for a single checkout. */
  async createLicenseAllUrl(subject: string, images: LicensingImage[]): Promise<string> {
    const shareUrl = await this.shutterstock.createShareableCollection(
      subject,
      images.map((i) => i.shutterstockId),
    );
    return wrapAffiliate(shareUrl);
  }

  /** A search result without the server-only fields. */
  static forClient(image: StockImage): Omit<StockImage, 'fullUrl'> {
    const { fullUrl: _fullUrl, ...rest } = image;
    return rest;
  }

  private imageKey(provider: string, id: string): string {
    return `stockimg:v1:${provider}:${id}`;
  }
}
