import { Module } from '@nestjs/common';
import { AiClient, OpenAiClient } from './ai-client.js';

/** The AI model (OpenAI). Usage limits and credits are in the plans module (`AiCredits`). */
@Module({
  providers: [{ provide: AiClient, useClass: OpenAiClient }],
  exports: [AiClient],
})
export class AiModule {}
