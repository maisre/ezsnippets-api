import { Injectable } from '@nestjs/common';
import { ShutterstockService } from '../../shutterstock/shutterstock.service';
import type {
  ImageProvider,
  ProviderTerms,
  SearchOptions,
  SearchResult,
} from './image-provider';

/**
 * Shutterstock: paid photos. Search returns watermarked preview comps, which
 * are what a page carries until the customer licenses the real files — so a
 * placed photo keeps Shutterstock's own preview URL and is listed in the
 * licensing hand-off (see ImagesService.licensing).
 *
 * The API client itself (search, collections) stays in ShutterstockService.
 */
@Injectable()
export class ShutterstockProvider implements ImageProvider {
  readonly id = 'shutterstock' as const;
  readonly terms: ProviderTerms = {
    label: 'Shutterstock',
    homepage: 'https://www.shutterstock.com/',
    license: 'paid',
    delivery: 'hotlink',
    creditInApp: null,
    // Not required by their terms; our choice, to stay under the hourly limit.
    cacheSeconds: 24 * 60 * 60,
    minPerPage: 1,
    maxPerPage: 100,
  };

  constructor(private readonly client: ShutterstockService) {}

  get isConfigured(): boolean {
    return this.client.isConfigured;
  }

  async search(query: string, options: SearchOptions = {}): Promise<SearchResult> {
    const perPage = Math.min(
      this.terms.maxPerPage,
      Math.max(this.terms.minPerPage, options.perPage ?? 9),
    );
    const result = await this.client.searchImages(query, perPage, {
      page: options.page,
      orientation: options.orientation,
    });
    return {
      totalCount: result.totalCount,
      images: result.images.map((image) => ({
        provider: this.id,
        id: image.id,
        description: image.description,
        previewUrl: image.previewUrl,
        width: image.width,
        height: image.height,
        aspect: image.aspect,
      })),
    };
  }
}
