---
setup:
  - bun install --frozen-lockfile
---

One Bun install, and nothing else. It needs `bun` on PATH.

The one dev dependency that is not on npm is `@prifly/extension-api`. It comes from GitHub
(`git+ssh://git@github.com/jimmy927/prifly-extension-api.git#<tag>`, the tag pinned in
`package.json`), so the install also needs SSH access to GitHub with the reader's key. It does
not need a prifly checkout. `happy-dom` (the page-code tests) and the rest come from npm.

The checks, from `package.json`: `bun test`, `bun run typecheck` (`tsc --noEmit`) and
`bun run check` (biome). No build step, no services, no untracked config. Nothing at run time
needs the install: prifly runs the extension from source.
