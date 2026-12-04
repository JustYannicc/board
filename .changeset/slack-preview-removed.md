---
'@vercel/board': patch
---

A message link's preview that someone removed in Slack stayed on the board: Slack sends the removal as a change with the same text, which nothing read. The board now drops the link's snapshot and keeps `preview_removed` in its place, which `vb read` and `vb inspect` show as nothing under the message, and it doesn't read the linked message itself. It stays that way through later edits, until Slack shows a preview again.
