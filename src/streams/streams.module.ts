import { Module } from '@nestjs/common';
import { StreamsController } from './streams.controller';
import { StreamsService } from './streams.service';
import { FreeTvService } from './freetv.service';

@Module({
  controllers: [StreamsController],
  providers: [StreamsService, FreeTvService],
})
export class StreamsModule {}
