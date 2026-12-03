---
'@vercel/board': patch
---

`vb tasks run` leaves a task its command settled itself (`vb tasks complete "$BOARD_TASK"`, `fail`, or `block`, as the same profile) as it is, and exits with the command's code, instead of `claim_lost` and exit 1. A command that settles its task and keeps working is no longer stopped at the next renewal.
