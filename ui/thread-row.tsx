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
  experimental_useThreadRequests,
  useSdk,
  useSidebarThreadDraft,
  useSidebarThreadRowStatus,
  useSidebarThreadShortcut,
} from "@get-bb/plugin-sdk/app";
import type { PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import { Icon } from "@/components/ui/icon";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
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
  onNavigate: () => void;
  onToggleChildren: (threadId: string) => void;
  onMoveSection: (threadId: string, sectionId: string | null) => void;
}

function QuickAction({
  iconName,
  label,
  onClick,
}: {
  iconName: string;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      className={cn(QUICK_ACTION, "pointer-events-auto")}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onClick();
      }}
    >
      <Icon name={iconName} className="h-3.5 w-3.5" />
    </button>
  );
}

function ThreadRowImpl({
  thread,
  provider,
  projectName,
  sectionName,
  depth,
  active,
  nowMs,
  display,
  childThreads,
  childrenCollapsed,
  childrenHaveDrafts,
  sections,
  mirror,
  onNavigate,
  onToggleChildren,
  onMoveSection,
}: ThreadRowProps) {
  const sdk = useSdk();
  const { splitProps } = experimental_useSidebarThreadSplit(thread.id);
  const draft = useSidebarThreadDraft(thread.id);
  const rowStatus = useSidebarThreadRowStatus(thread.id);
  // The host returns null while the app command modifier is not held, so the
  // pill needs no modifier tracking of its own.
  const shortcut = useSidebarThreadShortcut(thread.id);
  const threadRequests = experimental_useThreadRequests();

  const hiddenChildren = childrenCollapsed ? childThreads : [];
  const status = resolveThreadStatus({
    thread,
    hiddenThreads: hiddenChildren,
    hasUnsubmittedDraft:
      draft.hasUnsubmittedDraft || (childrenCollapsed && childrenHaveDrafts),
    rowStatus,
  });

  const [editing, setEditing] = useState(false);
  const [titleDraft, setTitleDraft] = useState("");
  const finishing = useRef(false);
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
  const showBranch = display.branch && branch !== null;
  const showMachine = display.machine && hostName !== null && !showBranch;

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
        aria-label={thread.displayTitle}
        aria-expanded={hasChildren ? !childrenCollapsed : undefined}
        onClick={() => onNavigate()}
        className="absolute inset-0 rounded-md focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
      />

      <div className="pointer-events-none relative z-10 flex min-w-0 flex-col gap-0.5">
        <span className="flex min-w-0 items-center gap-1.5">
          {hasChildren ? (
            <button
              type="button"
              title={childrenCollapsed ? "Expand replies" : "Collapse replies"}
              aria-label={
                childrenCollapsed ? "Expand replies" : "Collapse replies"
              }
              aria-expanded={!childrenCollapsed}
              onPointerDown={(event) => event.stopPropagation()}
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                onToggleChildren(thread.id);
              }}
              className="pointer-events-auto inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            >
              <Icon
                name={childrenCollapsed ? "ChevronRight" : "ChevronDown"}
                className="h-3 w-3"
              />
            </button>
          ) : null}
          {display.providerIcon ? (
            <ProviderIcon
              providerKind="agent"
              provider={provider ?? { id: thread.providerId }}
              className="h-3.5 w-3.5 shrink-0 text-muted-foreground"
            />
          ) : null}
          <span
            title={thread.displayTitle}
            className="min-w-0 flex-1 truncate text-sm leading-5 text-foreground"
          >
            <ThreadTitle threadId={thread.id} />
          </span>
          {thread.isPinned ? (
            <Icon
              name="Pin"
              aria-hidden
              className="h-3 w-3 shrink-0 text-muted-foreground"
            />
          ) : null}
          {thread.isArchived ? (
            <Icon
              name="Archive"
              aria-hidden
              className="h-3 w-3 shrink-0 text-muted-foreground"
            />
          ) : null}
          {childrenCollapsed && childThreads.length > 0 ? (
            <span
              title={`${childThreads.length} hidden replies`}
              className="shrink-0 rounded bg-muted px-1 text-[10px] leading-4 text-muted-foreground"
            >
              +{childThreads.length}
            </span>
          ) : null}
          {shortcut ? (
            <span className="shrink-0 rounded bg-muted px-1 font-mono text-[10px] leading-4 text-muted-foreground">
              {shortcut.label}
            </span>
          ) : null}
          <span className="ml-auto flex shrink-0 items-center gap-1">
            <span className="flex items-center gap-1 opacity-0 transition-opacity group-hover/row:opacity-100 [@media(hover:none)]:hidden">
              {thread.isPinned ? (
                <QuickAction
                  iconName="PinOff"
                  label="Unpin"
                  onClick={() => void sdk.threads.unpin({ threadId: thread.id })}
                />
              ) : (
                <QuickAction
                  iconName="Pin"
                  label="Pin"
                  onClick={() => void sdk.threads.pin({ threadId: thread.id })}
                />
              )}
              {thread.isUnread ? (
                <QuickAction
                  iconName="CircleCheck"
                  label="Mark read"
                  onClick={() =>
                    void sdk.threads.markRead({ threadId: thread.id })
                  }
                />
              ) : (
                <QuickAction
                  iconName="Mail"
                  label="Mark unread"
                  onClick={() =>
                    void sdk.threads.markUnread({ threadId: thread.id })
                  }
                />
              )}
              <QuickAction
                iconName="Archive"
                label="Archive"
                onClick={() => void threadRequests.requestArchive([thread.id])}
              />
              {sections.length > 0 ? (
                <DropdownMenu>
                  <DropdownMenuTrigger
                    title="Move to section"
                    aria-label="Move to section"
                    className={cn(QUICK_ACTION, "pointer-events-auto")}
                    onPointerDown={(event) => event.stopPropagation()}
                    onClick={(event) => {
                      event.preventDefault();
                      event.stopPropagation();
                    }}
                  >
                    <Icon name="MoveTo" className="h-3.5 w-3.5" />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" side="bottom">
                    {thread.sectionId ? (
                      <DropdownMenuItem
                        onSelect={() => onMoveSection(thread.id, null)}
                      >
                        <Icon name="X" className="h-3.5 w-3.5" />
                        No section
                      </DropdownMenuItem>
                    ) : null}
                    {thread.sectionId ? <DropdownMenuSeparator /> : null}
                    {sections.map((section) => (
                      <DropdownMenuItem
                        key={section.id}
                        onSelect={() => onMoveSection(thread.id, section.id)}
                      >
                        <Icon name="ListTodo" className="h-3.5 w-3.5" />
                        <span className="min-w-0 truncate">{section.name}</span>
                        {thread.sectionId === section.id ? (
                          <Icon name="Check" className="ml-auto h-3.5 w-3.5" />
                        ) : null}
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>
              ) : null}
            </span>
            <span className="pointer-events-auto opacity-0 transition-opacity group-hover/row:opacity-100 [@media(hover:none)]:opacity-100">
              <ThreadActionsMenu
                thread={thread}
                requestRename={startRename}
                side="bottom"
                align="end"
                trigger={(props) => (
                  <button
                    {...props}
                    className={cn(
                      QUICK_ACTION,
                      "pointer-events-auto",
                      props.className,
                    )}
                    title="Thread actions"
                    aria-label="Thread actions"
                    onPointerDown={(event) => {
                      // Compose with the host's handler instead of replacing
                      // it: that one opens the menu.
                      props.onPointerDown?.(event);
                      event.stopPropagation();
                    }}
                    onClick={(event) => {
                      event.preventDefault();
                      event.stopPropagation();
                    }}
                  >
                    <Icon name="MoreHorizontal" className="h-3.5 w-3.5" />
                  </button>
                )}
              />
            </span>
            {display.time ? (
              <span className="text-[10px] leading-5 text-muted-foreground tabular-nums">
                {formatRelativeTime(thread.latestAttentionAt, nowMs)}
              </span>
            ) : null}
            <ThreadStatusGlyph
              indicator={status.indicator}
              archived={thread.isArchived}
              rowStatus={status.rowStatus}
              size="compact"
            />
          </span>
        </span>
        <span className="flex min-w-0 items-center gap-1 text-[11px] leading-4 text-muted-foreground">
          {projectName ? (
            <span className="min-w-0 truncate">{projectName}</span>
          ) : null}
          {showBranch && branch ? (
            <>
              {projectName ? <span className="shrink-0">·</span> : null}
              <Icon name="GitBranch" className="h-3 w-3 shrink-0" />
              <span className="min-w-0 truncate">{branch}</span>
              {isWorktree ? (
                <span className="shrink-0 opacity-60">(wt)</span>
              ) : null}
            </>
          ) : null}
          {showMachine && hostName ? (
            <>
              {projectName ? <span className="shrink-0">·</span> : null}
              <Icon name="Laptop" className="h-3 w-3 shrink-0" />
              <span className="min-w-0 truncate">{hostName}</span>
            </>
          ) : null}
          {/* In the Pinned shortcut the section is the missing context: the
              row is far from the group it lives in. */}
          {mirror && sectionName ? (
            <>
              <span className="shrink-0">·</span>
              <Icon name="ListTodo" className="h-3 w-3 shrink-0" />
              <span className="min-w-0 truncate">{sectionName}</span>
            </>
          ) : null}
          {display.badges ? <ThreadRowMetadata thread={thread} /> : null}
        </span>
      </div>
    </div>
  );

  return (
    <ThreadActionsContextMenu thread={thread} disabled={editing}>
      {row}
    </ThreadActionsContextMenu>
  );
}

export const ThreadRow = memo(ThreadRowImpl);
