#!/bin/sh
# Vercel runs this before each build (`ignoreCommand` in vercel.json): 0 skips the build, 1 lets it go on.
# See "Deployments of the website" in docs/ARCHITECTURE.md.

# Without the variable nobody would notice that the website is never built again, so build then.
[ "${VERCEL_ENV:-production}" = production ] || exit 0

# Git fails if there is no last deployment, or if its commit is not in the shallow clone: then build.
same() {
  git diff --quiet "$VERCEL_GIT_PREVIOUS_SHA" HEAD -- "$@"
}

same public api server packages &&
  same . ':(exclude)docs' ':(exclude)test' ':(exclude)__mocks__' ':(exclude).github' \
    ':(exclude)*.md' ':(exclude)*.test.ts' ':(exclude)*.test.tsx' &&
  exit 0
exit 1
