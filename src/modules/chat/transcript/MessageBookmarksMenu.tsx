import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowRight, Bot, Maximize2, Pin, User, X } from 'lucide-react';

import type { MessageBookmark } from '@/shared/types';
import { useMessageBookmarksContext } from '@/modules/chat/context/MessageBookmarksContext';
import MessageBookmarkPreview from '@/modules/chat/transcript/MessageBookmarkPreview';

function formatBookmarkTime(timestamp: string): string {
  const date = new Date(timestamp);
  return Number.isFinite(date.getTime())
    ? date.toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' })
    : '';
}

/**
 * Rendered by chat's ChatMessagesPane header beside export: lists the
 * conversation's bookmarked messages and takes the user to the one picked,
 * loading older messages first when it is not on screen. Hidden until the
 * conversation has a bookmark.
 */
export default function MessageBookmarksMenu() {
  const { t } = useTranslation('chat');
  const bookmarks = useMessageBookmarksContext();
  // Whether the list is open; a click outside or Escape closes it.
  const [isOpen, setIsOpen] = useState(false);
  // The bookmark open in the preview window; the window outlives the closed list.
  const [previewed, setPreviewed] = useState<MessageBookmark | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const count = bookmarks?.bookmarks.length ?? 0;

  useEffect(() => {
    if (!isOpen) return undefined;
    const closeOnOutsidePointer = (event: Event) => {
      if (!rootRef.current?.contains(event.target as Node)) setIsOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setIsOpen(false);
    };
    document.addEventListener('mousedown', closeOnOutsidePointer);
    document.addEventListener('touchstart', closeOnOutsidePointer);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('mousedown', closeOnOutsidePointer);
      document.removeEventListener('touchstart', closeOnOutsidePointer);
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, [isOpen]);

  if (!bookmarks || count === 0) return null;

  const jumpTo = (bookmark: MessageBookmark) => {
    setIsOpen(false);
    setPreviewed(null);
    bookmarks.jumpToBookmark(bookmark);
  };

  const openPreview = (bookmark: MessageBookmark) => {
    setIsOpen(false);
    setPreviewed(bookmark);
  };

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        onClick={() => setIsOpen((open) => !open)}
        title={t('bookmarks.trigger')}
        aria-label={t('bookmarks.triggerWithCount', { count })}
        aria-haspopup="dialog"
        aria-expanded={isOpen}
        className="flex h-7 items-center gap-1 rounded-md border border-border/60 bg-background/95 px-1.5 text-muted-foreground shadow-sm backdrop-blur transition-colors hover:bg-muted hover:text-foreground"
      >
        <Pin className="h-3 w-3 fill-current" />
        <span className="text-xs tabular-nums">{count}</span>
      </button>

      {isOpen && (
        <div
          role="dialog"
          aria-label={t('bookmarks.heading')}
          data-escape-layer
          className="absolute right-0 top-full z-50 mt-2 flex max-h-[min(60vh,420px)] w-[300px] max-w-[calc(100vw-2rem)] flex-col rounded-xl border border-border bg-popover p-1.5 text-popover-foreground shadow-xl"
        >
          <p className="px-2 pb-1.5 pt-1 text-xs font-medium text-foreground">{t('bookmarks.heading')}</p>
          <ul className="min-h-0 overflow-y-auto">
            {bookmarks.bookmarks.map((bookmark) => {
              const RoleIcon = bookmark.messageType === 'user' ? User : Bot;
              return (
                <li key={bookmark.bookmarkId} className="group/bookmark flex items-start gap-1 rounded-md hover:bg-accent">
                  {/*
                    The text is not a button, so it can be selected and copied:
                    a click jumps only when it did not end a selection. The
                    arrow is the jump for the keyboard and screen readers.
                  */}
                  <div
                    onClick={(event) => {
                      const selection = window.getSelection();
                      if (selection && !selection.isCollapsed && event.currentTarget.contains(selection.anchorNode)) return;
                      jumpTo(bookmark);
                    }}
                    className="flex min-w-0 flex-1 cursor-pointer select-text items-start gap-2 px-2 py-1.5"
                  >
                    <RoleIcon className="mt-0.5 h-3.5 w-3.5 flex-shrink-0 text-muted-foreground" />
                    <span className="min-w-0 flex-1">
                      <span className="line-clamp-2 break-words text-sm leading-5">
                        {bookmark.snippet.replace(/\s+/g, ' ')}
                      </span>
                      <span className="mt-0.5 block text-[11px] text-muted-foreground">
                        {bookmark.messageType === 'user' ? t('bookmarks.fromUser') : t('bookmarks.fromAssistant')}
                        {' · '}
                        {formatBookmarkTime(bookmark.messageTimestamp)}
                      </span>
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => openPreview(bookmark)}
                    title={t('bookmarks.preview')}
                    aria-label={t('bookmarks.preview')}
                    className="mt-1.5 rounded p-1 text-muted-foreground opacity-60 transition-opacity hover:bg-muted hover:text-foreground hover:opacity-100 focus-visible:opacity-100 group-hover/bookmark:opacity-100"
                  >
                    <Maximize2 className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => jumpTo(bookmark)}
                    title={t('bookmarks.jump')}
                    aria-label={t('bookmarks.jump')}
                    className="mt-1.5 rounded p-1 text-muted-foreground opacity-60 transition-opacity hover:bg-muted hover:text-foreground hover:opacity-100 focus-visible:opacity-100 group-hover/bookmark:opacity-100"
                  >
                    <ArrowRight className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      // Removing the last one hides the trigger; the list must not reopen with the next.
                      if (count === 1) setIsOpen(false);
                      bookmarks.removeBookmark(bookmark);
                    }}
                    title={t('bookmarks.remove')}
                    aria-label={t('bookmarks.remove')}
                    className="mr-1 mt-1.5 rounded p-1 text-muted-foreground opacity-60 transition-opacity hover:bg-muted hover:text-foreground hover:opacity-100 focus-visible:opacity-100 group-hover/bookmark:opacity-100"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      <MessageBookmarkPreview
        bookmark={previewed}
        loadBookmarkedMessage={bookmarks.loadBookmarkedMessage}
        onJump={jumpTo}
        onClose={() => setPreviewed(null)}
      />
    </div>
  );
}
