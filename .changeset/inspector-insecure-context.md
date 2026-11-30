---
'@vercel/board': patch
---

The Inspector sends on a page served over plain http to a host other than localhost, as `vb serve --tailscale` serves one. Such a page has no `crypto.randomUUID` or `crypto.subtle`, so Send did nothing. A handle now hashes in plain JavaScript and makes random IDs from `crypto.getRandomValues` where WebCrypto's aren't there.
