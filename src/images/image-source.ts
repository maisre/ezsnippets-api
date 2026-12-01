import type { ImageSource, ProviderId } from './providers/image-provider';

/** A page-scoped image override as stored on a snippet abstract. */
export interface StoredImageOverride {
  token: string;
  replacement: string;
  source?: ImageSource;
  /** Legacy: written before sources existed. Read via sourceOf(), never written. */
  shutterstockId?: string;
}

const PROVIDER_IDS: ProviderId[] = ['pixabay', 'shutterstock'];

/**
 * Where a saved image came from, or null for an upload or a library image.
 * Overrides saved before `source` existed carry only `shutterstockId`; they
 * read as a Shutterstock source, so no data migration is needed.
 */
export function sourceOf(override: any): ImageSource | null {
  const source = override?.source;
  if (
    source &&
    PROVIDER_IDS.includes(source.provider) &&
    typeof source.id === 'string' &&
    source.id
  ) {
    return source as ImageSource;
  }
  if (typeof override?.shutterstockId === 'string' && override.shutterstockId) {
    return { provider: 'shutterstock', id: override.shutterstockId };
  }
  return null;
}
