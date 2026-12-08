import { memo, useEffect, useRef, useState } from "react";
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
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { formatRelativeTime } from "@/lib/relative-time";

const QUICK_ACTION =
  "inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring";

/** What the row draws on its second line; the list owns the preferences. */
export interface RowDisplayPrefs {
  providerIcon: boolean;
  time: boolean;
  branch: boolean;
  machine: boolean;
  badges: boolean;
}

export interface ThreadRowProps {
  thread: PluginSidebarThread;
  /** Project display name, or null when unknown. */
  projectName: string | null;
  /** Indent level: 0 for roots, 1+ for nested children. */
  depth: number;
  active: boolean;
  nowMs: number;
  /** Whether the app command modifier (⌘/Ctrl) is currently held. */
  modHeld: boolean;
  /** Draws a pin glyph, for a pinned row shown inside its own group. */
  showPinIndicator: boolean;
  display: RowDisplayPrefs;
  /** Visible child threads, sorted for display (empty when none). */
  childThreads: readonly PluginSidebarThread[];
  /** Whether this parent's children are collapsed. */
  childrenCollapsed: boolean;
  /** Whether any hidden child holds an unsent composer draft. */
  childrenHaveDrafts: boolean;
  /** Sections available for the move-to-section action (empty hides it). */
  sections: readonly { id: string; name: string }[];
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
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={label}
          className={QUICK_ACTION}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            onClick();
          }}
        >
          <Icon name={iconName} className="h-3.5 w-3.5" />
        </button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

