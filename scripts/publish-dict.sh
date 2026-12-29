#!/bin/bash

# Publishes dictionary assets to the jiten-data GitHub release.
# Usage: yarn publish:dict
#
# Uploads dict-manifest.json, dictionary.db, and dictionary-audio.db
# to the v1 release on TraderSamwise/jiten-data, replacing existing assets.

set -e

REPO="TraderSamwise/jiten-data"
TAG="v1"
SCRIPTS_DIR="$(cd "$(dirname "$0")" && pwd)"
ASSETS_DIR="$(dirname "$SCRIPTS_DIR")/assets"

FILES=(
  "$ASSETS_DIR/dict-manifest.json"
  "$ASSETS_DIR/dictionary.db"
  "$ASSETS_DIR/dictionary-mini.db"
  "$ASSETS_DIR/dictionary-audio.db"
  "$ASSETS_DIR/dictionary-strokes.db"
  "$ASSETS_DIR/dictionary-extended.db"
  "$ASSETS_DIR/dictionary-course.db"
)

# Verify all files exist
for f in "${FILES[@]}"; do
  if [ ! -f "$f" ]; then
    echo "❌ Missing: $f"
    echo "   Run 'yarn build:db' first."
    exit 1
  fi
  SIZE=$(du -h "$f" | cut -f1)
  echo "  $(basename "$f")  $SIZE"
done

# 'yarn build:db' writes a manifest without an extended section, and devices would
# take that for a release with no extended data.
if ! MISSING=$(node "$SCRIPTS_DIR/dict-manifest-pending.mjs" --local "$ASSETS_DIR/dict-manifest.json"); then
  echo ""
  echo "Nothing uploaded: dict-manifest.json has no version for: ${MISSING:-unknown}"
  echo "   Restore each missing section, with the version and size of the file being published."
  exit 1
fi

echo ""
echo "Uploading to $REPO release $TAG..."

gh release upload "$TAG" "${FILES[@]}" --repo "$REPO" --clobber

echo ""
echo "Upload complete. Waiting for GitHub CDN to propagate..."

CDN_URL="https://github.com/$REPO/releases/download/$TAG/dict-manifest.json"
MAX_ATTEMPTS=36  # 36 * 5s = 3 minutes
ATTEMPT=0

while [ $ATTEMPT -lt $MAX_ATTEMPTS ]; do
  ATTEMPT=$((ATTEMPT + 1))
  # Every tier: an extended or strokes release leaves the base version as it was.
  if PENDING=$(curl -sL "$CDN_URL" 2>/dev/null | node "$SCRIPTS_DIR/dict-manifest-pending.mjs" "$ASSETS_DIR/dict-manifest.json"); then
    echo "✅ Published dictionary assets to $REPO release $TAG (CDN live after ${ATTEMPT}x5s)"
    exit 0
  fi

  echo "  ($ATTEMPT/$MAX_ATTEMPTS) $PENDING"
  sleep 5
done

echo ""
echo "⚠️  Upload succeeded but the CDN is not up to date after 3 minutes."
echo "   Still waiting: ${PENDING:-unknown}. CDN may need more time to propagate."
echo "   The pre-commit hook may fail — retry in a few minutes."
exit 1
