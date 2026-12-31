import { isTabTraversal } from "./tab-navigation";

const marker = "uferDialog";

type Entry = {
  id: string;
  href: string;
  /** Null once the dialog closed while its entry is still waiting to be removed from history. */
  dismiss: (() => void) | null;
};

/** The history entries open dialogs pushed, bottom to top, in the order they sit on the browser's history stack. */
const entries: Entry[] = [];
let ignoredPops = 0;
let flushScheduled = false;
let listeningOn: Window | null = null;

function currentMarker() {
  return (window.history.state as Record<string, unknown> | null)?.[marker];
}

function markedState(id: string) {
  return {
    ...window.history.state,
    [marker]: id
  };
}

/**
 * Gives an open dialog its own history entry, so Back dismisses the topmost dialog instead of leaving the page. `dismiss` runs when Back moves below the
 * dialog's entry; the entry is restored first, so a dialog that stays open keeps it. The returned function releases the entry when the dialog closes.
 */
export function pushDialogEntry(id: string, dismiss: () => void) {
  listen();

  const href = window.location.href;
  const top = entries.at(-1);

  // A dialog that opens right after one closed, as in development's strict-mode remount, takes over the closed entry instead of stacking another.
  if (top && !top.dismiss && top.href === href) {
    entries.pop();
    window.history.replaceState(markedState(id), "");
  } else {
    window.history.pushState(markedState(id), "");
  }

  entries.push({
    id,
    href,
    dismiss
  });

  return () => release(id);
}

function release(id: string) {
  const entry = entries.find(candidate => candidate.id === id);

  if (!entry) {
    return;
  }

  entry.dismiss = null;

  // Several dialogs closing together, such as a nested one and its parent, leave history in one traversal.
  if (!flushScheduled) {
    flushScheduled = true;
    queueMicrotask(flush);
  }
}

function flush() {
  flushScheduled = false;

  let closed = 0;

  while (entries.at(-1 - closed)?.dismiss === null) {
    closed++;
  }

  if (closed === 0) {
    return;
  }

  const removed = entries.splice(entries.length - closed, closed);

  // A dialog that navigated, such as to a record it created, leaves its entry behind the new page instead of undoing the navigation.
  if (removed[0]?.href !== window.location.href) {
    return;
  }

  ignoredPops++;
  window.history.go(-closed);
}

function popped() {
  if (ignoredPops > 0) {
    ignoredPops--;

    return;
  }

  if (isTabTraversal()) {
    return;
  }

  const topIndex = entries.findLastIndex(entry => entry.dismiss);
  const top = entries[topIndex];

  if (!top?.dismiss) {
    return;
  }

  const current = entries.findIndex(entry => entry.id === currentMarker());

  if (current >= topIndex) {
    return;
  }

  window.history.pushState(markedState(top.id), "");
  top.dismiss();
}

// Tracking belongs to one window; a new one, as in each test's browser environment, starts empty.
function listen() {
  if (listeningOn !== window) {
    listeningOn = window;
    entries.length = 0;
    ignoredPops = 0;
    window.addEventListener("popstate", popped);
  }
}
