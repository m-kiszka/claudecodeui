import { createContext, useContext } from 'react';

import type { MessageBookmarksContextValue } from '@/shared/types';

/**
 * The open session's message bookmarks, provided once by ChatInterface so a
 * message row deep inside a tool group can show its pin without the list
 * threading a prop through every level. Null outside a live session.
 */
export const MessageBookmarksContext = createContext<MessageBookmarksContextValue | null>(null);

/** The bookmarks of the conversation being shown, or null where none can be kept. */
export function useMessageBookmarksContext(): MessageBookmarksContextValue | null {
  return useContext(MessageBookmarksContext);
}