function ThreadRowImpl({
  thread,
  projectName,
  depth,
  active,
  nowMs,
  modHeld,
  showPinIndicator,
  display,
  childThreads,
  childrenCollapsed,
  childrenHaveDrafts,
  sections,
  onNavigate,
  onToggleChildren,
  onMoveSection,
}: ThreadRowProps) {
  const sdk = useSdk();
  const { splitProps } = experimental_useSidebarThreadSplit(thread.id);
  const draft = useSidebarThreadDraft(thread.id);
  const rowStatus = useSidebarThreadRowStatus(thread.id);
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
  const [titleDraft, setTitleDraft] = useState(thread.displayTitle);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const wasEditing = useRef(false);

  useEffect(() => {
    if (!wasEditing.current) setTitleDraft(thread.displayTitle);
    wasEditing.current = editing;
  }, [thread.displayTitle, editing]);

  function startRename() {
    setTitleDraft(thread.displayTitle);
    setEditing(true);
    requestAnimationFrame(() => inputRef.current?.select());
  }

  function commitRename() {
    const next = titleDraft.trim();
    setEditing(false);
    if (next && next !== thread.displayTitle) {
      void sdk.threads.update({ threadId: thread.id, title: next });
    }
  }

  const branch = thread.environment?.branchName ?? null;
  const isWorktree = thread.environment?.isWorktree === true;
  const hostName = thread.host?.name ?? null;
  const hasChildren = childThreads.length > 0;

  const rowContent = editing ? (
    <div className="flex min-w-0 items-center gap-1.5 px-1 py-1.5">
      <input
        ref={inputRef}
        value={titleDraft}
        autoFocus
        spellCheck={false}
        className="h-6 w-full min-w-0 rounded-sm border border-input bg-transparent px-1.5 text-sm text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        onChange={(event) => setTitleDraft(event.target.value)}
        onBlur={commitRename}
        onKeyDown={(event) => {
          if (event.key === "Enter") commitRename();
          if (event.key === "Escape") setEditing(false);
        }}
      />
    </div>
  ) : (
    <a
      href={thread.href}
      data-sidebar-thread-shortcut-target=""
      data-sidebar-thread-id={thread.id}
      aria-keyshortcuts={shortcut?.ariaKeyshortcuts}
      aria-expanded={hasChildren ? !childrenCollapsed : undefined}
      {...splitProps}
      onClick={() => onNavigate()}
      className={cn(
        "group/row relative flex min-w-0 flex-col gap-0.5 rounded-md px-2 py-1.5 no-underline",
        "hover:bg-accent focus-visible:outline-none",
        active && "bg-accent",
        depth > 0 && "border-l border-border",
      )}
      style={depth > 0 ? { marginLeft: depth * 16 } : undefined}
    >
      <span className="flex min-w-0 items-center gap-1.5">
        {hasChildren ? (
          <button
            type="button"
            aria-label={childrenCollapsed ? "Expand" : "Collapse"}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              onToggleChildren(thread.id);
            }}
            className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground"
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
            provider={{ id: thread.providerId }}
            className="h-3.5 w-3.5 shrink-0 text-muted-foreground"
          />
        ) : null}
        <span className="min-w-0 flex-1 truncate text-sm leading-5 text-foreground">
          <ThreadTitle threadId={thread.id} />
        </span>
        {showPinIndicator ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <span className="inline-flex shrink-0 items-center text-muted-foreground">
                <Icon name="Pin" className="h-3 w-3" />
              </span>
            </TooltipTrigger>
            <TooltipContent>Pinned</TooltipContent>
          </Tooltip>
        ) : null}
        {childrenCollapsed && childThreads.length > 0 ? (
          <span className="shrink-0 rounded bg-muted px-1 text-[10px] leading-4 text-muted-foreground">
            +{childThreads.length}
          </span>
        ) : null}
        {shortcut ? (
          <span
            className={cn(
              "shrink-0 rounded bg-muted px-1 font-mono text-[10px] leading-4 text-muted-foreground",
              !modHeld && "hidden",
            )}
          >
            {shortcut.label}
          </span>
        ) : null}
        <span className="ml-auto flex shrink-0 items-center gap-1">
          <span className="flex items-center opacity-0 transition-opacity group-hover/row:opacity-100">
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
                <Tooltip>
                  <DropdownMenuTrigger
                    aria-label="Move to section"
                    className={cn(QUICK_ACTION, "border-0 bg-transparent p-0")}
                    onPointerDown={(event) => event.stopPropagation()}
                  >
                    <Icon name="MoveTo" className="h-3.5 w-3.5" />
                  </DropdownMenuTrigger>
                  <TooltipContent>Move to section</TooltipContent>
                </Tooltip>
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
            <Tooltip>
              <ThreadActionsMenu
                thread={thread}
                requestRename={startRename}
                side="bottom"
                align="end"
                trigger={(props) => (
                  <TooltipTrigger asChild>
                    <button
                      {...props}
                      type="button"
                      aria-label="Thread actions"
                      className={cn(QUICK_ACTION, "border-0 bg-transparent p-0")}
                      onPointerDown={(event) => event.stopPropagation()}
                    >
                      <Icon name="MoreHorizontal" className="h-3.5 w-3.5" />
                    </button>
                  </TooltipTrigger>
                )}
              />
              <TooltipContent>Thread actions</TooltipContent>
            </Tooltip>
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
        {display.branch && branch ? (
          <>
            {projectName ? <span className="shrink-0">·</span> : null}
            <Icon name="GitBranch" className="h-3 w-3 shrink-0" />
            <span className="min-w-0 truncate">{branch}</span>
            {isWorktree ? (
              <span className="shrink-0 opacity-60">(wt)</span>
            ) : null}
          </>
        ) : null}
        {display.machine && !branch && hostName ? (
          <>
            {projectName ? <span className="shrink-0">·</span> : null}
            <Icon name="Laptop" className="h-3 w-3 shrink-0" />
            <span className="min-w-0 truncate">{hostName}</span>
          </>
        ) : null}
        {display.badges ? <ThreadRowMetadata thread={thread} /> : null}
      </span>
    </a>
  );

  return (
    <ThreadActionsContextMenu thread={thread} disabled={editing}>
      {rowContent}
    </ThreadActionsContextMenu>
  );
}

export const ThreadRow = memo(ThreadRowImpl);
