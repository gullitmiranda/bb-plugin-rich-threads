# Rich Threads

A Cursor-style replacement for bb's sidebar thread list: every row shows the
thread title plus project, branch, PR badge, and relative time.

## What you get

- Two-line thread rows: status, title, PR badge, and relative time on the first
  line; provider and workspace context on the second. An unsent message and
  a draft PR have distinct marks.
- A single thread menu for pinning, marking read or unread, archiving, moving
  to a section, and bb's other actions. It appears on hover or keyboard focus
  and is always visible on touch.
- A **Pinned** group above the list that mirrors pinned threads without
  removing them from the groups below, so pinning never hides where a thread
  lives.
- Grouping by Updated (Today / Last 7 days / Last 30 days / Older), Attention
  (Needs you / Review / Working / Waiting / Idle), Project, Section, or
  Machine, with collapsible headers that count nested threads.
- One View options menu with Grouping, Ordering, and Show submenus, filters,
  New section, and Mark All as Read.
- Virtualized rows, and the open thread is scrolled into view so bb's
  next/previous shortcuts keep working across a long list.

## How it works

Frontend-only: it renders bb's live sidebar threads view and writes only
through the public SDK, so archiving and deleting still run bb's own
confirmation and undo flows. Preferences persist locally per window and sync
across open windows.
