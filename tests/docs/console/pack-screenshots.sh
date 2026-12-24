#!/usr/bin/env bash
# Pack the screenshots of failed Console tests into one zip with AES-256 encryption, and delete
# the PNG files. The nightly workflow runs it after a failed Console run, and uploads only the
# zip. A screenshot can show an email, a connection string or a key, and the artifacts of a
# public repository are public.
#
# Usage: pack-screenshots.sh <folder> <archive>
# The password comes from DOCS_TEST_ARTIFACT_PASSWORD. Without it, the script deletes the PNG
# files, packs nothing and says so. When the script packs, it writes `archive=<path>` to
# GITHUB_OUTPUT, if that variable is set. It never prints the password.
set -euo pipefail

folder=$1
archive=$2

# The PNG files go in all cases, also when the packing fails.
trap 'find "$folder" -type f -name "*.png" -delete' EXIT

count=$(find "$folder" -type f -name '*.png' | wc -l | tr -d ' ')
if [ "$count" -eq 0 ]; then
  echo "No screenshots of failed tests."
  exit 0
fi
if [ -z "${DOCS_TEST_ARTIFACT_PASSWORD:-}" ]; then
  echo "::notice::DOCS_TEST_ARTIFACT_PASSWORD is not set, so the job uploads no screenshots. $count screenshots were deleted."
  exit 0
fi

rm -f "$archive"
# -mem=AES256: the zip uses AES-256, not the classic zip encryption. -r and the pattern take the
# PNG files of each folder below, with their paths. -bso0 and -bsp0 keep the list of files out of
# the log: a test name can name a page.
(cd "$folder" && 7zz a -tzip -mem=AES256 -p"$DOCS_TEST_ARTIFACT_PASSWORD" \
  -bso0 -bsp0 -r "$archive" '*.png')
echo "Packed $count screenshots into $(basename "$archive"), with AES-256 encryption."
if [ -n "${GITHUB_OUTPUT:-}" ]; then
  echo "archive=$archive" >>"$GITHUB_OUTPUT"
fi
