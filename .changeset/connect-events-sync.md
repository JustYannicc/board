---
'@vercel/board': minor
---

`@vercel/board/sync-connect` brings the events of any Vercel Connect connector to a sync function in a deployment of your own: `connector('jira/acme', fn)` in `board({ sync })` takes what Connect forwards to `/webhooks/<key>`, checks that Connect sent it for that connector, and hands your function each event once, with its type as `sync.event.name` and its body at `sync.event.raw.body`. An event's text is its type, and your function writes what lands with `sync.import(channel, { text })`. `connector(name, fn, { raw: true })` also attaches each event to its message as a file, `event.json`. A provider's `fetchFile(file, raw)` now also gets the event that named the file.
