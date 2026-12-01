/**
 * The contract every stock-photo source implements, and the master list of
 * what each source's terms require of us.
 *
 * Adding a source = one adapter file here + one line in images.module.ts. The
 * rest of the app (fill, the editor's search, licensing, export) reads
 * `terms` and never names a provider.
 *
 * Terms live in code, next to the adapter, on purpose: they are legal
 * requirements tied to behaviour, so they change with a release and a review,
 * not with a database edit. Server config only holds keys and which sources
 * are switched on (IMAGE_PROVIDERS).
 */

export type ProviderId = 'pixabay' | 'shutterstock';

/** What is saved next to an image's URL so it can be traced to its source. */
export interface ImageSource {
  provider: ProviderId;
  /** The provider's own id for the photo. */
  id: string;
  /** Photographer, when the provider names one. */
  author?: string;
  /** The photo's page on the provider's site. */
  link?: string;
}

/** One search result, in the shape every consumer works with. */
export interface StockImage {
  provider: ProviderId;
  id: string;
  description: string;
  /** Shown in search grids; also what is saved for a `hotlink` provider. */
  previewUrl: string;
  width: number;
  height: number;
  /** width / height. */
  aspect: number;
  author?: string;
  link?: string;
  /**
   * Server-side only: the file a `copy` provider's image is copied from when
   * placed. Never sent to the browser and never saved on a page.
   */
  fullUrl?: string;
}

export interface ProviderTerms {
  /** Name shown to users. */
  label: string;
  homepage: string;
  /**
   * `free`: nothing to buy before publishing.
   * `paid`: pages carry previews; the photo is listed in the licensing hand-off.
   */
  license: 'free' | 'paid';
  /**
   * What happens when a photo is put on a page.
   * `copy`: the file is copied to our bucket and our URL is saved (the
   *   provider forbids linking to its URLs, or they expire).
   * `hotlink`: the provider's URL is saved as-is.
   */
  delivery: 'copy' | 'hotlink';
  /** Credit shown wherever this provider's search results are displayed. */
  creditInApp: string | null;
  /** How long a search result may be (or must be) reused. */
  cacheSeconds: number;
  minPerPage: number;
  maxPerPage: number;
}

export interface SearchOptions {
  perPage?: number;
  /** 1-based. */
  page?: number;
  orientation?: 'horizontal' | 'vertical';
}

export interface SearchResult {
  images: StockImage[];
  totalCount: number;
}

export interface ImageProvider {
  readonly id: ProviderId;
  readonly terms: ProviderTerms;
  /** False when its key is missing; an unconfigured provider is never offered. */
  readonly isConfigured: boolean;
  search(query: string, options?: SearchOptions): Promise<SearchResult>;
  /** Look one photo up again, e.g. when its cached URL has expired. */
  getById?(id: string): Promise<StockImage | null>;
  /**
   * Called once each time a photo is put on a page. For providers that require
   * a usage report (Unsplash's download ping); must not throw.
   */
  onPlaced?(image: StockImage): Promise<void>;
}

export const IMAGE_PROVIDERS = 'IMAGE_PROVIDERS';
