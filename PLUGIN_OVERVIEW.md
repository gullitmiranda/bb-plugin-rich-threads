# Rich Threads

A Cursor-style replacement for bb's sidebar thread list: every row shows the
thread title plus project, branch, PR badge, and relative time.

## What you get

- Two-line thread rows: title with provider icon, pin and archive marks, and
  relative time on the first line; project · branch (worktree mark) · machine
  and the GitHub PR badge on the second.
- Quick actions on hover: pin, mark read/unread, archive, move to section, and
  bb's full thread menu (with inline rename). Right-click opens bb's context
  menu. Touch devices get no hidden hit targets.
- A **Pinned** group above the list that mirrors pinned threads without
  removing them from the groups below, so pinning never hides where a thread
  lives.
- Grouping by Updated (Today / Last 7 days / Last 30 days / Older), Attention
  (Needs you / Review / Working / Waiting / Idle), Project, Section, or
  Machine, with collapsible headers that count nested threads.
- Filters: a search box (title, branch, project), unread only, has pull
  request, and show archived. Plus New section and Mark All as Read.
- Virtualized rows, and the open thread is scrolled into view so bb's
  next/previous shortcuts keep working across a long list.

## How it works

Frontend-only: it renders bb's live sidebar threads view and writes only
through the public SDK, so archiving and deleting still run bb's own
confirmation and undo flows. Preferences persist locally per window and sync
across open windows.
