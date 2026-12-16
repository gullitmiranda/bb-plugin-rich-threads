import { memo, useEffect, useRef, useState } from "react";
import type { ComponentProps } from "react";
import {
  ThreadTitle,
  experimental_ProviderIcon as ProviderIcon,
  experimental_ThreadActionsContextMenu as ThreadActionsContextMenu,
  experimental_ThreadActionsMenu as ThreadActionsMenu,
  experimental_ThreadRowMetadata as ThreadRowMetadata,
  experimental_ThreadStatusGlyph as ThreadStatusGlyph,
  experimental_resolveThreadStatus as resolveThreadStatus,
  experimental_useSidebarThreadSplit,
  useSdk,
  useSidebarThreadDraft,
  useSidebarThreadRowStatus,
  useSidebarThreadShortcut,
} from "@get-bb/plugin-sdk/app";
import type {
  PluginSidebarThread,
  PluginThreadActionsInlineItem,
} from "@get-bb/plugin-sdk/app";
import { Icon } from "@/components/ui/icon";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import {
  pluralChildren,
  type ParentLink,
  type RemoteChild,
} from "@/lib/thread-hierarchy";
import { formatRelativeTime } from "@/lib/relative-time";

const QUICK_ACTION =
  "inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring";

/** The provider record `experimental_ProviderIcon` reads. */
export type ProviderRecord = ComponentProps<typeof ProviderIcon>["provider"];

/** What the row draws; the list owns the preferences. */
export interface RowDisplayPrefs {
  providerIcon: boolean;
  time: boolean;
  branch: boolean;
  machine: boolean;
  badges: boolean;
}

export interface ThreadRowProps {
  thread: PluginSidebarThread;
  /** Resolved provider record, so the provider's own logo shows. */
  provider: ProviderRecord | null;
  /** Project display name, or null when unknown. */
  projectName: string | null;
  /** Section display name, or null when the thread is unsectioned. */
  sectionName: string | null;
  /** A compact explanation of the PR state, when it matters to the row. */
  prReason: string | null;
  prDraft: boolean;
  attentionGrouped: boolean;
  /** Indent level: 0 for roots, 1+ for nested children. */
  depth: number;
  active: boolean;
  nowMs: number;
  display: RowDisplayPrefs;
  /** Visible child threads, sorted for display (empty when none). */
  childThreads: readonly PluginSidebarThread[];
  /** Whether this parent's children are collapsed. */
  childrenCollapsed: boolean;
  /** Whether any hidden child holds an unsent composer draft. */
  childrenHaveDrafts: boolean;
  /** Sections available for the move-to-section action (empty hides it). */
  sections: readonly { id: string; name: string }[];
  /**
   * True for the copy of a pinned thread in the Pinned group at the top of the
   * list. That copy is a shortcut, not the thread's home: it carries no
   * keyboard-shortcut attributes and no split gesture, so the real row stays
   * the single navigation target for that thread.
   */
  mirror: boolean;
  /**
   * The parent of a child listed apart from it, when that parent is known.
   * Null when the child is nested under it, the parent is unknown, or this is
   * the Pinned copy.
   */
  parentLink: ParentLink | null;
  /** Direct children listed in other groups, in display order. */
  remoteChildren: readonly RemoteChild[];
  /** Briefly marks the row a "find the child" action just scrolled to. */
  revealed: boolean;
  onNavigate: () => void;
  onToggleChildren: (threadId: string) => void;
  onMoveSection: (threadId: string, sectionId: string | null) => void;
  /** Scroll to and focus a thread's real row. */
  onRevealThread: (threadId: string) => void;
}

