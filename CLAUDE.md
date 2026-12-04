# 최우선 규칙

**모든 작업 전 반드시 `docs/SPEC.md`를 읽고 규칙·수치·제약을 엄격히 준수할 것.**
**조합(퓨전) 시스템 · 타일 그리드 · 상단 웹앱 탭은 절대 사용하지 말 것.**

- 연계(반응)가 게임의 주인공이다. 새 함정·몬스터·밸런스 변경은 "연계를 더 재밌게 만드는가"로 판단한다.
- `src/game/sim/`은 결정적이어야 한다: Math.random·Date·브라우저 API 금지, 시드 RNG만 사용.
- 밸런스를 바꾸면 `npm run sim`으로 SPEC §9 기준선을 확인하고 결과를 보고한다.

---

@AGENTS.md

## 배포

"배포해줘"라고 하면 확인을 묻지 말고 끝까지 진행한다:

1. 변경 사항을 작업 브랜치에 커밋
2. `bash scripts/merge-pr.sh "PR 제목" "PR 본문"` 실행 — 푸시, PR 생성(열린 PR이 있으면 재사용), main 머지까지 한 번에 처리한다
   - Claude Code 세션에서는 GitHub GraphQL이 막혀 있어 `gh pr create`/`gh pr merge`는 실패한다. 반드시 이 스크립트(REST `gh api`)를 쓴다
   - 충돌로 실패하면 `git fetch origin main` 후 main을 반영해 충돌을 해결하고 다시 실행
3. Vercel의 main 배포가 성공했는지 확인하고, 배포 주소와 반영된 변경을 보고
