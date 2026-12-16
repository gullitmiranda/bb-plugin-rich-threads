import assert from "node:assert/strict";
import { test } from "node:test";
import {
  computeHierarchy,
  hierarchyForRow,
  pluralChildren,
  revealTargets,
  type HierarchyThread,
} from "../lib/thread-hierarchy.ts";

// Fictional data only. `group` stands in for whatever the active grouping
// (Attention, Updated, Project, Section, Machine) assigns to the thread.
interface T extends HierarchyThread {
  group: string;
  order: number;
}

function thread(
  id: string,
  group: string,
  parent: string | null = null,
  extra: Partial<T> = {},
): T {
  return {
    id,
    group,
    parentThreadId: parent,
    displayTitle: `Title ${id}`,
    href: `/threads/${id}`,
    order: Number(id.replace(/\D/g, "")) || 0,
    ...extra,
  };
}

const groupOf = (t: T) => ({ key: t.group, title: `Group ${t.group}` });
const compare = (a: T, b: T) => a.order - b.order;

function run(known: T[], visible: T[] = known) {
  return computeHierarchy({ known, visible, groupOf, compare });
}

test("parent and child in the same group stay nested and get no relation", () => {
  const h = run([thread("p1", "a"), thread("c2", "a", "p1")]);
  assert.equal(h.parentOf.size, 0);
  assert.equal(h.remoteChildrenOf.size, 0);
});

test("a child in another group links to its parent; the parent lists it", () => {
  const h = run([thread("p1", "a"), thread("c2", "b", "p1")]);
  assert.deepEqual(h.parentOf.get("c2"), {
    id: "p1",
    title: "Title p1",
    href: "/threads/p1",
  });
  assert.deepEqual(h.remoteChildrenOf.get("p1"), [
    { id: "c2", title: "Title c2", groupKey: "b", groupTitle: "Group b" },
  ]);
});

test("only the children in other groups are counted, in display order", () => {
  const h = run([
    thread("p1", "a"),
    thread("c5", "c", "p1"),
    thread("c2", "b", "p1"),
    thread("c3", "a", "p1"), // nested: not counted
  ]);
  assert.deepEqual(
    h.remoteChildrenOf.get("p1")?.map((c) => c.id),
    ["c2", "c5"],
  );
  assert.equal(h.parentOf.has("c3"), false);
});

test("only direct children count, not grandchildren", () => {
  const h = run([
    thread("p1", "a"),
    thread("c2", "a", "p1"),
    thread("g3", "b", "c2"),
  ]);
  assert.equal(h.remoteChildrenOf.has("p1"), false);
  assert.deepEqual(h.remoteChildrenOf.get("c2")?.map((c) => c.id), ["g3"]);
  assert.equal(h.parentOf.get("g3")?.id, "c2");
});

test("a missing parent produces no title and no relation", () => {
  const h = run([thread("c2", "b", "gone9")]);
  assert.equal(h.parentOf.size, 0);
  assert.equal(h.remoteChildrenOf.size, 0);
});

test("a hidden internal parent is not linked", () => {
  const h = run([
    thread("p1", "a", null, { isHidden: true }),
    thread("c2", "b", "p1"),
  ]);
  assert.equal(h.parentOf.size, 0);
  assert.equal(h.remoteChildrenOf.size, 0);
});

test("a filtered-out child is neither counted nor listed on the parent", () => {
  const p = thread("p1", "a");
  const shown = thread("c2", "b", "p1");
  const filtered = thread("c3", "c", "p1");
  const h = run([p, shown, filtered], [p, shown]);
  assert.deepEqual(h.remoteChildrenOf.get("p1")?.map((c) => c.id), ["c2"]);
  assert.equal(h.parentOf.has("c3"), false);
});

test("an archived child outside the loaded set is not counted", () => {
  const p = thread("p1", "a");
  const h = run([p], [p]);
  assert.equal(h.remoteChildrenOf.size, 0);
});

test("a filtered-out parent is still linked from a visible child, but lists nothing", () => {
  const p = thread("p1", "a");
  const c = thread("c2", "b", "p1");
  const h = run([p, c], [c]);
  assert.equal(h.parentOf.get("c2")?.id, "p1");
  assert.equal(h.remoteChildrenOf.size, 0);
});

test("a parent cycle or self-parent never relates a thread to itself", () => {
  const h = run([thread("p1", "a", "p1")]);
  assert.equal(h.parentOf.size, 0);
  const cyc = run([thread("a1", "a", "b2"), thread("b2", "b", "a1")]);
  assert.equal(cyc.parentOf.get("a1")?.id, "b2");
  assert.equal(cyc.parentOf.get("b2")?.id, "a1");
});

test("the Pinned copy carries no relations; the real row does", () => {
  const h = run([thread("p1", "a"), thread("c2", "b", "p1")]);
  assert.deepEqual(hierarchyForRow(h, "p1", true), {
    parent: null,
    remoteChildren: [],
  });
  assert.deepEqual(hierarchyForRow(h, "c2", true), {
    parent: null,
    remoteChildren: [],
  });
  assert.equal(hierarchyForRow(h, "p1", false).remoteChildren.length, 1);
  assert.equal(hierarchyForRow(h, "c2", false).parent?.id, "p1");
});

test("changing the grouping changes which children are remote", () => {
  const p = thread("p1", "a");
  const c = thread("c2", "a", "p1");
  const same = computeHierarchy({ known: [p, c], visible: [p, c], groupOf, compare });
  assert.equal(same.remoteChildrenOf.size, 0);
  const split = computeHierarchy({
    known: [p, c],
    visible: [p, c],
    groupOf: (t) => ({ key: t.id, title: t.id }),
    compare,
  });
  assert.equal(split.remoteChildrenOf.get("p1")?.length, 1);
});

test("revealTargets names the child's group and its collapsed in-group ancestors", () => {
  const all = [
    thread("p1", "a"),
    thread("c2", "b", "p1"),
    thread("g3", "b", "c2"),
    thread("x4", "b", "p1"),
  ];
  assert.deepEqual(revealTargets({ threadId: "g3", visible: all, groupOf }), {
    groupKey: "b",
    ancestorIds: ["c2"], // p1 lives in another group, so it is not an ancestor row
  });
  assert.deepEqual(revealTargets({ threadId: "x4", visible: all, groupOf }), {
    groupKey: "b",
    ancestorIds: [],
  });
  assert.equal(revealTargets({ threadId: "zz9", visible: all, groupOf }), null);
});

test("pluralChildren", () => {
  assert.equal(pluralChildren(1), "1 child thread");
  assert.equal(pluralChildren(3), "3 child threads");
});
