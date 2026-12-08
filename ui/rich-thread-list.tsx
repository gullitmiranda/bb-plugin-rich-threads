import { useEffect, useMemo, useState } from "react";
import {
  experimental_resolveThreadStatus as resolveThreadStatus,
  experimental_ThreadStatusGlyph as ThreadStatusGlyph,
  experimental_usePluginId,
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
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useLocalState } from "@/lib/persistent-state";
import { startOfDay } from "@/lib/relative-time";
import { ThreadRow } from "./thread-row";

type Grouping = "updated" | "project" | "section" | "machine" | "attention";
type Ordering = "updated" | "status";

const GROUPINGS: { value: Grouping; label: string; icon: string }[] = [
  { value: "updated", label: "Updated", icon: "Clock" },
  { value: "attention", label: "Attention", icon: "Target" },
  { value: "project", label: "Project", icon: "Folder" },
  { value: "section", label: "Section", icon: "ListTodo" },
  { value: "machine", label: "Machine", icon: "Laptop" },
];

/**
 * Attention buckets, in display order. "Needs you" is work blocked on the
 * user; "Waiting" is parked on someone else (a reviewer, CI, the merge
 * queue); "Working" is running right now; everything else is idle.
 */
const ATTENTION_BUCKETS: { key: string; title: string }[] = [
  { key: "needs-you", title: "Needs you" },
  { key: "waiting", title: "Waiting" },
  { key: "working", title: "Working" },
  { key: "idle", title: "Idle" },
];

/** PR attention values that are blocked on the user. */
const PR_NEEDS_ACTION = new Set([
  "changes_requested",
  "checks_failed",
  "conflicts",
  "ready_to_merge",
]);

/** PR attention values parked on a third party. */
const PR_WAITING = new Set([
  "review_requested",
  "checks_pending",
  "queued",
  "blocked",
]);

const ORDERINGS: { value: Ordering; label: string; icon: string }[] = [
  { value: "updated", label: "Updated", icon: "Clock" },
  { value: "status", label: "Status", icon: "Play" },
];

type Row =
  | { kind: "group"; key: string; title: string; threads: PluginSidebarThread[]; compose: (() => void) | null }
  | {
      kind: "thread";
      thread: PluginSidebarThread;
      depth: number;
      childThreads: readonly PluginSidebarThread[];
      childrenCollapsed: boolean;
      childrenHaveDrafts: boolean;
    };

// The part of the bundled GitHub PR Status plugin's contract this list reads
// (see bb's plugin reference "Pull requests on a row").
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
            attention: z.string(),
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

/** The attention bucket a thread belongs to, given its pull request state. */
function attentionBucketOf(
  thread: PluginSidebarThread,
  prAttention: string | null,
): string {
  // Running work outranks everything: a busy thread is not parked.
  if (isBusy(thread)) return "working";
  if (thread.hasPendingInteraction) return "needs-you";
  if (prAttention && PR_NEEDS_ACTION.has(prAttention)) return "needs-you";
  if (prAttention && PR_WAITING.has(prAttention)) return "waiting";
  return "idle";
}

/** Most recent attention first. */
function byUpdated(a: PluginSidebarThread, b: PluginSidebarThread): number {
  return b.latestAttentionAt - a.latestAttentionAt;
}

