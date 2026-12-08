#!/usr/bin/env bash
#
# apply-tars.sh
#
# For each .tar.gz file in ~/Downloads (processed oldest-saved to
# newest-saved), extract it into the current directory (overwriting existing
# files), then `git add .` and commit using the tar's filename (without
# extension) as the commit message. On a successful commit, the tar.gz file
# is deleted from ~/Downloads.
#
# Safety check: every tar is expected to contain a top-level
# `.tar-target-repo` file naming the GitHub repo it's meant for (e.g.
# `archmoj/grib2_solarchvision`). Before extracting anything else, the
# script peeks at that one file and compares it against this checkout's
# own `origin` remote. A mismatch (or a missing marker) means the tar
# is refused — left untouched in ~/Downloads, nothing extracted,
# nothing committed, nothing deleted — rather than silently applying a
# tar meant for a sibling repo. This exists because sibling repos can
# share top-level paths (README.md, .github/workflows/..., doc/...),
# so a tar run from the wrong checkout would otherwise succeed and
# silently commit the wrong content.
#
# To run a tar that has no marker (hand-built, not Claude-produced),
# set ALLOW_UNMARKED_TARS=1.
#
# Self-update safety: this script can (and does, periodically) update
# itself via a tar, overwriting its own file on disk while it's still
# running. Bash reads a running script incrementally, so an in-place
# overwrite mid-run corrupts the remaining read (garbled "unexpected
# EOF" errors) even though whatever already executed — including the
# commit — completed fine first. To make that safe, everything below
# lives inside one function (main), and the only top-level statement
# is the call to it at the very end: bash must fully parse a function
# body before it can start executing any of it, so once main is
# running, a later overwrite of this file can't corrupt the read.
#
# Usage: run this from inside your git repository checkout.
#   ./apply-tars.sh
#   ALLOW_UNMARKED_TARS=1 ./apply-tars.sh   # allow tars with no marker

main() {

set -euo pipefail

DOWNLOADS_DIR="${HOME}/Downloads"
MARKER_NAME=".tar-target-repo"
ALLOW_UNMARKED_TARS="${ALLOW_UNMARKED_TARS:-0}"

# Normalize a GitHub remote URL or a plain "owner/repo" string down to
# lowercase "owner/repo", so https/ssh/.git-suffix/case differences
# between the marker's content and `git remote` never cause a false
# mismatch.
normalize_repo_id() {
    local s="$1"
    s="${s%.git}"
    s="${s#git@github.com:}"
    s="${s#https://github.com/}"
    s="${s#http://github.com/}"
    s="${s#ssh://git@github.com/}"
    s="$(echo "$s" | tr -d '[:space:]')"
    echo "$s" | tr '[:upper:]' '[:lower:]'
}

# Make sure we're inside a git repository.
if ! git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    echo "Error: current directory is not inside a git repository." >&2
    exit 1
fi

REPO_ROOT="$(git rev-parse --show-toplevel)"
cd "$REPO_ROOT"

ORIGIN_URL="$(git config --get remote.origin.url || true)"
if [ -z "$ORIGIN_URL" ]; then
    echo "Error: this checkout has no 'origin' remote configured, so" >&2
    echo "tars can't be verified as belonging to it. Set one with" >&2
    echo "'git remote add origin <url>', or set ALLOW_UNMARKED_TARS=1" >&2
    echo "to skip verification entirely (not recommended)." >&2
    exit 1
fi
CURRENT_REPO="$(normalize_repo_id "$ORIGIN_URL")"

# Refuse to start if the working tree already has uncommitted changes —
# otherwise they'd get swept into the first tar's commit by `git add -A`.
if [ -n "$(git status --porcelain)" ]; then
    echo "Error: working tree is not clean. Commit, stash, or discard" >&2
    echo "existing changes before running this script:" >&2
    git status --short >&2
    exit 1
fi

# Collect tar.gz files from ~/Downloads, ordered by modification time
# (oldest first = order they were saved). Uses NUL-separated output to be
# safe with spaces/special characters in filenames.
mapfile -d '' -t TAR_FILES < <(
    find "$DOWNLOADS_DIR" -maxdepth 1 -type f -name '*.tar.gz' -printf '%T@ %p\0' \
        | sort -z -n \
        | sed -z 's/^[^ ]* //'
)

if [ "${#TAR_FILES[@]}" -eq 0 ]; then
    echo "No .tar.gz files found in $DOWNLOADS_DIR"
    exit 0
fi

echo "This checkout: $CURRENT_REPO"
echo "Found ${#TAR_FILES[@]} tar file(s) to process, in this order:"
for f in "${TAR_FILES[@]}"; do
    echo "  - $f"
done
echo

for tar_path in "${TAR_FILES[@]}"; do
    filename="$(basename "$tar_path")"
    commit_msg="${filename%.tar.gz}"

    echo "=== Processing: $filename ==="

    # --- Repo-identity check, before anything is extracted ---
    # NOTE: the tar listing is captured into a variable first, rather
    # than piped straight into `grep -qx`. `grep -q` exits the instant
    # it finds a match, which (since the marker is always the first
    # entry) closes its end of the pipe while `tar -tzf` is often
    # still writing the rest of the listing; `tar` then gets SIGPIPE
    # and exits non-zero, and because this script runs under
    # `pipefail`, that alone makes `tar -tzf ... | grep -qx ...`
    # register as a failed pipeline -- even though grep genuinely
    # found the match. Capturing to a variable first sidesteps the
    # race entirely.
    tar_listing="$(tar -tzf "$tar_path")"
    if grep -qx "$MARKER_NAME" <<< "$tar_listing"; then
        marker_content="$(tar -xzf "$tar_path" -O -- "$MARKER_NAME")"
        marker_repo="$(normalize_repo_id "$marker_content")"
        if [ "$marker_repo" != "$CURRENT_REPO" ]; then
            echo "SKIPPING: this tar is marked for '$marker_repo'," >&2
            echo "but this checkout is '$CURRENT_REPO'. Nothing" >&2
            echo "extracted, nothing committed. Tar file kept — move" >&2
            echo "it to the right checkout, or delete it if it was" >&2
            echo "sent here by mistake." >&2
            echo
            continue
        fi
    elif [ "$ALLOW_UNMARKED_TARS" != "1" ]; then
        echo "SKIPPING: no '$MARKER_NAME' marker in this tar, so it" >&2
        echo "can't be verified as belonging to '$CURRENT_REPO'." >&2
        echo "Nothing extracted, nothing committed. Tar file kept —" >&2
        echo "add the marker, or rerun with ALLOW_UNMARKED_TARS=1 if" >&2
        echo "you built this tar by hand and are sure it's correct." >&2
        echo
        continue
    else
        echo "No '$MARKER_NAME' marker, but ALLOW_UNMARKED_TARS=1 —" >&2
        echo "proceeding without verification." >&2
    fi

    echo "Extracting into $REPO_ROOT (overwriting existing files)..."
    tar -xzf "$tar_path" -C "$REPO_ROOT" --overwrite

    # The marker is only for this script; never let it become a
    # tracked file.
    rm -f -- "$REPO_ROOT/$MARKER_NAME"

    echo "Show status:"
    git status

    echo "Staging changes..."
    git add -A

    if git diff --cached --quiet; then
        echo "No changes to commit for $filename, skipping commit (tar file kept)."
    else
        echo "Committing as: $commit_msg"
        git commit -m "$commit_msg"

        echo "Commit succeeded, deleting $tar_path"
        rm -f -- "$tar_path"
    fi

    echo
done

echo "All tar files processed."

}

main "$@"
