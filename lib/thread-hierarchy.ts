/**
 * Cross-group parent/child context for the sidebar list.
 *
 * The list groups threads one by one (Attention, Updated, Project, Section,
 * Machine). A child only nests under its parent when both are visible in the
 * same group; otherwise it is a root of its own group. This module describes
 * the relationship that nesting cannot show, without moving any row:
 *
 * - a separated child gets a link to its parent, when the parent is known;
 * - a parent gets the list of its direct children that sit in other groups.
 *
 * Pure and dependency-free so it can be checked without the bb runtime.
 */

/** The thread fields this module reads. */
export interface HierarchyThread {
  id: string;
  parentThreadId: string | null;
  displayTitle: string;
  href: string;
  isHidden?: boolean;
}

export interface GroupDescriptor {
  key: string;
  title: string;
}

/** Where a separated child's parent can be opened. */
export interface ParentLink {
  id: string;
  title: string;
  href: string;
}

/** A direct child that is listed in a group other than its parent's. */
export interface RemoteChild {
  id: string;
  title: string;
  groupKey: string;
  groupTitle: string;
}

export interface Hierarchy {
  /** Child id -> parent, only for children that are not nested under it. */
  parentOf: ReadonlyMap<string, ParentLink>;
  /** Parent id -> direct children listed in other groups, in display order. */
  remoteChildrenOf: ReadonlyMap<string, readonly RemoteChild[]>;
}

/**
 * @param known Every thread the sidebar data holds. A parent must be in here
 *   to be linked; an archived parent outside the loaded set is simply absent.
 * @param visible The threads that have a real row after filters.
 * @param groupOf The group a visible thread is listed in.
 * @param compare Display order, applied to each parent's remote children.
 */
export function computeHierarchy<T extends HierarchyThread>(options: {
  known: readonly T[];
  visible: readonly T[];
  groupOf: (thread: T) => GroupDescriptor;
  compare: (a: T, b: T) => number;
}): Hierarchy {
  const { known, visible, groupOf, compare } = options;
  const knownById = new Map(known.map((thread) => [thread.id, thread]));
  const groups = new Map<string, GroupDescriptor>();
  for (const thread of visible) groups.set(thread.id, groupOf(thread));

  const parentOf = new Map<string, ParentLink>();
  const remote = new Map<string, T[]>();

  for (const child of visible) {
    const parentId = child.parentThreadId;
    if (!parentId || parentId === child.id) continue;
    const parent = knownById.get(parentId);
    // Absent or internal (hidden) parents are not navigable: say nothing.
    if (!parent || parent.isHidden) continue;

    const parentGroup = groups.get(parentId);
    const childGroup = groups.get(child.id)!;
    if (parentGroup && parentGroup.key === childGroup.key) continue; // nested

    parentOf.set(child.id, {
      id: parent.id,
      title: parent.displayTitle,
      href: parent.href,
    });
    // Only a parent with a real row can point at its children. A parent that
    // is filtered out still gets linked from the child above.
    if (parentGroup) {
      const list = remote.get(parentId);
      if (list) list.push(child);
      else remote.set(parentId, [child]);
    }
  }

  const remoteChildrenOf = new Map<string, readonly RemoteChild[]>();
  for (const [parentId, children] of remote) {
    remoteChildrenOf.set(
      parentId,
      [...children].sort(compare).map((child) => {
        const group = groups.get(child.id)!;
        return {
          id: child.id,
          title: child.displayTitle,
          groupKey: group.key,
          groupTitle: group.title,
        };
      }),
    );
  }
  return { parentOf, remoteChildrenOf };
}

/**
 * What a row shows. The Pinned copy is a flat shortcut: it carries no
 * hierarchy, so the real row stays the only place that points at relatives.
 */
export function hierarchyForRow(
  hierarchy: Hierarchy,
  threadId: string,
  mirror: boolean,
): { parent: ParentLink | null; remoteChildren: readonly RemoteChild[] } {
  if (mirror) return { parent: null, remoteChildren: [] };
  return {
    parent: hierarchy.parentOf.get(threadId) ?? null,
    remoteChildren: hierarchy.remoteChildrenOf.get(threadId) ?? [],
  };
}

/**
 * What must be opened for a thread's real row to exist: its group and any
 * collapsed ancestors inside that same group.
 */
export function revealTargets<T extends HierarchyThread>(options: {
  threadId: string;
  visible: readonly T[];
  groupOf: (thread: T) => GroupDescriptor;
}): { groupKey: string; ancestorIds: string[] } | null {
  const byId = new Map(options.visible.map((thread) => [thread.id, thread]));
  const thread = byId.get(options.threadId);
  if (!thread) return null;
  const groupKey = options.groupOf(thread).key;
  const ancestorIds: string[] = [];
  const seen = new Set([thread.id]);
  let parent = thread.parentThreadId ? byId.get(thread.parentThreadId) : undefined;
  while (parent && !seen.has(parent.id) && options.groupOf(parent).key === groupKey) {
    seen.add(parent.id);
    ancestorIds.push(parent.id);
    parent = parent.parentThreadId ? byId.get(parent.parentThreadId) : undefined;
  }
  return { groupKey, ancestorIds };
}

export function pluralChildren(count: number): string {
  return count === 1 ? "1 child thread" : `${count} child threads`;
}
