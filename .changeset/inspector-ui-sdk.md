---
'@vercel/board': patch
---

The inspector's menus, context menus, popovers, and suggestions run on ui-sdk instead of Base UI, and look and work as before. An open menu no longer locks the page's scroll or makes the rest of it inert: a press outside only closes it. A context menu near the right edge opens beside the pointer, shifted to fit, instead of flipping to its left.
