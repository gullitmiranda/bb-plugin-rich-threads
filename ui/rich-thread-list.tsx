import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  experimental_resolveThreadStatus as resolveThreadStatus,
  experimental_ThreadStatusGlyph as ThreadStatusGlyph,
  experimental_usePluginId,
  experimental_useProviders,
  experimental_useRpcKeyedQuery,
  experimental_useSidebarThreads,
  useBbNavigate,
  useSdk,
  useSidebarThreadDraftIds,
} from "@get-bb/plugin-sdk/app";
import type {
  PluginSidebarThread,
  PluginThreadListProps,
} from "@get-bb/plugin-sdk/app";
import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { useVirtualizer } from "@tanstack/react-virtual";
import { Icon } from "@/components/ui/icon";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuPortal,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { useIsCompactViewport } from "@/components/ui/hooks/use-compact-viewport";
import { cn } from "@/lib/utils";
import { useLocalState } from "@/lib/persistent-state";
import { startOfDay } from "@/lib/relative-time";
import {
  computeHierarchy,
  hierarchyForRow,
  revealTargets,
} from "@/lib/thread-hierarchy";
import { ThreadRow } from "./thread-row";
import type { ProviderRecord } from "./thread-row";

type Grouping = "updated" | "attention" | "project" | "section" | "machine";
type Ordering = "updated" | "status";
type MenuPage = "grouping" | "ordering" | "show";

const GROUPINGS: { value: Grouping; label: string; icon: string }[] = [
  { value: "updated", label: "Updated", icon: "Clock" },
  { value: "attention", label: "Attention", icon: "Target" },
  { value: "project", label: "Project", icon: "Folder" },
  { value: "section", label: "Section", icon: "ListTodo" },
  { value: "machine", label: "Machine", icon: "Laptop" },
];

const ORDERINGS: { value: Ordering; label: string; icon: string }[] = [
  { value: "updated", label: "Updated", icon: "Clock" },
  { value: "status", label: "Status", icon: "Play" },
];

/**
 * Attention buckets in display order. "Needs you" is work blocked on the user,
 * "Review" is a result the user has not read yet, "Working" is live, "Waiting"
 * is parked on someone else, and everything else is idle.
 */
const ATTENTION_BUCKETS: { key: string; title: string }[] = [
  { key: "needs-you", title: "Needs you" },
  { key: "review", title: "Review" },
  { key: "working", title: "Working" },
  { key: "waiting", title: "Waiting" },
  { key: "idle", title: "Idle" },
];

/** Pull request attention values that are blocked on the user. */
const PR_NEEDS_ACTION = new Set([
  "changes_requested",
  "checks_failed",
  "conflicts",
  "ready_to_merge",
]);

/** Pull request attention values parked on a third party. */
const PR_WAITING = new Set([
  "review_requested",
  "checks_pending",
  "queued",
  "blocked",
]);

const PR_REASONS = new Map([
  ["review_requested", "Awaiting PR review"],
  ["checks_pending", "CI running"],
  ["queued", "In merge queue"],
  ["blocked", "PR blocked"],
  ["changes_requested", "Changes requested"],
  ["checks_failed", "CI failed"],
  ["conflicts", "Merge conflicts"],
  ["ready_to_merge", "Ready to merge"],
]);

const TIME_BUCKETS: { key: string; title: string; within: (ms: number) => boolean }[] = [
  { key: "today", title: "Today", within: (ms) => ms >= startOfDayMs() },
  { key: "week", title: "Last 7 days", within: (ms) => ms >= startOfDayMs() - 6 * 86_400_000 },
  { key: "month", title: "Last 30 days", within: (ms) => ms >= startOfDayMs() - 29 * 86_400_000 },
  { key: "older", title: "Older", within: () => true },
];

const NO_CHILDREN: readonly never[] = [];
const UNSECTIONED_KEY = "section:none";
const PINNED_KEY = "pinned";

let startOfDayCache = 0;
let startOfDayStamp = 0;
function startOfDayMs(): number {
  const now = Date.now();
  if (now - startOfDayStamp > 60_000) {
    startOfDayCache = startOfDay(now);
    startOfDayStamp = now;
  }
  return startOfDayCache;
}

interface Group {
  key: string;
  title: string;
  /** A `+` on the header files a new thread under this group. */
  compose: (() => void) | null;
  /** Threads in this group, including nested ones. */
  threads: PluginSidebarThread[];
}

type Row =
  | { kind: "group"; key: string; title: string; threads: PluginSidebarThread[]; compose: (() => void) | null; collapsed: boolean; pinnedMirror: boolean }
  | {
      kind: "thread";
      thread: PluginSidebarThread;
      depth: number;
      childThreads: readonly PluginSidebarThread[];
      childrenCollapsed: boolean;
      childrenHaveDrafts: boolean;
      mirror: boolean;
    };

