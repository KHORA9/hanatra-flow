/** Minimal shape needed to pick a conversation on chat panel open. */
export type BindableConversation = {
  id: string;
  updated_at?: string;
};

/**
 * Resolve which conversation a newly opened chat panel should bind to.
 * Prefer meta → store active → most-recent in list; never invent ids / create.
 * `null` means empty cold-start — caller should `ensureActiveConversation`.
 */
export function pickChatOpenConversationId(input: {
  metaConversationId?: string | null;
  activeConversationId: string | null;
  conversations: BindableConversation[];
}): string | null {
  const meta = input.metaConversationId?.trim();
  if (meta) return meta;
  if (input.activeConversationId) return input.activeConversationId;
  if (input.conversations.length === 0) return null;

  let best = input.conversations[0];
  for (const c of input.conversations.slice(1)) {
    if ((c.updated_at ?? "") > (best.updated_at ?? "")) best = c;
  }
  return best.id;
}

/** True when open/send must create-then-bind (empty list, no meta/active). */
export function needsChatColdStartCreate(input: {
  metaConversationId?: string | null;
  activeConversationId: string | null;
  conversations: BindableConversation[];
}): boolean {
  return pickChatOpenConversationId(input) === null;
}
