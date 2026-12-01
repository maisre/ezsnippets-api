import { forwardRef, Module } from '@nestjs/common';
import { AiUsageModule } from '../ai-usage/ai-usage.module';
import { OrgsModule } from '../orgs/orgs.module';
import { PlansModule } from '../plans/plans.module';
import { ShutterstockModule } from '../shutterstock';
import { ImageCache } from './image-cache';
import { ImagesController } from './images.controller';
import { ImagesService } from './images.service';
import { StockCopyService } from './stock-copy.service';
import { IMAGE_PROVIDERS } from './providers/image-provider';
import { PixabayProvider } from './providers/pixabay.provider';
import { ShutterstockProvider } from './providers/shutterstock.provider';

@Module({
  imports: [
    ShutterstockModule,
    AiUsageModule,
    OrgsModule,
    forwardRef(() => PlansModule),
  ],
  controllers: [ImagesController],
  providers: [
    ImageCache,
    StockCopyService,
    PixabayProvider,
    ShutterstockProvider,
    {
      // The master list. Order is the default order of preference when
      // IMAGE_PROVIDERS is not set. A new source is added here.
      provide: IMAGE_PROVIDERS,
      useFactory: (pixabay: PixabayProvider, shutterstock: ShutterstockProvider) => [
        pixabay,
        shutterstock,
      ],
      inject: [PixabayProvider, ShutterstockProvider],
    },
    ImagesService,
  ],
  exports: [ImagesService],
})
export class ImagesModule {}
