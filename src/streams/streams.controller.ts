import { Controller, Get, Headers, Param, Query, Req, Res } from '@nestjs/common';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { FreeTvService } from './freetv.service';
import { StreamsService } from './streams.service';

@Controller('streams')
export class StreamsController {
  constructor(
    private readonly streamsService: StreamsService,
    private readonly freeTvService: FreeTvService,
  ) {}

  @Get('categories')
  findCategories() {
    return this.streamsService.findCategories();
  }

  @Get()
  findAll(@Query('category') category?: string, @Query('q') query?: string) {
    return this.streamsService.findAll(category, query);
  }

  @Get(':id/media/:assetKey')
  async proxyMedia(
    @Param('id') id: string,
    @Param('assetKey') assetKey: string,
    @Headers('range') range: string | undefined,
    @Req() request: any,
    @Res() response: any,
  ) {
    const clientAbort = new AbortController();
    const abortForDisconnect = () => {
      if (!response.writableEnded) clientAbort.abort();
    };
    request.once('aborted', abortForDisconnect);
    response.once('close', abortForDisconnect);

    let media: Awaited<ReturnType<FreeTvService['proxyMedia']>> | undefined;
    try {
      media = await this.freeTvService.proxyMedia(id, assetKey, range, clientAbort.signal);
      response.status(media.status);
      for (const [name, value] of Object.entries(media.headers)) response.setHeader(name, value);
      response.setHeader('x-content-type-options', 'nosniff');

      if (media.body) {
        response.send(media.body);
        return;
      }
      if (!media.stream || request.method === 'HEAD') {
        response.end();
        return;
      }
      const upstreamStream = Readable.fromWeb(media.stream as any);
      // Prevent late abort errors from becoming unhandled after a client disconnects.
      upstreamStream.on('error', () => {});
      await pipeline(upstreamStream, response);
    } catch (error) {
      if (response.headersSent) {
        response.destroy();
        return;
      }
      throw error;
    } finally {
      media?.cleanup?.();
      request.off('aborted', abortForDisconnect);
      response.off('close', abortForDisconnect);
    }
  }

  @Get(':id')
  findOne(@Param('id') id: string) {
    return this.streamsService.findOne(id);
  }
}
