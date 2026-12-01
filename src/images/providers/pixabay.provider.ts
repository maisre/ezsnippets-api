import {
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import type {
  ImageProvider,
  ProviderTerms,
  SearchOptions,
  SearchResult,
  StockImage,
} from './image-provider';

// https://pixabay.com/api/docs/
interface PixabayHit {
  id: number;
  pageURL: string;
  tags: string;
  webformatURL: string;
  webformatWidth: number;
  webformatHeight: number;
  largeImageURL: string;
  imageWidth: number;
  imageHeight: number;
  user: string;
}

interface PixabayResponse {
  total: number;
  /** How many results the API will actually page through (at most 500). */
  totalHits: number;
  hits: PixabayHit[];
}

const TIMEOUT_MS = 10_000;
const MAX_QUERY_LENGTH = 100;

/**
 * Pixabay: free photos, no license to buy.
 *
 * Their API terms shape `terms` below:
 * - search results must be cached for 24 hours;
 * - linking to their image URLs from a page is not allowed (and the URLs
 *   expire), so a placed photo is copied to our bucket;
 * - Pixabay must be credited wherever search results are shown.
 */
@Injectable()
export class PixabayProvider implements ImageProvider {
  readonly id = 'pixabay' as const;
  readonly terms: ProviderTerms = {
    label: 'Pixabay',
    homepage: 'https://pixabay.com/',
    license: 'free',
    delivery: 'copy',
    creditInApp: 'Photos from Pixabay',
    cacheSeconds: 24 * 60 * 60,
    minPerPage: 3,
    maxPerPage: 200,
  };

  private readonly logger = new Logger(PixabayProvider.name);
  private readonly apiKey = process.env.PIXABAY_API_KEY || '';
  private readonly baseUrl =
    process.env.PIXABAY_BASE_URL || 'https://pixabay.com/api/';

  get isConfigured(): boolean {
    return !!this.apiKey;
  }

  async search(query: string, options: SearchOptions = {}): Promise<SearchResult> {
    const params = new URLSearchParams({
      q: query.slice(0, MAX_QUERY_LENGTH),
      image_type: 'photo',
      safesearch: 'true',
      per_page: String(
        Math.min(
          this.terms.maxPerPage,
          Math.max(this.terms.minPerPage, options.perPage ?? 20),
        ),
      ),
    });
    if (options.page && options.page > 1) params.set('page', String(options.page));
    if (options.orientation) params.set('orientation', options.orientation);

    const data = await this.request(params);
    return {
      images: data.hits.map((hit) => this.toImage(hit)),
      totalCount: data.totalHits,
    };
  }

  async getById(id: string): Promise<StockImage | null> {
    if (!/^\d+$/.test(id)) return null;
    const data = await this.request(new URLSearchParams({ id }));
    return data.hits[0] ? this.toImage(data.hits[0]) : null;
  }

  private toImage(hit: PixabayHit): StockImage {
    const width = hit.webformatWidth || hit.imageWidth || 0;
    const height = hit.webformatHeight || hit.imageHeight || 0;
    return {
      provider: this.id,
      id: String(hit.id),
      description: hit.tags || '',
      previewUrl: hit.webformatURL,
      width,
      height,
      aspect: height ? width / height : 0,
      author: hit.user || undefined,
      link: hit.pageURL || undefined,
      // 1280px on the long side: enough for a full-width hero, and the largest
      // size the API gives without their separate "full access" approval.
      fullUrl: hit.largeImageURL || hit.webformatURL,
    };
  }

  private async request(params: URLSearchParams): Promise<PixabayResponse> {
    if (!this.apiKey) {
      throw new ServiceUnavailableException('Pixabay is not configured.');
    }
    params.set('key', this.apiKey);

    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}?${params.toString()}`, {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (error) {
      this.logger.error(`Pixabay request failed: ${String(error)}`);
      throw new ServiceUnavailableException(
        'Unable to reach the photo library. Please try again later.',
      );
    }

    if (response.status === 429) {
      throw new HttpException(
        'Photo search is busy right now. Please try again in a minute.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    if (!response.ok) {
      // Pixabay answers errors in plain text, e.g. "[ERROR 400] ...".
      const body = await response.text().catch(() => '');
      this.logger.error(`Pixabay API error ${response.status}: ${body.slice(0, 200)}`);
      // A page past the last one is a 400; that is "no more results", not a fault.
      if (response.status === 400 && /out of valid range/i.test(body)) {
        return { total: 0, totalHits: 0, hits: [] };
      }
      throw new ServiceUnavailableException(
        'The photo library is unavailable right now. Please try again later.',
      );
    }
    const data = (await response.json()) as PixabayResponse;
    return { total: data.total ?? 0, totalHits: data.totalHits ?? 0, hits: data.hits ?? [] };
  }
}