function ThreadRowImpl({
  thread,
  provider,
  projectName,
  sectionName,
  prReason,
  prDraft,
  attentionGrouped,
  depth,
  active,
  nowMs,
  display,
  childThreads,
  childrenCollapsed,
  childrenHaveDrafts,
  sections,
  mirror,
  parentLink,
  remoteChildren,
  revealed,
  onNavigate,
  onToggleChildren,
  onMoveSection,
  onRevealThread,
}: ThreadRowProps) {
  const sdk = useSdk();
  const { splitProps } = experimental_useSidebarThreadSplit(thread.id);
  const draft = useSidebarThreadDraft(thread.id);
  const rowStatus = useSidebarThreadRowStatus(thread.id);
  // The host returns null while the app command modifier is not held, so the
  // pill needs no modifier tracking of its own.
  const shortcut = useSidebarThreadShortcut(thread.id);
  const hiddenChildren = childrenCollapsed ? childThreads : [];
  const status = resolveThreadStatus({
    thread,
    hiddenThreads: hiddenChildren,
    // The row's own draft gets its own mark; preserve the rollup of hidden drafts.
    hasUnsubmittedDraft: childrenCollapsed && childrenHaveDrafts,
    rowStatus,
  });

  const [editing, setEditing] = useState(false);
  const [titleDraft, setTitleDraft] = useState("");
  const finishing = useRef(false);
  // Set when a menu choice moves focus to another row, so closing the menu
  // does not hand focus back to this row's trigger.
  const revealing = useRef(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  // The raw title keeps `@thread:`/`@project:` mentions; `displayTitle` has
  // them already resolved, so editing from it would flatten them on save.
  const rawTitle = thread.title ?? thread.displayTitle;

  useEffect(() => {
    if (!editing) setTitleDraft(rawTitle);
  }, [rawTitle, editing]);

  function startRename() {
    finishing.current = false;
    setTitleDraft(rawTitle);
    setEditing(true);
    requestAnimationFrame(() => inputRef.current?.select());
  }

  /** Commit once, whichever of Enter, blur or Escape arrives first. */
  function finishRename(commit: boolean) {
    if (finishing.current) return;
    finishing.current = true;
    const next = titleDraft.trim();
    setEditing(false);
    if (commit && next && next !== rawTitle) {
      void sdk.threads.update({ threadId: thread.id, title: next });
    }
  }

  const branch = thread.environment?.branchName ?? null;
  const isWorktree = thread.environment?.isWorktree === true;
  const hostName = thread.host?.name ?? null;
  const hasChildren = childThreads.length > 0;
  const secondary =
    (mirror && sectionName) ||
    (display.branch && branch) ||
    (display.machine && hostName) ||
    null;
  const showWorktree = Boolean(branch && secondary === branch && isWorktree);
  const context = [projectName, showWorktree ? `${secondary} (worktree)` : secondary]
    .filter(Boolean).join(" · ");
  const metadata = [context, prReason].filter(Boolean).join(" · ");
  const showPrStatus = Boolean(
    !thread.isArchived && prReason && !status.rowStatus &&
    status.indicator === "none",
  );
  const relations = [
    parentLink && `Child of ${parentLink.title}`,
    remoteChildren.length > 0 &&
      `${pluralChildren(remoteChildren.length)} in other groups`,
  ].filter(Boolean).join(". ");
  const flags = [
    !mirror && thread.isPinned && "Pinned",
    draft.hasUnsubmittedDraft && "Unsent message draft",
    prDraft && "Draft pull request",
    thread.isArchived ? "Archived" : status.label ?? (!prReason && "Idle"),
  ].filter(Boolean).join(" · ");
  const sectionActions: PluginThreadActionsInlineItem[] = sections.length ? [{
    key: "rich-threads/move-section",
    group: "rich-threads",
    action: {
      label: "Move to section",
      icon: "MoveTo",
      choices: {
        items: [
          { id: "no-section", label: "No section", selected: !thread.sectionId },
          ...sections.map((section) => ({
            id: section.id,
            label: section.name,
            selected: thread.sectionId === section.id,
          })),
        ],
      },
      run: ({ value }) => {
        if (value === undefined) return;
        const sectionId = value === "no-section" ? null : value;
        if (sectionId !== thread.sectionId) onMoveSection(thread.id, sectionId);
      },
    },
  }] : [];

  const row = editing ? (
    <div className="flex min-w-0 items-center gap-1.5 px-2 py-1.5">
      <input
        ref={inputRef}
        value={titleDraft}
        autoFocus
        spellCheck={false}
        aria-label="Thread title"
        className="h-6 w-full min-w-0 rounded-sm border border-input bg-transparent px-1.5 text-sm text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        onChange={(event) => setTitleDraft(event.target.value)}
        onBlur={() => finishRename(true)}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            finishRename(true);
          }
          if (event.key === "Escape") {
            event.preventDefault();
            finishRename(false);
          }
        }}
      />
    </div>
  ) : (
    <div
      className={cn(
        "group/row relative flex min-w-0 flex-col gap-0.5 rounded-md px-2 py-1.5",
        "hover:bg-accent",
        active && "bg-accent",
        revealed && "ring-1 ring-ring",
        depth > 0 && "border-l border-border",
      )}
      style={depth > 0 ? { marginLeft: depth * 16 } : undefined}
    >
      {/*
        The link is an overlay beneath the content instead of a wrapper: a
        button nested in an anchor both navigates and opens its menu, and the
        host's link interceptor would see the click either way.
      */}
      <a
        href={thread.href}
        {...(mirror
          ? {}
          : {
              "data-sidebar-thread-shortcut-target": "",
              "data-sidebar-thread-id": thread.id,
              "aria-keyshortcuts": shortcut?.ariaKeyshortcuts,
              ...splitProps,
            })}
        aria-label={[thread.displayTitle, metadata, relations, flags].filter(Boolean).join(". ")}
        aria-current={active ? "page" : undefined}
        title={[thread.displayTitle, metadata, relations, flags].filter(Boolean).join("\n")}
        onClick={() => onNavigate()}
        className="absolute inset-0 rounded-md focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
      />

      <div className="pointer-events-none relative z-10 grid min-w-0 grid-cols-[1rem_minmax(0,1fr)] items-center gap-x-2 gap-y-0.5">
        <span className="flex h-5 items-center justify-center" aria-hidden>
          {showPrStatus ? (
            <Icon name="GitPullRequest" className="h-3.5 w-3.5 text-muted-foreground" />
          ) : status.indicator !== "none" || status.rowStatus || thread.isArchived ? (
            <ThreadStatusGlyph
              indicator={status.indicator}
              archived={thread.isArchived}
              rowStatus={status.rowStatus}
              size="compact"
            />
          ) : (
            <span className="size-1.5 rounded-full border border-muted-foreground/50" />
          )}
        </span>
        <div className="flex min-w-0 items-center gap-1.5">
          {hasChildren ? (
            <button
              type="button"
              title={childrenCollapsed ? "Expand replies" : "Collapse replies"}
              aria-label={childrenCollapsed ? "Expand replies" : "Collapse replies"}
              aria-expanded={!childrenCollapsed}
              onClick={() => onToggleChildren(thread.id)}
              className={cn(QUICK_ACTION, "pointer-events-auto size-4")}
            >
              <Icon name={childrenCollapsed ? "ChevronRight" : "ChevronDown"} className="size-3" aria-hidden />
            </button>
          ) : null}
          <span className="min-w-0 flex-1 truncate text-sm leading-5 text-foreground">
            <ThreadTitle threadId={thread.id} />
          </span>
          {!mirror && thread.isPinned ? (
            <Icon name="Pin" aria-hidden className="size-3 shrink-0 text-muted-foreground" />
          ) : null}
          {draft.hasUnsubmittedDraft ? (
            <Icon name="Edit" aria-hidden className="size-3 shrink-0 text-muted-foreground" />
          ) : null}
          {prDraft ? (
            <Icon name="GitPullRequestDraft" aria-hidden className="size-3 shrink-0 text-muted-foreground" />
          ) : null}
          {childrenCollapsed && hasChildren ? (
            <span className="shrink-0 text-[10px] text-muted-foreground">+{childThreads.length}</span>
          ) : null}
          {!mirror && shortcut ? (
            <span className="shrink-0 rounded bg-muted px-1 font-mono text-[10px] leading-4 text-muted-foreground">
              {shortcut.label}
            </span>
          ) : null}
          {display.badges ? (
            <div className="max-w-[4.5rem] shrink-0 overflow-hidden whitespace-nowrap empty:hidden">
              <ThreadRowMetadata thread={thread} />
            </div>
          ) : null}
          {display.time ? (
            <span className="w-[3ch] shrink-0 text-right text-[11px] leading-5 text-muted-foreground tabular-nums">
              {formatRelativeTime(thread.latestAttentionAt, nowMs)}
            </span>
          ) : null}
          <ThreadActionsMenu
            thread={thread}
            inline={sectionActions}
            requestRename={startRename}
            side="bottom"
            align="end"
            trigger={({ className, ...props }) => (
              <button
                {...props}
                type="button"
                className={cn(
                  QUICK_ACTION,
                  className,
                  "pointer-events-none opacity-0 group-hover/row:pointer-events-auto group-hover/row:opacity-100 group-focus-within/row:pointer-events-auto group-focus-within/row:opacity-100 aria-expanded:pointer-events-auto aria-expanded:opacity-100 [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100",
                )}
                title="Thread actions"
                aria-label="Thread actions"
              >
                <Icon name="MoreHorizontal" className="size-3.5" aria-hidden />
              </button>
            )}
          />
        </div>
        {metadata || (display.providerIcon && provider) || parentLink || remoteChildren.length > 0 ? (
          <div className="col-start-2 flex min-w-0 items-center gap-1.5 text-[11px] leading-4 text-muted-foreground">
            {display.providerIcon && provider ? (
              <ProviderIcon providerKind="agent" provider={provider} className="size-3 shrink-0 opacity-70" />
            ) : null}
            {prReason && attentionGrouped && !mirror ? (
              <span className="max-w-[55%] shrink-0 truncate">{prReason}</span>
            ) : null}
            <span className="min-w-0 truncate">{attentionGrouped && prReason ? context : metadata}</span>
            {parentLink ? (
              // A sibling of the row link, not a child of it: the overlay
              // anchor stays the only target that opens this thread.
              <span className="pointer-events-auto flex min-w-0 shrink items-center gap-1.5">
                {metadata || (attentionGrouped && prReason) ? (
                  <span aria-hidden>·</span>
                ) : null}
                <a
                  href={parentLink.href}
                  onClick={() => onNavigate()}
                  title={`Open parent thread: ${parentLink.title}`}
                  className="flex min-w-0 items-center gap-1 rounded-sm hover:text-foreground hover:underline focus-visible:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                >
                  <span className="shrink-0">Child of</span>
                  <span className="min-w-0 truncate">{parentLink.title}</span>
                </a>
              </span>
            ) : null}
            {remoteChildren.length > 0 ? (
              <DropdownMenu>
                <DropdownMenuTrigger
                  title={`${pluralChildren(remoteChildren.length)} in other groups`}
                  aria-label={`${pluralChildren(remoteChildren.length)} in other groups. Find`}
                  className="pointer-events-auto ml-auto inline-flex shrink-0 items-center gap-0.5 rounded-sm px-1 hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring aria-expanded:bg-accent aria-expanded:text-foreground"
                >
                  <span aria-hidden>↳</span>
                  <span className="tabular-nums">{remoteChildren.length}</span>
                  <span>elsewhere</span>
                </DropdownMenuTrigger>
                <DropdownMenuContent
                  align="start"
                  side="bottom"
                  mobileTitle="Child threads in other groups"
                  className="w-64 max-w-[90vw]"
                  onCloseAutoFocus={(event) => {
                    if (!revealing.current) return;
                    revealing.current = false;
                    event.preventDefault();
                  }}
                >
                  <DropdownMenuLabel>Child threads in other groups</DropdownMenuLabel>
                  {remoteChildren.map((child) => (
                    <DropdownMenuItem
                      key={child.id}
                      onSelect={() => {
                        revealing.current = true;
                        onRevealThread(child.id);
                      }}
                    >
                      <span className="min-w-0 flex-1 truncate">{child.title}</span>
                      <span className="max-w-[40%] shrink-0 truncate text-xs text-muted-foreground">
                        {child.groupTitle}
                      </span>
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );

  return (
    <ThreadActionsContextMenu
      thread={thread}
      disabled={editing}
      inline={sectionActions}
      requestRename={startRename}
    >
      {row}
    </ThreadActionsContextMenu>
  );
}

export const ThreadRow = memo(ThreadRowImpl);
