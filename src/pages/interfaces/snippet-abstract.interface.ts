import { Document } from 'mongoose';
import type { ImageSource } from '../../images/providers/image-provider';

export interface SnippetAbstract extends Document {
  readonly id: String;
  readonly cssOverride: String;
  readonly jsOverride: String;
  readonly htmlOverride: {};
  readonly textReplacementOverride?: Array<{
    token: string;
    replacement: string;
  }>;
  // Page-scoped image overrides (uploaded/stock image URLs chosen in the
  // editor). Stored on the page, never on the shared snippet.
  readonly imageReplacementOverride?: Array<{
    token: string;
    replacement: string;
    // Set only when `replacement` is a stock photo: which provider it came
    // from and its id there. Drives the licensing hand-off for paid sources.
    //
    // MUST be written atomically with `replacement` — an override replaced by
    // an upload or a different photo has to clear/overwrite this, or the user
    // would later be told to license an image no longer on their page.
    source?: ImageSource;
    // Legacy form of `source` for Shutterstock, on overrides saved before
    // sources existed. Read through sourceOf(); never written any more.
    shutterstockId?: string;
  }>;
  readonly aiCustomized?: boolean;
  // True once image slots have been auto-populated from stock. Tracked
  // separately from aiCustomized so the text and image buttons stay independent.
  readonly aiImagesPopulated?: boolean;
}
