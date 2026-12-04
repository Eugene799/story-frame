# Record a failed workflow step and its ::error:: annotation for the
# post-deploy issue. Steps run in separate shells, so each one sources this
# file and sets `step_name` before calling `fail`.
record_failure() {
  local step_name="$1"
  local message="$2"
  message="${message//$'\n'/ }"
  echo "::error::${message}"
  if [ -n "${GITHUB_ENV:-}" ]; then
    printf 'POST_DEPLOY_FAILED_STEP=%s\n' "$step_name" >> "$GITHUB_ENV"
    printf 'POST_DEPLOY_ANNOTATION=%s\n' "$message" >> "$GITHUB_ENV"
  fi
}

fail() {
  record_failure "${step_name:?workflow step name is not set}" "$1"
  exit 1
}
