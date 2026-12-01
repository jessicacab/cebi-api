import { Logger } from '@nestjs/common';
import { type OnGatewayConnection, WebSocketGateway, WebSocketServer } from '@nestjs/websockets';
import type { Server, Socket } from 'socket.io';
import { TokenVerifier } from '../../auth/token-verifier.service.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import type { MessageView } from './message-views.js';

/** Events the apps listen to on the /chat connection. */
export interface ChatEvents {
  /** A new message in one of my chats (mine too, so my other phones update). */
  message: (payload: { conversationId: string; message: MessageView }) => void;
  /** The other person read the chat up to readAt ("Seen"). */
  read: (payload: { conversationId: string; readerId: string; readAt: Date }) => void;
}

const roomOf = (userId: string) => `user:${userId}`;

/**
 * Live delivery for chat (Socket.IO, namespace /chat). The apps connect with
 * `auth: { token }` (the same sign-in token as the API) and only listen:
 * sending goes through the REST routes, so every rule and check stays there.
 * Each user joins their own room, so one emit reaches all their phones.
 *
 * One API instance for now. With several, add the Socket.IO Redis adapter so
 * an emit on one instance reaches phones connected to another.
 */
@WebSocketGateway({ namespace: '/chat' })
export class ChatGateway implements OnGatewayConnection {
  private readonly logger = new Logger('ChatGateway');

  @WebSocketServer() private readonly server?: Server;

  constructor(
    private readonly verifier: TokenVerifier,
    private readonly prisma: PrismaService,
  ) {}

  async handleConnection(socket: Socket) {
    try {
      const token = socket.handshake.auth?.token;
      if (typeof token !== 'string' || !token) throw new Error('no token');
      const claims = await this.verifier.verify(token);
      const user = await this.prisma.user.findUnique({ where: { authId: claims.sub }, select: { id: true, status: true } });
      if (!user || user.status !== 'ACTIVE') throw new Error('no active user');
      await socket.join(roomOf(user.id));
    } catch (e) {
      this.logger.debug(`Refused a chat connection: ${(e as Error).message}`);
      socket.emit('unauthorized', { code: 'UNAUTHORIZED', message: 'Sign in again to get messages.' });
      socket.disconnect(true);
    }
  }

  /** Never throws: a phone that misses a live update still gets it from the REST routes. */
  emit<E extends keyof ChatEvents>(userIds: string[], event: E, payload: Parameters<ChatEvents[E]>[0]) {
    try {
      // Missing only when the app runs without a listener (some test setups).
      this.server?.to(userIds.map(roomOf)).emit(event, payload);
    } catch (e) {
      this.logger.warn(`Couldn't emit ${event}: ${(e as Error).message}`);
    }
  }
}