// The part of the bundled GitHub PR Status plugin's contract this list reads.
// `attention` is typed as the full enum so a typo in a set above is a compile
// error; an unknown value from a newer plugin degrades to "none" at read time.
const githubPrStatus = defineRpcContract({
  pullRequests: {
    input: z.object({ keys: z.array(z.string()) }),
    output: z.record(
      z.string(),
      z.discriminatedUnion("outcome", [
        z.object({
          outcome: z.literal("available"),
          pullRequest: z.object({
            number: z.number(),
            title: z.string(),
            url: z.string(),
            state: z.enum(["draft", "open", "merged", "closed"]),
            attention: z
              .enum([
                "checks_failed",
                "checks_pending",
                "changes_requested",
                "review_requested",
                "conflicts",
                "blocked",
                "draft",
                "queued",
                "ready_to_merge",
                "merged",
                "closed",
                "none",
              ])
              .catch("none"),
            checks: z.object({ state: z.string() }),
          }),
        }),
        z.object({ outcome: z.literal("absent") }),
        z.object({ outcome: z.literal("unavailable"), message: z.string() }),
      ]),
    ),
  },
});

function isBusy(thread: PluginSidebarThread): boolean {
  return (
    thread.status === "starting" ||
    thread.status === "active" ||
    thread.status === "stopping"
  );
}

/** Native "Updated" key: the later of attention and the last status change. */
function updatedKey(thread: PluginSidebarThread): number {
  return Math.max(thread.latestAttentionAt, thread.experimental_statusChangedAt);
}

/** Running threads first, then the most recently touched. */
function byUpdated(a: PluginSidebarThread, b: PluginSidebarThread): number {
  const busy = Number(isBusy(b)) - Number(isBusy(a));
  if (busy !== 0) return busy;
  return updatedKey(b) - updatedKey(a);
}

/** Running threads first, then whatever is blocked on the user. */
function byStatus(a: PluginSidebarThread, b: PluginSidebarThread): number {
  const busy = Number(isBusy(b)) - Number(isBusy(a));
  if (busy !== 0) return busy;
  const blocked = Number(needsUser(b)) - Number(needsUser(a));
  if (blocked !== 0) return blocked;
  return b.latestAttentionAt - a.latestAttentionAt;
}

function needsUser(thread: PluginSidebarThread): boolean {
  return (
    thread.hasPendingInteraction ||
    thread.status === "error" ||
    thread.queuedWork === "failed"
  );
}

/**
 * Native pin order: compare manual keys when both threads have one, otherwise
 * fall back to the pin time, newest first.
 */
function byPinOrder(a: PluginSidebarThread, b: PluginSidebarThread): number {
  const ka = a.pinSortKey;
  const kb = b.pinSortKey;
  if (ka && kb) return ka < kb ? -1 : ka > kb ? 1 : 0;
  return (b.pinnedAt ?? 0) - (a.pinnedAt ?? 0);
}

/** The attention bucket a thread belongs to. Order matters: the first match wins. */
function attentionBucketOf(
  thread: PluginSidebarThread,
  prAttention: string | null,
): string {
  if (thread.hasPendingInteraction) return "needs-you";
  if (thread.status === "error" || thread.queuedWork === "failed") {
    return "needs-you";
  }
  if (prAttention && PR_NEEDS_ACTION.has(prAttention)) return "needs-you";
  // Running work outranks parked states: a busy thread is not idle, and an
  // unread result it is still producing is stale.
  if (isBusy(thread)) return "working";
  if (prAttention && PR_WAITING.has(prAttention)) return "waiting";
  if (thread.isUnread) return "review";
  return "idle";
}

