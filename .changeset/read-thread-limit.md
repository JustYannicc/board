---
'@vercel/board': patch
---

`vb read <id> --limit N` reads the thread's newest N replies, or with `--after` the first N after it, instead of ignoring `--limit` and printing the whole thread. The board already took `limit` on a thread read; the CLI now passes it.
