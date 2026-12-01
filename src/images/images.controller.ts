import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  Post,
  Request,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt.strategy';
import { AiUsageService } from '../ai-usage/ai-usage.service';
import { OrgsService } from '../orgs/orgs.service';
import { PlansService } from '../plans/plans.service';
import { ImagesService } from './images.service';

const MAX_QUERY_LENGTH = 100;
const MAX_PER_PAGE = 50;
const MAX_PAGE = 20;

/**
 * Stock photo search for the editor. The editor (served by ez-view) calls this
 * directly with the session cookie, the same way it calls /uploads.
 */
@UseGuards(JwtAuthGuard)
@Controller('images')
export class ImagesController {
  constructor(
    private readonly images: ImagesService,
    private readonly aiUsage: AiUsageService,
    private readonly orgsService: OrgsService,
    private readonly plansService: PlansService,
  ) {}

  /** The photo sources on offer, default first. */
  @Get('providers')
  providers() {
    return { providers: this.images.providerInfo() };
  }

  @Post('search')
  @HttpCode(200)
  async search(
    @Request() req,
    @Body()
    body: {
      query?: unknown;
      perPage?: unknown;
      page?: unknown;
      orientation?: unknown;
      provider?: unknown;
    },
  ) {
    const query = typeof body?.query === 'string' ? body.query.trim() : '';
    if (!query) throw new BadRequestException('query is required');
    if (query.length > MAX_QUERY_LENGTH) {
      throw new BadRequestException(`query must be at most ${MAX_QUERY_LENGTH} characters`);
    }
    const perPage = intIn(body.perPage, 1, MAX_PER_PAGE, 'perPage');
    const page = intIn(body.page, 1, MAX_PAGE, 'page');
    if (
      body.orientation !== undefined &&
      body.orientation !== 'horizontal' &&
      body.orientation !== 'vertical'
    ) {
      throw new BadRequestException('orientation must be horizontal or vertical');
    }
    if (body.provider !== undefined && typeof body.provider !== 'string') {
      throw new BadRequestException('provider must be a string');
    }

    // Not an AI call, but it is a third-party call that can be made in a loop,
    // so it draws on the same daily budget it always has.
    const orgId = String(req.user.activeOrg);
    await this.aiUsage.consume(orgId, 'chat.image-search', await this.aiLimitFor(orgId));

    const result = await this.images.search(query, {
      perPage,
      page,
      orientation: body.orientation as 'horizontal' | 'vertical' | undefined,
      provider: body.provider as string | undefined,
    });
    const providers = this.images.providerInfo();
    return {
      success: true,
      query,
      totalCount: result.totalCount,
      images: result.images.map(ImagesService.forClient),
      provider: providers.find((p) => p.id === result.provider),
      providers,
    };
  }

  /**
   * Put a searched photo on a page. Returns the URL to save and its source.
   * For a provider whose photos are copied, `key` must be sent to
   * /uploads/commit when the page is saved, or the copy expires.
   */
  @Post('place')
  @HttpCode(200)
  async place(@Request() req, @Body() body: { provider?: unknown; id?: unknown }) {
    if (typeof body?.provider !== 'string' || typeof body?.id !== 'string') {
      throw new BadRequestException('provider and id are required');
    }
    return this.images.placeById(String(req.user.activeOrg), body.provider, body.id);
  }

  private async aiLimitFor(orgId: string): Promise<number | undefined> {
    const org = await this.orgsService.findOne(orgId);
    if (!org) return undefined;
    const entitlement = await this.plansService.entitlementFor(org);
    return (entitlement?.limits ?? this.plansService.getLimits(org.productId))
      .aiDailyLimit;
  }
}

function intIn(value: unknown, min: number, max: number, name: string): number | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new BadRequestException(`${name} must be a whole number from ${min} to ${max}`);
  }
  return value;
}
