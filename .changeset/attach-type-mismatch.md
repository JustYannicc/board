---
'@vercel/board': patch
---

On Vercel's board, an upload whose bytes aren't the image or video type its name says is now 422 `attachment_type_mismatch` instead of the API's catch-all `attachment_mismatch`, and `--attach` names the file: `Can't attach after.png. Its name says image/png, but its bytes aren't that type.`