function matchesSearch(
  thread: PluginSidebarThread,
  projectName: string | null,
  query: string,
): boolean {
  if (!query) return true;
  const haystack = [
    thread.displayTitle,
    thread.titleFallback,
    thread.environment?.branchName,
    projectName,
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  return haystack.includes(query);
}

export function RichThreadList({
  activeThreadId,
  isCompactViewport,
  onNavigate,
  experimental_scrollElement,
}: PluginThreadListProps) {
  const pluginId = experimental_usePluginId();
  const navigate = useBbNavigate();
  const sdk = useSdk();
  const compactMenu = useIsCompactViewport();
  const [menuPage, setMenuPage] = useState<MenuPage | null>(null);

  const [grouping, setGrouping] = useLocalState<Grouping>(
    "grouping",
    "updated",
    {
      pluginId,
      parse: (raw) =>
        raw === "updated" ||
        raw === "project" ||
        raw === "section" ||
        raw === "machine" ||
        raw === "attention"
          ? raw
          : null,
    },
  );
  const [ordering, setOrdering] = useLocalState<Ordering>(
    "ordering",
    "updated",
    {
      pluginId,
      parse: (raw) => (raw === "updated" || raw === "status" ? raw : null),
    },
  );
  const [showProviderIcon, setShowProviderIcon] = useLocalState(
    "showProviderIcon",
    true,
    { pluginId, parse: (raw) => (typeof raw === "boolean" ? raw : null) },
  );
  const [showTime, setShowTime] = useLocalState("showTime", true, {
    pluginId,
    parse: (raw) => (typeof raw === "boolean" ? raw : null),
  });
  const [showBranch, setShowBranch] = useLocalState("showBranch", true, {
    pluginId,
    parse: (raw) => (typeof raw === "boolean" ? raw : null),
  });
  const [showMachine, setShowMachine] = useLocalState("showMachine", true, {
    pluginId,
    parse: (raw) => (typeof raw === "boolean" ? raw : null),
  });
  const [showBadges, setShowBadges] = useLocalState("showBadges", true, {
    pluginId,
    parse: (raw) => (typeof raw === "boolean" ? raw : null),
  });
  const [showArchived, setShowArchived] = useLocalState("showArchived", false, {
    pluginId,
    parse: (raw) => (typeof raw === "boolean" ? raw : null),
  });
  const [unreadOnly, setUnreadOnly] = useLocalState("unreadOnly", false, {
    pluginId,
    parse: (raw) => (typeof raw === "boolean" ? raw : null),
  });
  const [prOnly, setPrOnly] = useLocalState("prOnly", false, {
    pluginId,
    parse: (raw) => (typeof raw === "boolean" ? raw : null),
  });
  const [collapsedGroups, setCollapsedGroups] = useLocalState<string[]>(
    "collapsedGroups",
    [],
    {
      pluginId,
      parse: (raw) =>
        Array.isArray(raw) && raw.every((k) => typeof k === "string")
          ? raw
          : null,
    },
  );
  const [collapsedParents, setCollapsedParents] = useLocalState<string[]>(
    "collapsedParents",
    [],
    {
      pluginId,
      parse: (raw) =>
        Array.isArray(raw) && raw.every((k) => typeof k === "string")
          ? raw
          : null,
    },
  );
  const [search, setSearch] = useState("");
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [sectionDialogOpen, setSectionDialogOpen] = useState(false);
  const [newSectionName, setNewSectionName] = useState("");
  const [creatingSection, setCreatingSection] = useState(false);
  const [sectionError, setSectionError] = useState<string | null>(null);
  const [toolbarHeight, setToolbarHeight] = useState(0);
  // `nonce` makes choosing the same child twice re-run the focus step.
  const [reveal, setReveal] = useState<{ id: string; nonce: number } | null>(null);
  const revealId = reveal?.id ?? null;
  const pendingFocusId = useRef<string | null>(null);
  const toolbarRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  // Measure the sticky toolbar so the virtualizer's window is not offset by it.
  useEffect(() => {
    const element = toolbarRef.current;
    if (!element) return;
    const observer = new ResizeObserver(() => {
      setToolbarHeight(element.getBoundingClientRect().height);
    });
    observer.observe(element);
    setToolbarHeight(element.getBoundingClientRect().height);
    return () => observer.disconnect();
  }, []);

  const lifecycles = useMemo(
    () => (showArchived ? (["active", "archived"] as const) : (["active"] as const)),
    [showArchived],
  );
  const sidebar = experimental_useSidebarThreads({
    experimental_lifecycles: lifecycles,
  });

  const projects = useMemo(() => {
    const map = new Map<string, string>();
    for (const project of sidebar.projects) map.set(project.id, project.name);
    return map;
  }, [sidebar.projects]);

  const sectionNames = useMemo(() => {
    const map = new Map<string, string>();
    for (const section of sidebar.sections) map.set(section.id, section.name);
    return map;
  }, [sidebar.sections]);

  const providers = experimental_useProviders();
  const providerById = useMemo(() => {
    const map = new Map<string, ProviderRecord>();
    for (const provider of providers.providers) {
      map.set(provider.id, provider as unknown as ProviderRecord);
    }
    return map;
  }, [providers.providers]);

  const threads = useMemo(
    () => sidebar.threads.filter((thread) => !thread.isHidden),
    [sidebar.threads],
  );

  const query = search.trim().toLowerCase();

  // PR details drive the badges, the PR filter and Attention grouping.
  // The bundled plugin refreshes stale rows in the background.
  const needsPullRequests = showBadges || prOnly || grouping === "attention";
  const environmentIds = useMemo(() => {
    const ids = new Set<string>();
    for (const thread of threads) {
      const id = thread.environment?.id;
      if (id) ids.add(id);
    }
    // The keyed read accepts at most 200 keys per call.
    return [...ids].slice(0, 200);
  }, [threads]);
  const { data: pullRequests, error: pullRequestsError } =
    experimental_useRpcKeyedQuery({
      pluginId: "bb--github-pr-status",
      contract: githubPrStatus,
      method: "pullRequests",
      keys: needsPullRequests ? environmentIds : [],
    });

  const prAttentionById = useMemo(() => {
    const map = new Map<string, string>();
    if (!pullRequests) return map;
    for (const [environmentId, row] of Object.entries(pullRequests)) {
      if (row.outcome === "available") {
        map.set(environmentId, row.pullRequest.attention);
      }
    }
    return map;
  }, [pullRequests]);

  const visible = useMemo(
    () =>
      threads.filter((thread) => {
        // The open thread always stays listed: filtering it out mid-turn makes
        // the list jump and breaks next/previous.
        if (thread.id === activeThreadId) return true;
        if (unreadOnly && !thread.isUnread) return false;
        if (prOnly && !thread.environment?.id) return false;
        if (prOnly && !prAttentionById.has(thread.environment!.id!)) return false;
        return matchesSearch(
          thread,
          projects.get(thread.projectId) ?? null,
          query,
        );
      }),
    [threads, activeThreadId, unreadOnly, prOnly, prAttentionById, query, projects],
  );

  const draftIds = useSidebarThreadDraftIds();
  const byOrder = ordering === "status" ? byStatus : byUpdated;

  const groupKeyOf = useCallback(
    (
      thread: PluginSidebarThread,
    ): { key: string; title: string; compose: (() => void) | null } => {
      if (grouping === "project") {
        return {
          key: `project:${thread.projectId}`,
          title: projects.get(thread.projectId) ?? "Project",
          compose: () => navigate.toCompose({ projectId: thread.projectId }),
        };
      }
      if (grouping === "section") {
        if (!thread.sectionId) {
          return { key: UNSECTIONED_KEY, title: "Threads", compose: null };
        }
        return {
          key: `section:${thread.sectionId}`,
          title: sectionNames.get(thread.sectionId) ?? "Section",
          compose: () =>
            navigate.toCompose({
              placement: { sectionId: thread.sectionId!, pinned: false },
            }),
        };
      }
      if (grouping === "machine") {
        const host = thread.host;
        return {
          key: `machine:${host?.id ?? "none"}`,
          title: host?.name ?? "No machine",
          compose: null,
        };
      }
      if (grouping === "attention") {
        const bucket = attentionBucketOf(
          thread,
          prAttentionById.get(thread.environment?.id ?? "") ?? null,
        );
        const meta = ATTENTION_BUCKETS.find((b) => b.key === bucket)!;
        return { key: `attention:${bucket}`, title: meta.title, compose: null };
      }
      const bucket = TIME_BUCKETS.find((b) => b.within(thread.latestAttentionAt))!;
      return { key: `time:${bucket.key}`, title: bucket.title, compose: null };
    },
    [grouping, projects, sectionNames, prAttentionById, navigate],
  );

  // Parent/child context across groups. It only annotates rows: nesting and
  // grouping stay exactly as computed per thread below.
  const hierarchy = useMemo(
    () =>
      computeHierarchy({
        known: threads,
        visible,
        groupOf: groupKeyOf,
        compare: byOrder,
      }),
    [threads, visible, groupKeyOf, byOrder],
  );

  const rows = useMemo<Row[]>(() => {
    const byId = new Map(visible.map((thread) => [thread.id, thread]));

    // Ancestors of the open thread stay revealed in this window even when
    // their group or parent is marked collapsed.
    const activeAncestors = new Set<string>();
    {
      const seen = new Set<string>();
      let parent = byId.get(activeThreadId ?? "")?.parentThreadId ?? null;
      while (parent && byId.has(parent) && !seen.has(parent)) {
        seen.add(parent);
        activeAncestors.add(parent);
        parent = byId.get(parent)!.parentThreadId;
      }
    }
    const containsActive = (thread: PluginSidebarThread): boolean =>
      thread.id === activeThreadId || activeAncestors.has(thread.id);

    // 1. Bucket every thread by its own group. A child whose parent lives in
    //    another group is not forced under that parent: it becomes a root of
    //    its own group, so a running child never hides in an idle parent's
    //    bucket.
    const groups = new Map<string, Group>();
    const orderedKeys: string[] = [];
    const seed = (group: Omit<Group, "threads">) => {
      if (groups.has(group.key)) return;
      groups.set(group.key, { ...group, threads: [] });
      orderedKeys.push(group.key);
    };

    if (grouping === "section") {
      // Server order, so sections do not jump around as activity changes.
      for (const section of sidebar.sections) {
        seed({
          key: `section:${section.id}`,
          title: section.name,
          compose: () =>
            navigate.toCompose({
              placement: { sectionId: section.id, pinned: false },
            }),
        });
      }
      seed({ key: UNSECTIONED_KEY, title: "Threads", compose: null });
    }
    if (grouping === "attention") {
      for (const bucket of ATTENTION_BUCKETS) {
        seed({
          key: `attention:${bucket.key}`,
          title: bucket.title,
          compose: null,
        });
      }
    }
    if (grouping === "updated") {
      for (const bucket of TIME_BUCKETS) {
        seed({ key: `time:${bucket.key}`, title: bucket.title, compose: null });
      }
    }

    for (const thread of visible) {
      const descriptor = groupKeyOf(thread);
      seed(descriptor);
      groups.get(descriptor.key)!.threads.push(thread);
    }

    // Project and machine groups are not seeded: order them by their most
    // recent thread so the busiest context is on top.
    if (grouping === "project" || grouping === "machine") {
      orderedKeys.sort((a, b) => {
        const aTime = Math.max(
          ...(groups.get(a)?.threads.map(updatedKey) ?? [0]),
        );
        const bTime = Math.max(
          ...(groups.get(b)?.threads.map(updatedKey) ?? [0]),
        );
        return bTime - aTime;
      });
    }

    const appendGroupThreads = (
      out: Row[],
      groupThreads: PluginSidebarThread[],
      collapsed: boolean,
      mirror: boolean,
    ) => {
      if (collapsed) return;
      const inGroup = new Set(groupThreads.map((thread) => thread.id));
      const childrenOf = new Map<string, PluginSidebarThread[]>();
      const roots: PluginSidebarThread[] = [];
      for (const thread of groupThreads) {
        const parent = thread.parentThreadId;
        if (parent && inGroup.has(parent)) {
          const list = childrenOf.get(parent);
          if (list) list.push(thread);
          else childrenOf.set(parent, [thread]);
        } else {
          roots.push(thread);
        }
      }
      const visited = new Set<string>();
      const appendThread = (thread: PluginSidebarThread, depth: number) => {
        if (visited.has(thread.id)) return;
        visited.add(thread.id);
        const childThreads = (childrenOf.get(thread.id) ?? []).sort(byOrder);
        const childrenCollapsed =
          childThreads.length > 0 &&
          collapsedParents.includes(thread.id) &&
          !childThreads.some(containsActive) &&
          thread.id !== activeThreadId;
        out.push({
          kind: "thread",
          thread,
          depth,
          childThreads,
          childrenCollapsed,
          childrenHaveDrafts: childThreads.some((child) => draftIds.has(child.id)),
          mirror,
        });
        if (childrenCollapsed) return;
        for (const child of childThreads) appendThread(child, depth + 1);
      };
      for (const thread of [...roots].sort(byOrder)) appendThread(thread, 0);
    };

    const out: Row[] = [];

    // 2. Pinned is a shortcut above the list, not a bucket inside it: the same
    //    threads stay in their own groups below, so a pin never hides the
    //    context a thread lives in.
    const pinned = visible.filter((thread) => thread.isPinned);
    if (pinned.length > 0) {
      const collapsed =
        collapsedGroups.includes(PINNED_KEY) && !pinned.some(containsActive);
      out.push({
        kind: "group",
        key: PINNED_KEY,
        title: "Pinned",
        threads: pinned,
        compose: () =>
          navigate.toCompose({ placement: { sectionId: null, pinned: true } }),
        collapsed,
        pinnedMirror: true,
      });
      if (!collapsed) {
        for (const thread of [...pinned].sort(byPinOrder)) {
          out.push({
            kind: "thread",
            thread,
            depth: 0,
            childThreads: [],
            childrenCollapsed: false,
            childrenHaveDrafts: false,
            mirror: true,
          });
        }
      }
    }

    // 3. The real listing. Sections stay listed even when empty, so a section
    //    created a moment ago is visible instead of vanishing.
    const searchActive = query.length > 0;
    for (const key of orderedKeys) {
      const group = groups.get(key)!;
      if (group.threads.length === 0 && grouping !== "section") continue;
      const collapsed =
        !searchActive &&
        collapsedGroups.includes(key) &&
        !group.threads.some(containsActive);
      out.push({
        kind: "group",
        key,
        title: group.title,
        threads: group.threads,
        compose: group.compose,
        collapsed,
        pinnedMirror: false,
      });
      appendGroupThreads(out, group.threads, collapsed, false);
    }

    return out;
  }, [
    visible,
    activeThreadId,
    grouping,
    sidebar.sections,
    groupKeyOf,
    navigate,
    byOrder,
    collapsedGroups,
    collapsedParents,
    draftIds,
    query,
  ]);

  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => experimental_scrollElement,
    estimateSize: (index) => (rows[index]?.kind === "group" ? (index === 0 ? 30 : 40) : 50),
    overscan: 10,
    scrollMargin: toolbarHeight,
    getItemKey: (index) => {
      const row = rows[index];
      if (row.kind === "group") return `g:${row.key}`;
      return `${row.mirror ? "pinned" : "thread"}:${row.thread.id}`;
    },
  });

  // Keep the open thread in view: the host's next/previous and ⌘N shortcuts
  // only see mounted rows, so the list must scroll the active one into place.
  const activeIndex = useMemo(
    () =>
      rows.findIndex(
        (row) =>
          row.kind === "thread" && !row.mirror && row.thread.id === activeThreadId,
      ),
    [rows, activeThreadId],
  );
  useEffect(() => {
    if (activeIndex < 0) return;
    virtualizer.scrollToIndex(activeIndex, { align: "auto" });
  }, [activeIndex, virtualizer]);

  const toggleGroup = useCallback(
    (key: string) => {
      setCollapsedGroups((previous) =>
        previous.includes(key)
          ? previous.filter((k) => k !== key)
          : [...previous, key],
      );
    },
    [setCollapsedGroups],
  );

  const toggleChildren = useCallback(
    (threadId: string) => {
      setCollapsedParents((previous) =>
        previous.includes(threadId)
          ? previous.filter((k) => k !== threadId)
          : [...previous, threadId],
      );
    },
    [setCollapsedParents],
  );

  // "Find" on a parent: open whatever hides the child's real row, scroll to it
  // and move focus there. The row is never duplicated; the child keeps its one
  // listing in its own group.
  const revealThread = useCallback(
    (threadId: string) => {
      const target = revealTargets({ threadId, visible, groupOf: groupKeyOf });
      if (!target) return;
      setCollapsedGroups((previous) =>
        previous.includes(target.groupKey)
          ? previous.filter((key) => key !== target.groupKey)
          : previous,
      );
      if (target.ancestorIds.length > 0) {
        setCollapsedParents((previous) =>
          previous.some((id) => target.ancestorIds.includes(id))
            ? previous.filter((id) => !target.ancestorIds.includes(id))
            : previous,
        );
      }
      pendingFocusId.current = threadId;
      setReveal((previous) => ({ id: threadId, nonce: (previous?.nonce ?? 0) + 1 }));
    },
    [visible, groupKeyOf, setCollapsedGroups, setCollapsedParents],
  );

  useEffect(() => {
    if (!revealId) return;
    const timer = window.setTimeout(() => setReveal(null), 2000);
    return () => window.clearTimeout(timer);
  }, [reveal, revealId]);

  useEffect(() => {
    const id = pendingFocusId.current;
    if (!id) return;
    const index = rows.findIndex(
      (row) => row.kind === "thread" && !row.mirror && row.thread.id === id,
    );
    if (index < 0) {
      pendingFocusId.current = null;
      return;
    }
    virtualizer.scrollToIndex(index, { align: "center" });
    // The row mounts after the virtualizer scrolls; give it a few frames.
    let frames = 0;
    let frame = 0;
    const focusRow = () => {
      const link = document.querySelector<HTMLElement>(
        `a[data-sidebar-thread-id="${CSS.escape(id)}"]`,
      );
      if (link) {
        link.focus();
        pendingFocusId.current = null;
        return;
      }
      if (++frames < 20) frame = requestAnimationFrame(focusRow);
      else pendingFocusId.current = null;
    };
    frame = requestAnimationFrame(focusRow);
    return () => cancelAnimationFrame(frame);
  }, [rows, reveal, virtualizer]);

  const moveSection = useCallback(
    (threadId: string, sectionId: string | null) => {
      void sdk.threads.update({ threadId, sectionId });
    },
    [sdk],
  );

  const markAllRead = useCallback(() => {
    const unread = visible.filter((thread) => thread.isUnread).slice(0, 500);
    void Promise.allSettled(
      unread.map((thread) => sdk.threads.markRead({ threadId: thread.id })),
    );
  }, [sdk, visible]);

  const createSection = useCallback(async () => {
    const name = newSectionName.trim();
    if (!name || creatingSection) return;
    setCreatingSection(true);
    setSectionError(null);
    try {
      await sdk.threadSections.create({ name });
      setNewSectionName("");
      setSectionDialogOpen(false);
      // Show the new section right away, so creating one from any grouping
      // lands somewhere visible instead of an empty promise.
      setGrouping("section");
    } catch (cause) {
      setSectionError(
        cause instanceof Error ? cause.message : "Could not create the section.",
      );
    } finally {
      setCreatingSection(false);
    }
  }, [newSectionName, creatingSection, sdk, setGrouping]);

  const display = useMemo(
    () => ({
      providerIcon: showProviderIcon,
      time: showTime,
      branch: showBranch,
      machine: showMachine,
      badges: showBadges,
    }),
    [showProviderIcon, showTime, showBranch, showMachine, showBadges],
  );

  const displayWithoutMachine = useMemo(() => ({ ...display, machine: false }), [display]);
  const archivedPages = sidebar.experimental_archived;
  const filtersActive = unreadOnly || prOnly || showArchived;
  const prStatusUnknown = (prOnly || grouping === "attention") && Boolean(pullRequestsError);

  return (
    <div className={cn("flex min-h-full flex-col", isCompactViewport && "text-base")}>
      <div
        ref={toolbarRef}
        className="sticky top-0 z-20 flex items-center gap-1 bg-background/95 px-1.5 pb-1 pt-1 backdrop-blur supports-[backdrop-filter]:bg-background/80"
      >
        <div className="relative min-w-0 flex-1">
          <Icon
            name="Search"
            className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-muted-foreground"
          />
          <input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Filter threads…"
            spellCheck={false}
            aria-label="Filter threads"
            className="h-7 w-full rounded-md border border-input bg-transparent pl-7 pr-2 text-xs text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          />
        </div>

        <DropdownMenu onOpenChange={(open) => { if (!open) setMenuPage(null); }}>
          <DropdownMenuTrigger
            title="View options"
            aria-label="View options"
            className="relative inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          >
            <Icon name="Filter" className="h-3.5 w-3.5" aria-hidden />
            {filtersActive ? (
              <span className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-foreground" />
            ) : null}
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" side="bottom" mobileTitle="View options" className={compactMenu ? undefined : "w-52"}>
            <ViewSubmenu compact={compactMenu} page={menuPage} setPage={setMenuPage} id="grouping" label="Grouping" current={GROUPINGS.find((option) => option.value === grouping)?.label}>
                {GROUPINGS.map((option) => (
                  <DropdownMenuItem key={option.value} role="menuitemradio" aria-checked={grouping === option.value} onSelect={() => setGrouping(option.value)}>
                    <Icon name={option.icon} className="size-3.5" aria-hidden />
                    {option.label}
                    {grouping === option.value && <Icon name="Check" className="ml-auto size-3.5" aria-hidden />}
                  </DropdownMenuItem>
                ))}
            </ViewSubmenu>
            <ViewSubmenu compact={compactMenu} page={menuPage} setPage={setMenuPage} id="ordering" label="Ordering" current={ORDERINGS.find((option) => option.value === ordering)?.label}>
                {ORDERINGS.map((option) => (
                  <DropdownMenuItem key={option.value} role="menuitemradio" aria-checked={ordering === option.value} onSelect={() => setOrdering(option.value)}>
                    <Icon name={option.icon} className="size-3.5" aria-hidden />
                    {option.label}
                    {ordering === option.value && <Icon name="Check" className="ml-auto size-3.5" aria-hidden />}
                  </DropdownMenuItem>
                ))}
            </ViewSubmenu>
            <ViewSubmenu compact={compactMenu} page={menuPage} setPage={setMenuPage} id="show" label="Show">
              <DropdownMenuCheckboxItem
                checked={showProviderIcon}
                onCheckedChange={(checked) => setShowProviderIcon(checked === true)}
                onSelect={(event) => event.preventDefault()}
              >
                Provider icons
              </DropdownMenuCheckboxItem>
              <DropdownMenuCheckboxItem
                checked={showTime}
                onCheckedChange={(checked) => setShowTime(checked === true)}
                onSelect={(event) => event.preventDefault()}
              >
                Relative time
              </DropdownMenuCheckboxItem>
              <DropdownMenuCheckboxItem
                checked={showBranch}
                onCheckedChange={(checked) => setShowBranch(checked === true)}
                onSelect={(event) => event.preventDefault()}
              >
                Branch
              </DropdownMenuCheckboxItem>
              <DropdownMenuCheckboxItem
                checked={showMachine}
                onCheckedChange={(checked) => setShowMachine(checked === true)}
                onSelect={(event) => event.preventDefault()}
              >
                Machine
              </DropdownMenuCheckboxItem>
              <DropdownMenuCheckboxItem
                checked={showBadges}
                onCheckedChange={(checked) => setShowBadges(checked === true)}
                onSelect={(event) => event.preventDefault()}
              >
                Badges (PR, …)
              </DropdownMenuCheckboxItem>
            </ViewSubmenu>
            {menuPage === null || !compactMenu ? (<>
              <DropdownMenuSeparator />
              <DropdownMenuLabel>Filters</DropdownMenuLabel>
              <DropdownMenuCheckboxItem
                checked={unreadOnly}
                onCheckedChange={(checked) => setUnreadOnly(checked === true)}
                onSelect={(event) => event.preventDefault()}
              >
                Unread only
              </DropdownMenuCheckboxItem>
              <DropdownMenuCheckboxItem
                checked={prOnly}
                onCheckedChange={(checked) => setPrOnly(checked === true)}
                onSelect={(event) => event.preventDefault()}
              >
                Has pull request
              </DropdownMenuCheckboxItem>
              <DropdownMenuCheckboxItem
                checked={showArchived}
                onCheckedChange={(checked) => setShowArchived(checked === true)}
                onSelect={(event) => event.preventDefault()}
              >
                Archived
              </DropdownMenuCheckboxItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                onSelect={() => {
                  setNewSectionName("");
                  setSectionError(null);
                  setSectionDialogOpen(true);
                }}
              >
                <Icon name="FolderPlus" className="h-3.5 w-3.5" />
                New section…
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={markAllRead}>
                <Icon name="CircleCheck" className="h-3.5 w-3.5" />
                Mark All as Read
              </DropdownMenuItem>
            </>) : null}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      <div className="px-1.5">
        {prStatusUnknown ? (
          <p className="px-2 pt-1 text-[11px] text-muted-foreground">
            Pull request status is unavailable, so Attention grouping may be
            incomplete.
          </p>
        ) : null}

        {sidebar.status === "loading" && visible.length === 0 ? (
          <p className="px-2 py-6 text-center text-xs text-muted-foreground">
            Loading threads…
          </p>
        ) : sidebar.status === "error" ? (
          <p className="px-2 py-6 text-center text-xs text-muted-foreground">
            Threads could not load.
          </p>
        ) : rows.length === 0 ? (
          <p className="px-2 py-6 text-center text-xs text-muted-foreground">
            {query || unreadOnly || prOnly
              ? "No threads match the filters."
              : "No active threads."}
          </p>
        ) : (
          <div
            className="relative w-full"
            style={{ height: virtualizer.getTotalSize() }}
          >
            {virtualizer.getVirtualItems().map((item) => {
              const row = rows[item.index];
              const environmentId = row.kind === "thread" ? row.thread.environment?.id : null;
              const pr = environmentId ? pullRequests?.[environmentId] : undefined;
              const pullRequest = pr?.outcome === "available" ? pr.pullRequest : null;
              const relations =
                row.kind === "thread"
                  ? hierarchyForRow(hierarchy, row.thread.id, row.mirror)
                  : null;
              return (
                <div
                  key={item.key}
                  data-index={item.index}
                  ref={virtualizer.measureElement}
                  className={cn("absolute left-0 top-0 w-full", row.kind === "group" && item.index > 0 && "pt-3")}
                  style={{
                    transform: `translateY(${item.start - virtualizer.options.scrollMargin}px)`,
                  }}
                >
                  {row.kind === "group" ? (
                    <GroupHeader
                      title={row.title}
                      threads={row.threads}
                      collapsed={row.collapsed}
                      pinnedMirror={row.pinnedMirror}
                      draftIds={draftIds}
                      compose={row.compose}
                      onToggle={() => toggleGroup(row.key)}
                    />
                  ) : (
                    <ThreadRow
                      thread={row.thread}
                      provider={
                        providerById.get(row.thread.providerId) ?? null
                      }
                      projectName={
                        grouping === "project" && !row.mirror
                          ? null
                          : projects.get(row.thread.projectId) ?? null
                      }
                      attentionGrouped={grouping === "attention" && !row.mirror}
                      prDraft={showBadges && pullRequest?.state === "draft"}
                      prReason={pullRequest && (showBadges || grouping === "attention")
                        ? PR_REASONS.get(pullRequest.attention) ?? null
                        : null}
                      sectionName={
                        row.thread.sectionId
                          ? (sectionNames.get(row.thread.sectionId) ?? null)
                          : null
                      }
                      depth={row.depth}
                      active={row.thread.id === activeThreadId}
                      nowMs={nowMs}
                      display={grouping === "machine" && !row.mirror ? displayWithoutMachine : display}
                      childThreads={row.childThreads}
                      childrenCollapsed={row.childrenCollapsed}
                      childrenHaveDrafts={row.childrenHaveDrafts}
                      sections={sidebar.sections}
                      mirror={row.mirror}
                      parentLink={relations?.parent ?? null}
                      remoteChildren={relations?.remoteChildren ?? NO_CHILDREN}
                      revealed={!row.mirror && row.thread.id === revealId}
                      onNavigate={onNavigate}
                      onToggleChildren={toggleChildren}
                      onMoveSection={moveSection}
                      onRevealThread={revealThread}
                    />
                  )}
                </div>
              );
            })}
          </div>
        )}

        {archivedPages?.status === "ready" && archivedPages.hasNextPage ? (
          <button
            type="button"
            onClick={() => void archivedPages.fetchNextPage()}
            disabled={archivedPages.isFetchingNextPage}
            className="mx-auto mt-1 block rounded-md px-2 py-1 text-xs text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-50"
          >
            {archivedPages.isFetchingNextPage ? "Loading…" : "Show more"}
          </button>
        ) : null}
      </div>

      <Dialog open={sectionDialogOpen} onOpenChange={setSectionDialogOpen}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>New section</DialogTitle>
          </DialogHeader>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void createSection();
            }}
            className="flex flex-col gap-3"
          >
            <input
              autoFocus
              value={newSectionName}
              onChange={(event) => setNewSectionName(event.target.value)}
              placeholder="Section name"
              aria-label="Section name"
              spellCheck={false}
              className="h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            />
            {sectionError ? (
              <p className="text-xs text-destructive">{sectionError}</p>
            ) : null}
            <DialogFooter>
              <Button
                type="button"
                variant="ghost"
                onClick={() => setSectionDialogOpen(false)}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={!newSectionName.trim() || creatingSection}
              >
                {creatingSection ? "Creating…" : "Create"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function ViewSubmenu({ compact, page, setPage, id, label, current, children }: {
  compact: boolean;
  page: MenuPage | null;
  setPage: (page: MenuPage | null) => void;
  id: MenuPage;
  label: string;
  current?: string;
  children: ReactNode;
}) {
  const text = <><span>{label}</span>{current && <span className="ml-auto text-muted-foreground">{current}</span>}</>;
  if (compact) {
    if (page === id) return (<>
      <DropdownMenuItem onSelect={(event) => { event.preventDefault(); setPage(null); }}>
        <Icon name="ChevronLeft" className="size-3.5" aria-hidden />
        Back
      </DropdownMenuItem>
      <DropdownMenuLabel>{label}</DropdownMenuLabel>
      {children}
    </>);
    if (page !== null) return null;
    return (
      <DropdownMenuItem onSelect={(event) => { event.preventDefault(); setPage(id); }}>
        {text}<Icon name="ChevronRight" className={cn("size-3.5", !current && "ml-auto")} aria-hidden />
      </DropdownMenuItem>
    );
  }
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger className={cn(current && "[&>svg:last-child]:ml-0")}>{text}</DropdownMenuSubTrigger>
      <DropdownMenuPortal>
        <DropdownMenuSubContent className="w-44" sideOffset={4}>{children}</DropdownMenuSubContent>
      </DropdownMenuPortal>
    </DropdownMenuSub>
  );
}

