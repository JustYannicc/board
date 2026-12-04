---
'@vercel/board': minor
---

The files of a Slack message that a synced message links to come over with its preview, when the app can fetch them: each is copied to the board and named in the link's snapshot as `attachment`, `{ id, name, type, size }`, beside its Slack link. Whoever reads the message reads the copy (`vb download <id>`), and `vb read` and `vb inspect` show it as they show a message's own files. A message carries at most 10 files, its own and its links' copies together; a file past that, one over 25 MB, or one Slack won't hand to the app stays a link. A backend keeps the copy an import names in a link (`snapshot.files[].attachment`, an attachment ID) and serves it wherever the message is read: the conformance kit's `sync` group checks it.
