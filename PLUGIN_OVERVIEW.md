# Rich Threads

A Cursor-style replacement for bb's sidebar thread list: every row shows the
thread title plus project, branch, PR badge, and relative time.

## What you get

- Two-line thread rows: title with provider icon and relative time on the
  first line; project · branch (worktree mark) · host and the GitHub PR badge
  on the second.
- Quick actions on hover: pin, mark read/unread, archive, and bb's full thread
  menu (with inline rename). Right-click opens bb's context menu.
- Grouping by Updated (Today / Last 7 days / Last 30 days / Older), Project,
  or Section, with Pinned always on top; collapsible group headers with count
  and unread/working indicators.
- Filters: a search box (title, branch, project), unread only, has pull
  request, and show archived.
- Virtualized rows, so long histories stay smooth.

## How it works

Frontend-only: it renders bb's live sidebar threads view and writes only
through the public SDK, so archiving and deleting still run bb's own
confirmation and undo flows. Preferences persist locally per window and sync
across open windows.
