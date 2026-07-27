import { describe, it, expect } from "vitest";
import {
  needsChatColdStartCreate,
  pickChatOpenConversationId,
} from "@/lib/chat-open-bind";

describe("pickChatOpenConversationId", () => {
  const older = { id: "old", updated_at: "2026-07-01T00:00:00Z" };
  const newer = { id: "new", updated_at: "2026-07-20T00:00:00Z" };

  it("prefers meta conversationId over store and list", () => {
    expect(
      pickChatOpenConversationId({
        metaConversationId: "meta-1",
        activeConversationId: "active-1",
        conversations: [newer, older],
      })
    ).toBe("meta-1");
  });

  it("trims meta and ignores blank meta", () => {
    expect(
      pickChatOpenConversationId({
        metaConversationId: "  meta-2  ",
        activeConversationId: null,
        conversations: [],
      })
    ).toBe("meta-2");
    expect(
      pickChatOpenConversationId({
        metaConversationId: "   ",
        activeConversationId: "active-1",
        conversations: [newer],
      })
    ).toBe("active-1");
  });

  it("falls back to activeConversationId when meta missing", () => {
    expect(
      pickChatOpenConversationId({
        metaConversationId: null,
        activeConversationId: "active-1",
        conversations: [newer, older],
      })
    ).toBe("active-1");
  });

  it("picks most-recent by updated_at when neither meta nor active", () => {
    expect(
      pickChatOpenConversationId({
        metaConversationId: undefined,
        activeConversationId: null,
        conversations: [older, newer],
      })
    ).toBe("new");
  });

  it("uses first list entry when updated_at missing", () => {
    expect(
      pickChatOpenConversationId({
        metaConversationId: null,
        activeConversationId: null,
        conversations: [{ id: "a" }, { id: "b" }],
      })
    ).toBe("a");
  });

  it("returns null for empty cold start (create is caller's job)", () => {
    expect(
      pickChatOpenConversationId({
        metaConversationId: null,
        activeConversationId: null,
        conversations: [],
      })
    ).toBeNull();
  });
});

describe("needsChatColdStartCreate", () => {
  it("is true only when picker would return null", () => {
    expect(
      needsChatColdStartCreate({
        metaConversationId: null,
        activeConversationId: null,
        conversations: [],
      })
    ).toBe(true);
    expect(
      needsChatColdStartCreate({
        metaConversationId: "m",
        activeConversationId: null,
        conversations: [],
      })
    ).toBe(false);
    expect(
      needsChatColdStartCreate({
        metaConversationId: null,
        activeConversationId: "a",
        conversations: [],
      })
    ).toBe(false);
    expect(
      needsChatColdStartCreate({
        metaConversationId: null,
        activeConversationId: null,
        conversations: [{ id: "c" }],
      })
    ).toBe(false);
  });
});
