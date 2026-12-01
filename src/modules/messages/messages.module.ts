import { Module } from '@nestjs/common';
import { AuthModule } from '../../auth/auth.module.js';
import { SupabaseModule } from '../../integrations/supabase/supabase.module.js';
import { ChatGateway } from './chat.gateway.js';
import { ConversationsService } from './conversations.service.js';
import { MessagesController } from './messages.controller.js';
import { MessagesService } from './messages.service.js';

/**
 * Chat between businesses and creators: REST routes plus live delivery on
 * Socket.IO (/chat). Depends on nothing campaign related, so CampaignsModule
 * can import it to write "asked to join" and "approved" lines.
 */
@Module({
  imports: [AuthModule, SupabaseModule],
  controllers: [MessagesController],
  providers: [ConversationsService, MessagesService, ChatGateway],
  exports: [MessagesService],
})
export class MessagesModule {}
