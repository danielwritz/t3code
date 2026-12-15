import type { ThreadId } from "@t3tools/contracts";

/**
 * A task from Add a task is a new thread, not a fork. A client cannot give a thread a parent, so
 * this tag names the thread it was added from, which lists it among that thread's tasks.
 */
const OWNER_TAG = "task-of:";

export const taskOwnerTag = (owner: ThreadId) => `${OWNER_TAG}${owner}`;

export function taskOwnerOf(shell: { readonly tags?: ReadonlyArray<string> | undefined }) {
  const tag = shell.tags?.find((t) => t.startsWith(OWNER_TAG));
  return tag ? (tag.slice(OWNER_TAG.length) as ThreadId) : null;
}
