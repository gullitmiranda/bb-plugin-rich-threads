# Rich Threads (bb-plugin-rich-threads)

A BB plugin that replaces the sidebar thread list with a richer,
Cursor-style list.

## What you get

Every thread row shows:

- Title, with the agent provider's icon.
- Relative time of the last attention (`now`, `5m`, `2h`, `3d`, `2mo`…).
- bb's status glyph (running, waiting for input, unread, queued, archived).
- A metadata line: **project · branch (worktree mark) · host** and bb's row
  metadata — including the GitHub PR badge from the bundled PR Status plugin.
- Hover quick actions: pin, mark read/unread, archive, and bb's full thread
  menu (rename becomes inline editing, delete confirms, plugins contribute
  their actions).
- Right-click opens bb's thread context menu; drag a row to the main area to
  open it in a split.

Above the rows:

- A **filter box** that matches title, branch, and project name.
- **Grouping** menu: Updated (Today / Last 7 days / Last 30 days / Older),
  Attention (Needs you / Waiting / Working / Idle), Project, Section, or
  Machine. `Pinned` always comes first, except under Section and Attention,
  where a pinned thread stays in its own bucket with a pin glyph so it can be
  filed or parked and pinned at once.
- **Filters** menu: show archived, unread only, has pull request.

Group headers collapse (state persists per window) and show a count plus
unread/working indicators. Child threads nest under their parents. Rows are
virtualized, so large thread counts stay smooth.

**Attention grouping** separates what is blocked on you from what is parked on
someone else, using the bundled GitHub PR Status plugin's `attention` value:

- **Needs you** — the agent is waiting on an approval or answer, or the pull
  request needs your action (`changes_requested`, `checks_failed`,
  `conflicts`, `ready_to_merge`).
- **Waiting** — parked on a third party: `review_requested` (awaiting review),
  `checks_pending`, `queued` (merge queue), `blocked`.
- **Working** — running right now.
- **Idle** — everything else.

Pull requests load for every environment while this grouping or the "Has pull
request" filter is on, in one batched request per machine; the plugin answers
from what it has and refreshes in the background.

## How it works

The plugin is frontend-only. It registers an `experimental_threadList` slot
component and renders from bb's live sidebar threads view
(`experimental_useSidebarThreads`); reads PR presence from the bundled
`bb--github-pr-status` plugin via keyed RPC; and writes only through the
public SDK (`threads.pin/unpin/markRead/markUnread/update`) plus bb's archive
and delete flows. Preferences (grouping, filters, collapsed groups) persist
in localStorage namespaced by plugin id, synced across open windows.

No backend behavior, commands, settings, or agent tools.

## Install / update

```
cd bb-plugin-rich-threads
npm install          # or: PATH="/opt/homebrew/bin:$PATH" npm install
bb plugin install .
```

Path install from this directory; `bb plugin dev` rebuilds and reloads on
every save. To make bb use this list, set the exclusive slot pick (done):

```
bb settings ui set sidebar.threadListProvider rich-threads/rich-list
```

Revert to bb's own list any time with `__automatic__` or `__builtin__`
(Settings → Appearance).

## Layout

- `app.tsx` — entry; registers the `rich-list` thread-list slot (lazy).
- `ui/rich-thread-list.tsx` — the list: filters, grouping, virtualization.
- `ui/thread-row.tsx` — one row: provider icon, title, time, status glyph,
  metadata line, quick actions, rename.
- `lib/relative-time.ts` — compact relative timestamps.
- `lib/persistent-state.ts` — localStorage-backed preferences.
- `server.ts` — intentionally empty.

## UI components

`components/ui/` is vendored source you own (the shadcn model). Only
`button`, `dropdown-menu`, `icon`, and `input` are imported by this plugin;
the rest is stock from the scaffold and can be deleted.

Shimmed packages (react, radix portal primitives, sonner) stay in
`devDependencies`; `zod` and `@tanstack/react-virtual` are real dependencies
and bundle into `dist/`.
