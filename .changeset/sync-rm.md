---
'@vercel/board': patch
---

`vb sync rm <sync>` is `vb sync remove <sync>`: it was read as a channel named `rm`. Every command that removes goes by `rm` too, as the Vercel CLI takes it for the commands it runs, so `vercel board sync rm` works there.