/** Busy threads first, then most recent attention first. */
function byStatus(a: PluginSidebarThread, b: PluginSidebarThread): number {
  const busy = Number(isBusy(b)) - Number(isBusy(a));
  if (busy !== 0) return busy;
  return b.latestAttentionAt - a.latestAttentionAt;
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

const TIME_BUCKETS: { key: string; title: string; within: (ms: number) => boolean }[] = [
  { key: "today", title: "Today", within: (ms) => ms >= startOfDayMs() },
  { key: "week", title: "Last 7 days", within: (ms) => ms >= startOfDayMs() - 6 * 86_400_000 },
  { key: "month", title: "Last 30 days", within: (ms) => ms >= startOfDayMs() - 29 * 86_400_000 },
  { key: "older", title: "Older", within: () => true },
];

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

export function RichThreadList({
  activeThreadId,
  isCompactViewport,
  onNavigate,
  experimental_scrollElement,
}: PluginThreadListProps) {
  const pluginId = experimental_usePluginId();
  const navigate = useBbNavigate();
  const sdk = useSdk();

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
  const [modHeld, setModHeld] = useState(false);
  const [sectionDialogOpen, setSectionDialogOpen] = useState(false);
  const [newSectionName, setNewSectionName] = useState("");
  const [creatingSection, setCreatingSection] = useState(false);

  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  // Track the app command modifier so rows can show their jump-shortcut pill
  // the moment it is held, the way bb's own list does.
  useEffect(() => {
    const isModifier = (key: string) => key === "Meta" || key === "Control";
    const onKeyDown = (event: KeyboardEvent) => {
      if (isModifier(event.key)) setModHeld(true);
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (isModifier(event.key)) setModHeld(false);
    };
    const onBlur = () => setModHeld(false);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
    };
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

  const threads = useMemo(
    () => sidebar.threads.filter((thread) => !thread.isHidden),
    [sidebar.threads],
  );

  const query = search.trim().toLowerCase();

  // Pull requests back both the "Has pull request" filter and Attention
  // grouping. The plugin answers from what it already has, and one batched
  // request per machine refreshes stale rows in the background.
  const needsPullRequests = prOnly || grouping === "attention";
  const environmentIds = useMemo(() => {
    const ids = new Set<string>();
    for (const thread of threads) {
      const id = thread.environment?.id;
      if (id) ids.add(id);
    }
    // The keyed read accepts at most 200 keys per call.
    return [...ids].slice(0, 200);
  }, [threads]);
  const { data: pullRequests } = experimental_useRpcKeyedQuery({
    pluginId: "bb--github-pr-status",
    contract: githubPrStatus,
    method: "pullRequests",
    keys: needsPullRequests ? environmentIds : [],
  });
  const prAttentionOf = (thread: PluginSidebarThread): string | null => {
    const id = thread.environment?.id;
    if (!id) return null;
    const row = pullRequests?.[id];
    return row?.outcome === "available" ? row.pullRequest.attention : null;
  };
  const hasPullRequest = (thread: PluginSidebarThread): boolean => {
    const id = thread.environment?.id;
    if (!id) return false;
    return pullRequests?.[id]?.outcome === "available";
  };

  const visible = useMemo(
    () =>
      threads.filter((thread) => {
        if (unreadOnly && !thread.isUnread) return false;
        if (prOnly && !hasPullRequest(thread)) return false;
        return matchesSearch(
          thread,
          projects.get(thread.projectId) ?? null,
          query,
        );
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [threads, unreadOnly, prOnly, pullRequests, query, projects],
  );

  const draftIds = useSidebarThreadDraftIds();

  const byOrder = ordering === "status" ? byStatus : byUpdated;

  const rows = useMemo<Row[]>(() => {
    if (sidebar.status !== "ready" && visible.length === 0) return [];

    const byId = new Map(visible.map((thread) => [thread.id, thread]));
    const childrenOf = new Map<string, PluginSidebarThread[]>();
    const roots: PluginSidebarThread[] = [];
    const depthOf = (thread: PluginSidebarThread): number => {
      let depth = 0;
      let parent = thread.parentThreadId;
      while (parent && byId.has(parent)) {
        depth += 1;
        parent = byId.get(parent)!.parentThreadId;
      }
      return depth;
    };
    for (const thread of visible) {
      const parent = thread.parentThreadId;
      if (parent && byId.has(parent)) {
        const list = childrenOf.get(parent);
        if (list) list.push(thread);
        else childrenOf.set(parent, [thread]);
      } else {
        roots.push(thread);
      }
    }

    // The open thread's ancestors: groups and parents that contain the active
    // thread stay revealed in this window even when marked collapsed.
    const activeAncestors = new Set<string>();
    if (activeThreadId) {
      let parent = byId.get(activeThreadId)?.parentThreadId ?? null;
      while (parent && byId.has(parent)) {
        activeAncestors.add(parent);
        parent = byId.get(parent)!.parentThreadId;
      }
    }
    const containsActive = (thread: PluginSidebarThread): boolean =>
      thread.id === activeThreadId || activeAncestors.has(thread.id);

    const pinned = roots.filter((t) => t.isPinned);
    // Section and Attention are filing/state views: a pinned thread stays in
    // its own bucket instead of being pulled up into Pinned, so one thread can
    // be pinned and filed (or pinned and parked) at once. Its row draws a pin
    // glyph.
    const keepPinnedInGroups = grouping === "section" || grouping === "attention";
    const unpinned = keepPinnedInGroups
      ? roots
      : roots.filter((t) => !t.isPinned);

    type Group = { key: string; title: string; threads: PluginSidebarThread[]; compose: (() => void) | null };
    const groups: Group[] = [];

    const groupKeyFor = (
      thread: PluginSidebarThread,
    ): { key: string; title: string; compose: (() => void) | null } => {
      if (grouping === "project") {
        const name = projects.get(thread.projectId) ?? "Project";
        return {
          key: `project:${thread.projectId}`,
          title: name,
          compose: () => navigate.toCompose({ projectId: thread.projectId }),
        };
      }
      if (grouping === "section") {
        const section = sidebar.sections.find((s) => s.id === thread.sectionId);
        return {
          key: `section:${thread.sectionId ?? "none"}`,
          title: section?.name ?? "Threads",
          compose: section
            ? () =>
                navigate.toCompose({
                  placement: { sectionId: section.id, pinned: false },
                })
            : null,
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
        const bucket = attentionBucketOf(thread, prAttentionOf(thread));
        const meta = ATTENTION_BUCKETS.find((b) => b.key === bucket)!;
        return { key: `attention:${bucket}`, title: meta.title, compose: null };
      }
      const bucket = TIME_BUCKETS.find((b) =>
        b.within(thread.latestAttentionAt),
      )!;
      return { key: `time:${bucket.key}`, title: bucket.title, compose: null };
    };

    if (grouping === "section") {
      for (const section of sidebar.sections) {
        groups.push({
          key: `section:${section.id}`,
          title: section.name,
          threads: [],
          compose: () =>
            navigate.toCompose({
              placement: { sectionId: section.id, pinned: false },
            }),
        });
      }
    }
    const groupIndex = new Map(groups.map((g, i) => [g.key, i]));

    const pushThread = (thread: PluginSidebarThread) => {
      const group = groupKeyFor(thread);
      let index = groupIndex.get(group.key);
      if (index === undefined) {
        index = groups.length;
        groupIndex.set(group.key, index);
        groups.push({ ...group, threads: [] });
      }
      groups[index].threads.push(thread);
    };

    for (const thread of unpinned) pushThread(thread);

    // Order groups: time buckets and attention buckets are fixed; other
    // groupings follow their most recent thread's attention.
    if (grouping === "updated") {
      groups.sort(
        (a, b) =>
          TIME_BUCKETS.findIndex((bucket) => `time:${bucket.key}` === a.key) -
          TIME_BUCKETS.findIndex((bucket) => `time:${bucket.key}` === b.key),
      );
    } else if (grouping === "attention") {
      groups.sort(
        (a, b) =>
          ATTENTION_BUCKETS.findIndex((bucket) => `attention:${bucket.key}` === a.key) -
          ATTENTION_BUCKETS.findIndex((bucket) => `attention:${bucket.key}` === b.key),
      );
    } else {
      groups.sort((a, b) => {
        const aTime = Math.max(...a.threads.map((t) => t.latestAttentionAt), 0);
        const bTime = Math.max(...b.threads.map((t) => t.latestAttentionAt), 0);
        return bTime - aTime;
      });
    }

    const rows: Row[] = [];
    const appendGroup = (group: Group) => {
      const { key, title, compose } = group;
      const collapsed =
        collapsedGroups.includes(key) &&
        !group.threads.some(containsActive);
      rows.push({ kind: "group", key, title, threads: group.threads, compose });
      if (collapsed) return;
      const sorted = [...group.threads].sort(byOrder);
      const appendThread = (thread: PluginSidebarThread) => {
        const childThreads = (childrenOf.get(thread.id) ?? []).sort(byOrder);
        const childrenCollapsed =
          childThreads.length > 0 &&
          collapsedParents.includes(thread.id) &&
          !childThreads.some(containsActive) &&
          thread.id !== activeThreadId;
        rows.push({
          kind: "thread",
          thread,
          depth: depthOf(thread),
          childThreads,
          childrenCollapsed,
          childrenHaveDrafts: childThreads.some((child) => draftIds.has(child.id)),
        });
        if (childrenCollapsed) return;
        for (const child of childThreads) appendThread(child);
      };
      for (const thread of sorted) appendThread(thread);
    };

    if (pinned.length > 0 && !keepPinnedInGroups) {
      appendGroup({
        key: "pinned",
        title: "Pinned",
        compose: () => navigate.toCompose({ placement: { sectionId: null, pinned: true } }),
        threads: [...pinned].sort((a, b) => {
          const ka = a.pinSortKey ?? String(a.pinnedAt ?? 0);
          const kb = b.pinSortKey ?? String(b.pinnedAt ?? 0);
          return ka < kb ? -1 : ka > kb ? 1 : 0;
        }),
      });
    }
    for (const group of groups) {
      if (group.threads.length === 0) continue;
      appendGroup(group);
    }
    return rows;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sidebar.status, sidebar.sections, visible, grouping, projects, collapsedGroups, collapsedParents, draftIds, byOrder, navigate, activeThreadId, pullRequests]);

  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => experimental_scrollElement,
    estimateSize: (index) => (rows[index]?.kind === "group" ? 28 : 46),
    overscan: 10,
    getItemKey: (index) => {
      const row = rows[index];
      return row.kind === "group" ? `g:${row.key}` : `t:${row.thread.id}`;
    },
  });

  const toggleGroup = (key: string) => {
    setCollapsedGroups((previous) =>
      previous.includes(key)
        ? previous.filter((k) => k !== key)
        : [...previous, key],
    );
  };

  const toggleChildren = (threadId: string) => {
    setCollapsedParents((previous) =>
      previous.includes(threadId)
        ? previous.filter((k) => k !== threadId)
        : [...previous, threadId],
    );
  };

  const moveSection = (threadId: string, sectionId: string | null) => {
    void sdk.threads.update({ threadId, sectionId });
  };

  async function createSection() {
    const name = newSectionName.trim();
    if (!name || creatingSection) return;
    setCreatingSection(true);
    try {
      await sdk.threadSections.create({ name });
      setNewSectionName("");
      setSectionDialogOpen(false);
      // Show the new section right away, so creating one from any grouping
      // lands somewhere visible instead of an empty promise.
      setGrouping("section");
    } catch {
      // Leave the dialog open so the name can be retried.
    } finally {
      setCreatingSection(false);
    }
  }

  const markAllRead = () => {
    void Promise.all(
      visible
        .filter((thread) => thread.isUnread)
        .slice(0, 500)
        .map((thread) => sdk.threads.markRead({ threadId: thread.id })),
    );
  };

  const archivedPages = sidebar.experimental_archived;
  const filtersActive = unreadOnly || prOnly || showArchived;

  return (
    <TooltipProvider delayDuration={300}>
      <div className={cn("flex min-h-full flex-col", isCompactViewport && "text-base")}>
        <div className="sticky top-0 z-10 flex items-center gap-1 bg-background/95 px-1.5 pb-1 pt-1 backdrop-blur supports-[backdrop-filter]:bg-background/80">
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

          <DropdownMenu>
            <Tooltip>
              <DropdownMenuTrigger
                aria-label="View options"
                className="relative inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              >
                <Icon name="SlidersHorizontal" className="h-3.5 w-3.5" />
                {filtersActive ? (
                  <span className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-foreground" />
                ) : null}
              </DropdownMenuTrigger>
              <TooltipContent>View options</TooltipContent>
            </Tooltip>
            <DropdownMenuContent align="end" side="bottom" className="w-52">
              <DropdownMenuLabel>Grouping</DropdownMenuLabel>
              {GROUPINGS.map((option) => (
                <DropdownMenuItem
                  key={option.value}
                  onSelect={() => setGrouping(option.value)}
                >
                  <Icon name={option.icon} className="h-3.5 w-3.5" />
                  {option.label}
                  {grouping === option.value ? (
                    <Icon name="Check" className="ml-auto h-3.5 w-3.5" />
                  ) : null}
                </DropdownMenuItem>
              ))}

              <DropdownMenuSeparator />
              <DropdownMenuLabel>Ordering</DropdownMenuLabel>
              {ORDERINGS.map((option) => (
                <DropdownMenuItem
                  key={option.value}
                  onSelect={() => setOrdering(option.value)}
                >
                  <Icon name={option.icon} className="h-3.5 w-3.5" />
                  {option.label}
                  {ordering === option.value ? (
                    <Icon name="Check" className="ml-auto h-3.5 w-3.5" />
                  ) : null}
                </DropdownMenuItem>
              ))}

              <DropdownMenuSeparator />
              <DropdownMenuLabel>Show</DropdownMenuLabel>
              <DropdownMenuCheckboxItem
                checked={showProviderIcon}
                onCheckedChange={(checked) =>
                  setShowProviderIcon(checked === true)
                }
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
                  setSectionDialogOpen(true);
                }}
              >
                <Icon name="FolderPlus" className="h-3.5 w-3.5" />
                New section…
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={markAllRead}>
                <Icon name="CircleCheck" className="h-3.5 w-3.5" />
                Mark All as Read
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>

        <div className="px-1.5">          {sidebar.status === "loading" && visible.length === 0 ? (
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
                return (
                  <div
                    key={item.key}
                    data-index={item.index}
                    ref={virtualizer.measureElement}
                    className="absolute left-0 top-0 w-full"
                    style={{ transform: `translateY(${item.start}px)` }}
                  >
                    {row.kind === "group" ? (
                      <GroupHeader
                        title={row.title}
                        threads={row.threads}
                        collapsed={collapsedGroups.includes(row.key)}
                        draftIds={draftIds}
                        compose={row.compose}
                        onToggle={() => toggleGroup(row.key)}
                      />
                    ) : (
                      <ThreadRow
                        thread={row.thread}
                        projectName={projects.get(row.thread.projectId) ?? null}
                        depth={row.depth}
                        active={row.thread.id === activeThreadId}
                        nowMs={nowMs}
                        modHeld={modHeld}
                        showPinIndicator={
                          (grouping === "section" ||
                            grouping === "attention") &&
                          row.thread.isPinned
                        }
                        display={{
                          providerIcon: showProviderIcon,
                          time: showTime,
                          branch: showBranch,
                          machine: showMachine,
                          badges: showBadges,
                        }}
                        childThreads={row.childThreads}
                        childrenCollapsed={row.childrenCollapsed}
                        childrenHaveDrafts={row.childrenHaveDrafts}
                        sections={sidebar.sections}
                        onNavigate={onNavigate}
                        onToggleChildren={toggleChildren}
                        onMoveSection={moveSection}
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
    </TooltipProvider>
  );
}

function GroupHeader({
  title,
  threads,
  collapsed,
  draftIds,
  compose,
  onToggle,
}: {
  title: string;
  threads: PluginSidebarThread[];
  collapsed: boolean;
  draftIds: ReadonlySet<string>;
  compose: (() => void) | null;
  onToggle: () => void;
}) {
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
        className="flex min-w-0 flex-1 items-center gap-1 text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
      >
        <Icon
          name={collapsed ? "ChevronRight" : "ChevronDown"}
          className="h-3 w-3 shrink-0"
        />
        <span className="shrink-0">{title}</span>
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
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              aria-label={`New thread in ${title}`}
              onClick={(event) => {
                event.stopPropagation();
                compose();
              }}
              className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-sm text-muted-foreground opacity-0 hover:bg-accent hover:text-foreground focus-visible:opacity-100 group-hover/header:opacity-100"
            >
              <Icon name="Plus" className="h-3 w-3" />
            </button>
          </TooltipTrigger>
          <TooltipContent>New thread in {title}</TooltipContent>
        </Tooltip>
      ) : null}
    </div>
  );
}
