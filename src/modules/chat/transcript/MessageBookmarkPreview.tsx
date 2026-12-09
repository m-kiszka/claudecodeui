import { useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowRight, Bot, Loader2, User, X } from 'lucide-react';

import type { ChatMessage, MessageBookmark } from '@/shared/types';
import { Dialog, DialogContent, DialogTitle } from '@/shared/ui';
import { Markdown } from '@/modules/chat/transcript/Markdown';
import MessageCopyControl from '@/modules/chat/transcript/MessageCopyControl';

type MessageBookmarkPreviewProps = {
  /** The bookmark shown; null keeps the window closed. */
  bookmark: MessageBookmark | null;
  loadBookmarkedMessage: (bookmark: MessageBookmark) => Promise<ChatMessage | null>;
  onJump: (bookmark: MessageBookmark) => void;
  onClose: () => void;
};

function formatBookmarkTime(timestamp: string): string {
  const date = new Date(timestamp);
  return Number.isFinite(date.getTime())
    ? date.toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' })
    : '';
}

/**
 * Rendered by chat's MessageBookmarksMenu: one bookmarked message on its own,
 * in full, to read or copy without leaving the place in the conversation.
 */
export default function MessageBookmarkPreview({ bookmark, loadBookmarkedMessage, onJump, onClose }: MessageBookmarkPreviewProps) {
  const { t } = useTranslation('chat');
  const titleId = useId();
  // The message found for a bookmark, tagged with its id so a reply for a bookmark
  // opened before does not show; `null` once the conversation no longer has it.
  const [loaded, setLoaded] = useState<{ bookmarkId: number; message: ChatMessage | null } | null>(null);

  useEffect(() => {
    if (!bookmark) return undefined;
    let isCurrent = true;
    loadBookmarkedMessage(bookmark)
      .catch((error: unknown) => {
        console.error('Failed to load a bookmarked message:', error);
        return null;
      })
      .then((message) => {
        if (isCurrent) setLoaded({ bookmarkId: bookmark.bookmarkId, message });
      });
    return () => {
      isCurrent = false;
    };
  }, [bookmark, loadBookmarkedMessage]);

  const result = bookmark && loaded?.bookmarkId === bookmark.bookmarkId ? loaded : null;
  const message = result?.message ?? null;
  const content = String(message?.content ?? '');
  const isUser = bookmark?.messageType === 'user';
  const RoleIcon = isUser ? User : Bot;

  return (
    <Dialog open={bookmark !== null} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent aria-labelledby={titleId} className="flex max-h-[85dvh] w-[calc(100vw-1rem)] max-w-2xl flex-col overflow-hidden p-0 sm:w-[min(92vw,42rem)]">
        <DialogTitle id={titleId}>{t('bookmarks.previewTitle')}</DialogTitle>
        {bookmark && (
          <>
            <div className="flex items-center gap-2 border-b border-border px-4 py-2.5">
              <RoleIcon className="h-4 w-4 flex-shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1 truncate text-sm text-muted-foreground">
                {isUser ? t('bookmarks.fromUser') : t('bookmarks.fromAssistant')}
                {' · '}
                {formatBookmarkTime(bookmark.messageTimestamp)}
              </span>
              <button
                type="button"
                onClick={onClose}
                title={t('bookmarks.close')}
                aria-label={t('bookmarks.close')}
                className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="min-h-0 flex-1 select-text overflow-y-auto px-4 py-3">
              {!result ? (
                <div className="flex items-center gap-2 text-sm text-muted-foreground">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  {t('bookmarks.previewLoading')}
                </div>
              ) : message ? (
                <div dir="auto" className="break-words text-sm">
                  <Markdown breaks={isUser} className="prose prose-sm max-w-none font-serif dark:prose-invert">
                    {content}
                  </Markdown>
                </div>
              ) : (
                // Only the stored start is left to show; say so rather than pass it off as the message.
                <div className="space-y-2 text-sm">
                  <p className="text-muted-foreground">{t('bookmarks.previewMissing')}</p>
                  <p className="whitespace-pre-wrap break-words">{bookmark.snippet}</p>
                </div>
              )}
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-border px-4 py-2.5 text-xs text-muted-foreground">
              {message && content.trim() && (
                <MessageCopyControl content={content} messageType={isUser ? 'user' : 'assistant'} />
              )}
              <button
                type="button"
                onClick={() => onJump(bookmark)}
                className="inline-flex items-center gap-1.5 rounded-md border border-border/60 px-2.5 py-1.5 text-sm text-foreground hover:bg-muted"
              >
                {t('bookmarks.jump')}
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
