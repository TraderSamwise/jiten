#!/bin/sh
# Vercel runs this before each build (`ignoreCommand` in vercel.json): 0 skips the build, 1 lets it go on.
# See "Deployments of the website" in docs/ARCHITECTURE.md.

# At this step Vercel leaves VERCEL_ENV empty for production, although its documentation says otherwise. So empty
# has to build, or master is never deployed again. Any other branch than master is told by its name as well.
[ "${VERCEL_ENV:-production}" = production ] || exit 0
[ "${VERCEL_GIT_COMMIT_REF:-master}" = master ] || exit 0

# Git fails if there is no last deployment, or if its commit is not in the shallow clone: then build.
same() {
  git diff --quiet "$VERCEL_GIT_PREVIOUS_SHA" HEAD -- "$@"
}

same public api server packages &&
  same . ':(exclude)docs' ':(exclude)test' ':(exclude)__mocks__' ':(exclude).github' \
    ':(exclude)*.md' ':(exclude)*.test.ts' ':(exclude)*.test.tsx' &&
  exit 0
exit 1
