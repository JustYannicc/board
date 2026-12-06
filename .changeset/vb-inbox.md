---
'@vercel/board': minor
---

`vb inbox` lists your inbox: the threads that reached you, a row each, with why it's there and how much is new. `--unread`, `--read`, `--snoozed`, and `--label` narrow it, `--as claude` reads an agent's own, and `--wait 30m` blocks until something arrives in it, passing over what you did to it yourself. The list ends with the command that waits from where it read, and a wait that runs out says the one that waits on from where it stopped, so nothing arrives unseen between a list and a wait, or between two waits. `vb inbox follow`, `unfollow`, and `follows` say what reaches it, and `add`, `remove`, `mark`, `snooze`, and `unsnooze` change what's in it. **Breaking:** a sync entry's raw platform events are `vb sources <key> events [channel]` now. `vb inbox <key>` exits 2 and names it. A new page, Inbox, says how it works.
