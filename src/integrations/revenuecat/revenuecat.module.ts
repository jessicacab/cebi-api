import { Module } from '@nestjs/common';
import { RevenueCatSubscriptions, StoreSubscriptions } from './store-subscriptions.js';

/** RevenueCat: in-app subscriptions bought through Apple and Google. */
@Module({
  providers: [{ provide: StoreSubscriptions, useClass: RevenueCatSubscriptions }],
  exports: [StoreSubscriptions],
})
export class RevenueCatModule {}
