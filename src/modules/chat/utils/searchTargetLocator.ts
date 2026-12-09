import type { ChatMessage } from '@/shared/types';

/**
 * Locates the message a sidebar search result points at, against the loaded
 * transcript rather than the rendered DOM.
 *
 * The jump used to render the entire transcript and then scan `.chat-message`
 * textContent for the snippet, retrying fifteen times before giving up
 * silently. Resolving the index from the data first means the caller can size
 * the render window so the target is guaranteed to be on screen, and a miss is
 * knowable instead of being papered over by the nearest-timestamp fallback.
 */

/** Shorter fragments match too many messages to identify one. */
const MIN_SNIPPET_LENGTH = 10;

/** The sidebar sends an elided fragment; only the leading part is reliable. */
const MAX_SNIPPET_LENGTH = 80;

export type SearchTarget = {
  snippet?: string;
  timestamp?: string;
};

/** Every field of a message that ends up as rendered text. */
function getSearchableText(message: ChatMessage): string {
  const parts = [message.displayText, message.content];

  if (typeof message.toolInput === 'string') {
    parts.push(message.toolInput);
  }
  const toolResultContent = message.toolResult?.content;
  if (typeof toolResultContent === 'string') {
    parts.push(toolResultContent);
  }

  return parts.filter(Boolean).join('\n').toLowerCase();
}

function normalizeSearchSnippet(snippet: string): string {
  return snippet
    .replace(/^\.{3}/, '')
    .replace(/\.{3}$/, '')
    .trim()
    .slice(0, MAX_SNIPPET_LENGTH)
    .toLowerCase()
    .trim();
}

/** The index among `indices` whose message is closest in time to `targetTime`, or -1. */
function findNearestInTime(messages: ChatMessage[], indices: Iterable<number>, targetTime: number): number {
  let closestIndex = -1;
  let closestDistance = Infinity;

  for (const index of indices) {
    const messageTime = new Date(messages[index].timestamp).getTime();
    if (!Number.isFinite(messageTime)) {
      continue;
    }

    const distance = Math.abs(messageTime - targetTime);
    if (distance < closestDistance) {
      closestDistance = distance;
      closestIndex = index;
    }
  }

  return closestIndex;
}

/**
 * Returns the index of the best match, or -1 when the target is not in the
 * loaded transcript. The snippet is authoritative; the timestamp picks among
 * several messages that contain it (a repeated "continue", say) and stands in
 * for it when no snippet matched, mirroring what the previous DOM scan did.
 */
export function findSearchTargetIndex(
  messages: ChatMessage[],
  target: SearchTarget,
): number {
  const targetTime = target.timestamp ? new Date(target.timestamp).getTime() : Number.NaN;
  const hasTargetTime = Number.isFinite(targetTime);

  if (target.snippet) {
    const phrase = normalizeSearchSnippet(target.snippet);
    if (phrase.length >= MIN_SNIPPET_LENGTH) {
      const matchIndices = messages.flatMap((message, index) =>
        getSearchableText(message).includes(phrase) ? [index] : [],
      );
      if (matchIndices.length > 0) {
        const nearestMatch = hasTargetTime ? findNearestInTime(messages, matchIndices, targetTime) : -1;
        return nearestMatch >= 0 ? nearestMatch : matchIndices[0];
      }
    }
  }

  if (hasTargetTime) {
    return findNearestInTime(messages, messages.keys(), targetTime);
  }

  return -1;
}

/**
 * How many trailing messages must be rendered for `targetIndex` to be on screen.
 *
 * `visibleMessages` is a tail slice, so covering an old hit means rendering
 * everything after it. Exported for the caller and pinned by tests because an
 * off-by-one here scrolls to the wrong row or to nothing at all.
 */
export function resolveSearchWindowSize(
  messageCount: number,
  targetIndex: number,
  trailingContext: number,
): number {
  return messageCount - targetIndex + trailingContext;
}
