---
'@vercel/board': minor
---

`@vercel/board/sync-plain` brings Plain onto the board: `plain({ secret, apiKey }, into('cases'))` makes each Plain support thread a board thread, with its messages and notes as replies and its status, priority, tier, and labels as labels (`plain.status`, `priority`, `tier`, `tag.*`). `vb sources plain read T-812` reads a thread from Plain without syncing it. The board writes nothing to Plain: a sync function that wants a note or a reply there calls Plain's API itself. A custom `SyncProvider` can now override `respond(thread, text)`, which posts what a middleware responded to an import it dropped, to say nothing instead.
