/**
 * Conversation-list paging.
 *
 * The sidebar fetches a large first page so the rail is populated on open —
 * scrolling for the second screenful immediately is the common case, and one
 * request is cheaper than four. After that it pages in small increments, which
 * keeps the infinite-scroll appends light. The next page is worked out from the
 * rows already held (`features/chat/lib/recentRows.ts`).
 */
export const CONV_INITIAL_PAGE_SIZE = 40;
export const CONV_PAGE_SIZE = 10;
