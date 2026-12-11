import { Controller, Get } from '@nestjs/common';

@Controller('isAlive')
export class HealthController {
  @Get()
  isAlive() {
    return { isAlive: true };
  }
}
