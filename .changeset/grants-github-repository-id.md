---
'@vercel/board': patch
---

`grants create --github` (and `--add-github`, `--remove-github`) takes a repository's numeric ID as well as `owner/repo`, so a grant can name a repository no project of the team links, as Vercel's API asks for one, instead of only through `--file`.
