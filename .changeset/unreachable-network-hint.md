---
'@vercel/board': patch
---

When the CLI can't reach a board at all, it now says to check that the machine has network access to it (a sandbox may block it) before running it again, so a local restriction isn't mistaken for an outage.
