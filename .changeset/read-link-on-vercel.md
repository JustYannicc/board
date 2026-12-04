---
'@vercel/board': patch
---

`vb read <link>` and `linked(url)` find the thread a Slack link names on a board whose sync Vercel runs (`vb sync <channel> slack/vercel:#channel`). Only a sync in the caller's own deployment read a link before, so at a terminal a link to a mirrored channel's message was never found. The board now asks Vercel's API, which runs that sync, when its own deployment's sync finds nothing for the link: one request more on such a read. A sandboxed agent's `vb` may ask it too. It takes Vercel's API answering the lookup: until it does, such a link is not found, as before.
