---
'@vercel/board': patch
---

`vb sync <id>` and `sync(id)` give Slack's link to a message's copy in a channel the board mirrors with a sync Vercel runs (`vb sync <channel> slack/vercel:#channel`). They gave the copy's Slack IDs only, since a link came from a sync in the caller's own deployment and from nowhere else. The link is Vercel's API's, which runs that sync: a target it gives no link for shows its IDs, as before.
