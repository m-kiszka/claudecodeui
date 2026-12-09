import { useTranslation } from 'react-i18next';
import { Pin } from 'lucide-react';

import type { ChatMessage } from '@/shared/types';
import { useMessageBookmarksContext } from '@/modules/chat/context/MessageBookmarksContext';
import { cn } from '@/shared/utils';

type MessageBookmarkButtonProps = {
  message: ChatMessage;
  /**
   * The hover reveal of the row it sits in. A bookmarked message keeps its pin
   * in view, so the user can tell it apart while scrolling.
   */
  revealClassName: string;
};

/**
 * Rendered by chat's MessageComponent in a message's footer: pins the message
 * to the conversation's bookmark list, or takes it off. Draws nothing outside
 * a live session or for a row that cannot be bookmarked.
 */
export default function MessageBookmarkButton({ message, revealClassName }: MessageBookmarkButtonProps) {
  const { t } = useTranslation('chat');
  const bookmarks = useMessageBookmarksContext();
  if (!bookmarks || !bookmarks.canBookmark(message)) return null;

  const isBookmarked = bookmarks.findBookmark(message) !== null;
  const label = isBookmarked ? t('bookmarks.remove') : t('bookmarks.add');
  return (
    <button
      type="button"
      onClick={() => bookmarks.toggleBookmark(message)}
      title={label}
      aria-label={label}
      aria-pressed={isBookmarked}
      className={cn(
        'rounded p-1 transition-opacity hover:bg-muted focus-visible:opacity-100',
        isBookmarked ? 'text-primary opacity-100' : cn('opacity-0', revealClassName),
      )}
    >
      <Pin className={cn('h-3.5 w-3.5', isBookmarked && 'fill-current')} />
    </button>
  );
}