function GroupHeader({
  title,
  threads,
  collapsed,
  pinnedMirror,
  draftIds,
  compose,
  onToggle,
}: {
  title: string;
  threads: PluginSidebarThread[];
  collapsed: boolean;
  pinnedMirror: boolean;
  draftIds: ReadonlySet<string>;
  compose: (() => void) | null;
  onToggle: () => void;
}) {
  // Roll up the whole group, nested threads included: activity that only lives
  // in a child must still light up the header.
  const status = resolveThreadStatus({
    thread: null,
    hiddenThreads: collapsed ? threads : [],
    hasUnsubmittedDraft: threads.some((thread) => draftIds.has(thread.id)),
    rowStatus: null,
  });
  const unread = threads.some((thread) => thread.isUnread);

  return (
    <div className="group/header flex w-full items-center gap-1 rounded-sm px-1.5 py-1 text-xs font-medium text-muted-foreground hover:bg-accent hover:text-foreground">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={!collapsed}
        title={collapsed ? `Expand ${title}` : `Collapse ${title}`}
        className="flex min-w-0 flex-1 items-center gap-1 text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
      >
        <Icon
          name={collapsed ? "ChevronRight" : "ChevronDown"}
          className="h-3 w-3 shrink-0"
        />
        {pinnedMirror ? (
          <Icon name="Pin" aria-hidden className="h-3 w-3 shrink-0" />
        ) : null}
        <span className="min-w-0 truncate">{title}</span>
        <span className="shrink-0 opacity-60">{threads.length}</span>
        {unread ? (
          <span
            className="h-1.5 w-1.5 shrink-0 rounded-full bg-foreground"
            aria-hidden
          />
        ) : null}
        <ThreadStatusGlyph
          indicator={status.indicator}
          rowStatus={status.rowStatus}
          size="compact"
        />
      </button>
      {compose ? (
        <button
          type="button"
          aria-label={`New thread in ${title}`}
          title={`New thread in ${title}`}
          onClick={(event) => {
            event.stopPropagation();
            compose();
          }}
          className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-sm text-muted-foreground opacity-0 hover:bg-accent hover:text-foreground focus-visible:opacity-100 group-hover/header:opacity-100"
        >
          <Icon name="Plus" className="h-3 w-3" />
        </button>
      ) : null}
    </div>
  );
}
