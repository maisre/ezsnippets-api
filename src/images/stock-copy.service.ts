import { Injectable, Logger } from '@nestjs/common';
import {
  HeadObjectCommand,
  PutObjectCommand,
  PutObjectTaggingCommand,
  S3Client,
} from '@aws-sdk/client-s3';

const TYPES: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};
const MAX_BYTES = 8 * 1024 * 1024;
const TIMEOUT_MS = 15_000;

export interface StockCopy {
  key: string;
  url: string;
}

/**
 * Copies a stock photo into our assets bucket, for providers whose terms
 * forbid linking to their URLs.
 *
 * Copies live beside user uploads, at `uploads/<orgId>/stock-<provider>-<id>`,
 * so they inherit everything uploads already have: the CDN, the export
 * bundling, and the cleanup rule (a file still tagged `lifecycle=temp` after 7
 * days is deleted; saving the page flips it to `saved` via /uploads/commit).
 * The name is derived from the photo, so placing the same photo twice in an
 * org stores it once.
 */
@Injectable()
export class StockCopyService {
  private readonly logger = new Logger(StockCopyService.name);
  private readonly bucket = process.env.ASSETS_BUCKET || 'ez-snippet-assets';
  private readonly cdnUrl = (process.env.ASSETS_CDN_URL || '').replace(/\/+$/, '');
  private readonly s3: S3Client;

  constructor() {
    // Same LocalStack branch as UploadsService.
    const endpoint = process.env.AWS_ENDPOINT_URL;
    this.s3 = new S3Client({
      region: process.env.AWS_REGION || 'us-east-1',
      ...(endpoint ? { endpoint, forcePathStyle: true } : {}),
    });
  }

  /**
   * Returns the existing copy if there is one, else downloads `sourceUrl` and
   * stores it. `saved` is for callers that write the page themselves (auto
   * fill); the editor leaves it false and commits on save.
   *
   * Throws when the download fails, so the caller can refresh an expired URL.
   */
  async copy(
    orgId: string,
    provider: string,
    id: string,
    sourceUrl: string,
    saved: boolean,
  ): Promise<StockCopy> {
    const base = `uploads/${orgId}/stock-${provider}-${id.replace(/[^A-Za-z0-9_-]/g, '')}`;

    for (const ext of new Set(Object.values(TYPES))) {
      const key = `${base}.${ext}`;
      if (await this.exists(key)) {
        // Never re-upload over an existing copy: that would reset a `saved`
        // tag to `temp` and let cleanup delete a photo a saved page uses.
        if (saved) await this.tag(key, 'saved');
        return { key, url: this.urlFor(key) };
      }
    }

    const response = await fetch(sourceUrl, {
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) {
      throw new Error(`Download failed with ${response.status}`);
    }
    const contentType = (response.headers.get('content-type') || '')
      .split(';')[0]
      .trim();
    const ext = TYPES[contentType];
    if (!ext) throw new Error(`Unexpected content type "${contentType}"`);
    if (Number(response.headers.get('content-length')) > MAX_BYTES) {
      throw new Error('Image is too large');
    }
    const body = Buffer.from(await response.arrayBuffer());
    if (body.length > MAX_BYTES) throw new Error('Image is too large');

    const key = `${base}.${ext}`;
    await this.s3.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: body,
        ContentType: contentType,
        Tagging: `lifecycle=${saved ? 'saved' : 'temp'}`,
      }),
    );
    return { key, url: this.urlFor(key) };
  }

  private async exists(key: string): Promise<boolean> {
    try {
      await this.s3.send(new HeadObjectCommand({ Bucket: this.bucket, Key: key }));
      return true;
    } catch {
      return false;
    }
  }

  private async tag(key: string, value: string): Promise<void> {
    try {
      await this.s3.send(
        new PutObjectTaggingCommand({
          Bucket: this.bucket,
          Key: key,
          Tagging: { TagSet: [{ Key: 'lifecycle', Value: value }] },
        }),
      );
    } catch (error) {
      this.logger.warn(`Failed to tag ${key}: ${String(error)}`);
    }
  }

  private urlFor(key: string): string {
    return this.cdnUrl ? `${this.cdnUrl}/${key}` : `s3://${this.bucket}/${key}`;
  }
}
