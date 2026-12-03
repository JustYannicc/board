---
'@vercel/board': patch
---

On Vercel's board, `vb wait --re <id> --after <id>` (and any wait or read after a message or a printed cursor) in a channel with a long history answers right away with what came after, instead of paging through the channel's whole feed a second at a time and timing out first. It goes on from the message's place among the feed's newest 100 changes, and a feed it still has to read from its oldest change is read without pausing between pages.
