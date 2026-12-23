---
'@vercel/board': minor
---

Add `board.updateSchedule(id, { every })` (`POST /schedules/:id/update`) to update a pending repeating schedule's repeat interval atomically in place without canceling and recreating it.
