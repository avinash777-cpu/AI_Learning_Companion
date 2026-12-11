#!/bin/sh
# Pre-commit secret check. Fail if staged changes contain likely secrets.
# Link into git hooks, e.g.: ln -sf ../../scripts/secret-check.sh .git/hooks/pre-commit
set -e

pattern='nvapi-|sb_secret_|sb_publishable_|BEGIN (?:RSA |EC |ENCRYPTED |PUBLIC |DSA )?PRIVATE KEY|sk_live_|sk_or_viv|postgres://'

matches=$(git diff --cached --name-only -z | xargs -0 grep -InE "$pattern" 2>/dev/null || true)
if [ -n "$matches" ]; then
  echo "error: possible secrets found in staged changes:" >&2
  echo "$matches" >&2
  exit 1
fi

echo "no secrets detected in staged changes"
