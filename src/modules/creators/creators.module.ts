import { Module } from '@nestjs/common';
import { BusinessCreatorsController } from './business-creators.controller.js';
import { BusinessCreatorsService } from './business-creators.service.js';

/** Find creators for businesses: the directory, picks and shortlist. */
@Module({ controllers: [BusinessCreatorsController], providers: [BusinessCreatorsService] })
export class CreatorsModule {}
