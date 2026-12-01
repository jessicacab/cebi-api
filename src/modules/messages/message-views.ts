import type { Conversation, Message, Prisma } from '../../generated/prisma/client.js';

export const PERSON = {
  select: { id: true, name: true, avatarUrl: true, role: true, creatorProfile: { select: { handle: true } }, businessProfile: { select: { logoUrl: true } } },
} satisfies Prisma.UserDefaultArgs;
type Person = Prisma.UserGetPayload<typeof PERSON>;

export const WITH_PEOPLE = { business: PERSON, creator: PERSON } satisfies Prisma.ConversationInclude;
export type ConversationWithPeople = Prisma.ConversationGetPayload<{ include: typeof WITH_PEOPLE }>;

export const WITH_CAMPAIGN = { campaign: { select: { id: true, title: true } } } satisfies Prisma.MessageInclude;
type MessageWithCampaign = Prisma.MessageGetPayload<{ include: typeof WITH_CAMPAIGN }>;

/** Which side of the chat this user is on. */
export const sideOf = (c: Pick<Conversation, 'businessId'>, userId: string) => (c.businessId === userId ? 'business' : 'creator');

/** When this user last read the chat. */
export const myReadAt = (c: Conversation, userId: string) => (sideOf(c, userId) === 'business' ? c.businessReadAt : c.creatorReadAt);
/** When the other person last read it ("Seen"). */
export const theirReadAt = (c: Conversation, userId: string) => (sideOf(c, userId) === 'business' ? c.creatorReadAt : c.businessReadAt);

/** The person on the other side, as the Inbox shows them. */
export const personOf = (p: Person) => ({
  id: p.id,
  name: p.name,
  avatarUrl: p.avatarUrl ?? p.businessProfile?.logoUrl ?? null,
  /** Creators only, without the "@". */
  handle: p.creatorProfile?.handle ?? null,
  role: p.role,
});

export const toMessageView = (m: MessageWithCampaign) => ({
  id: m.id,
  conversationId: m.conversationId,
  kind: m.kind,
  senderId: m.senderId,
  body: m.body,
  imageUrl: m.imageUrl,
  campaign: m.campaign,
  createdAt: m.createdAt,
});
export type MessageView = ReturnType<typeof toMessageView>;

/** Short line for the Inbox list. */
export const previewOf = (m: Pick<Message, 'kind' | 'body'>) => (m.kind === 'PHOTO' ? (m.body ? `Photo: ${m.body}` : 'Photo') : (m.body ?? ''));

/** One chat in the Inbox, from this user's side. */
export const toConversationView = (
  c: ConversationWithPeople,
  userId: string,
  last: (MessageWithCampaign & { kind: Message['kind'] }) | null,
  unread: number,
) => ({
  id: c.id,
  other: personOf(sideOf(c, userId) === 'business' ? c.creator : c.business),
  lastMessage: last && { kind: last.kind, preview: previewOf(last), fromMe: last.senderId === userId, createdAt: last.createdAt },
  unread,
  /** Up to when the other person has read: "Seen" under my messages sent before this. */
  otherReadAt: theirReadAt(c, userId),
  lastMessageAt: c.lastMessageAt,
});
