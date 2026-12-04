#!/usr/bin/env bash
# 현재 브랜치를 푸시하고, PR을 만들거나 찾아서 main에 머지한다.
# Claude Code 세션에서는 GitHub GraphQL이 막혀 있어 `gh pr create/merge`가 실패하므로
# REST API(`gh api`)만 사용한다.
#
# 사용법: bash scripts/merge-pr.sh ["PR 제목"] ["PR 본문"]
#   제목을 생략하면 마지막 커밋 메시지 첫 줄을 사용한다.
set -euo pipefail

REPO="${REPO:-$(git remote get-url origin | sed -E 's#\.git$##; s#.*[:/]([^/]+/[^/]+)$#\1#')}"
BASE="${BASE:-main}"
BRANCH="$(git rev-parse --abbrev-ref HEAD)"

if [ "$BRANCH" = "$BASE" ] || [ "$BRANCH" = "HEAD" ]; then
  echo "작업 브랜치에서 실행해야 합니다 (현재: $BRANCH)" >&2
  exit 1
fi

TITLE="${1:-$(git log -1 --pretty=%s)}"
BODY="${2:-}"

echo "▶ 푸시: $BRANCH"
git -c push.negotiate=true push -u origin "$BRANCH"

OWNER="${REPO%%/*}"
PR_NUMBER="$(gh api "repos/$REPO/pulls?state=open&head=$OWNER:$BRANCH&base=$BASE" --jq '.[0].number // empty')"

if [ -z "$PR_NUMBER" ]; then
  echo "▶ PR 생성: $TITLE"
  PR_NUMBER="$(gh api "repos/$REPO/pulls" \
    -f title="$TITLE" -f head="$BRANCH" -f base="$BASE" -f body="$BODY" \
    --jq '.number')"
else
  echo "▶ 기존 PR 사용: #$PR_NUMBER"
fi

# GitHub가 머지 가능 여부를 계산할 때까지 잠시 대기
for _ in $(seq 1 10); do
  MERGEABLE="$(gh api "repos/$REPO/pulls/$PR_NUMBER" --jq '.mergeable')"
  [ "$MERGEABLE" != "null" ] && break
  sleep 2
done

if [ "$MERGEABLE" = "false" ]; then
  echo "✖ PR #$PR_NUMBER 에 충돌이 있어 머지할 수 없습니다. main을 반영해 충돌을 해결하세요." >&2
  exit 1
fi

echo "▶ 머지: #$PR_NUMBER → $BASE"
MERGE_SHA="$(gh api -X PUT "repos/$REPO/pulls/$PR_NUMBER/merge" -f merge_method=merge --jq '.sha')"
echo "  머지 커밋: $MERGE_SHA (Vercel 상태: gh api repos/$REPO/commits/$MERGE_SHA/statuses)"

echo "✔ 완료: https://github.com/$REPO/pull/$PR_NUMBER"
