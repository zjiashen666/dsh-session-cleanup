# Conversation cleanup

DeepSeek Harness has no Session deletion API: sessions can be archived but not
removed, and the persistence seam leaves pruning to out-of-band maintenance.
This plugin implements that maintenance as a first-class action.

## What it does

- **Session row → 删除对话 / Delete conversation.** The destructive row sits in
  its own group in the Session menu, next to the built-in Archive action. It
  refuses the conversation currently on screen with “You cannot delete the
  current conversation”, refuses conversations that are running or still open
  in the page, and opens a confirmation dialog (“Delete conversation?”) before
  anything is removed.
- **Three-second arming delay.** The dialog's destructive button starts
  disabled, counts down 3 → 1, and only then becomes clickable; the countdown
  text is also repeated under the body. A fresh dialog always restarts the
  countdown, and Cancel stays available the whole time.
- **Archived conversations.** An archived conversation skips the inactivity
  window (archival already expressed the intent to put it away), but its dialog
  adds the warning “已归档对话，确认删除后将永久删除” / “This conversation is
  archived…” and asks “是否确认？”. Archival never overrides the on-screen or
  running checks.
- **Settings → Conversation cleanup.** Sets the inactivity gate (3–7 days,
  default 7) that both entries obey, and lists every conversation that is old
  enough, not running, and not open in the page. One confirmation deletes them
  all.
- **Real deletion.** A deleted conversation's log directory, projection-cache
  row, and rewind snapshots are removed from disk, and every connected client
  drops the row immediately. Nothing is archived, and nothing can be restored.
- **Deferred deletion.** A conversation opened during the current DSH run is
  still owned by the Host: its Agent and per-session write lock (`session.lock`)
  live until DSH exits, and no Host API can release one conversation early.
  Approving deletion for such a conversation queues it, and the next DSH start
  removes it automatically — no second confirmation, no manual cleanup.

## Safety rules

| Rule | Why |
|---|---|
| The conversation on screen is never deletable | Its log is the one the open view is reading and the Host may still be writing. |
| Running and pending conversations are refused | A live Agent owns the writer. |
| Conversations opened in this DSH run are queued, not deleted | The Agent and its `session.lock` live until DSH exits; a page reload does not release them. |
| Last update must be at least N days old | N is the setting, restricted to 3–7 days; the check uses the session log's last write time. |
| Archived conversations may be deleted regardless of age | Archival is an explicit user decision and the Host reads the archive set from the Workspace registry; the dialog repeats the warning. |

## Limits

- The activity gate reads the stored log's modification time, so a format
  migration counts as recent activity.
- Deleting a conversation does not rewrite other stores that key data by
  Session id (read state, workspace ordering, the cost ledger). Those entries
  are harmless and invisible once the Session itself is gone.
- DSH upgrades may change the storage layout; the plugin declares
  `engines.dsh` and should be rechecked after a major upgrade.
