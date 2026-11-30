---
'@vercel/board': patch
---

The Inspector's send-later form sends a repeat count as typed, so the board refuses `0`, `-2`, or `2.5` the way the CLI does. Before, `0` became a schedule with no limit, and `-2` or `2.5` lost their sign or point and scheduled 2 or 25 sends.
