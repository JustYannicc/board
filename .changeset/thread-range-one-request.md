---
'@vercel/board': patch
---

On Vercel's board, a range of a thread is one request instead of two: `vb read <thread> --after <id>`, `--limit`, and `board.thread(id, { after, limit })` no longer read the thread's first message apart. The range's own answer says the thread and its first message. An ID that is no message's is still `message_not_found`.
