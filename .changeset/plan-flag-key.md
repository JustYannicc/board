---
'@vercel/board': patch
---

`vb tasks create --file --no-sync` keeps every task of the plan on the board, except one that sets `noSync` itself. Refusing `--label`, `--needs`, or `--for` with `--file` names the key to set on each task in the plan instead, like `"labels": {…}`.
