# come-on

모험가가 내가 설계한 연쇄 함정에 줄줄이 걸려드는 걸 지켜보는, 함정·몬스터 연계가 주인공인 모바일 가로형 미니 로그라이트 디펜스.

## 로컬 실행

```bash
npm install
npm run dev     # http://localhost:3000
npm run sim     # 화면 없이 시뮬레이션 검증
```

## 배포

GitHub `main`에 머지되면 Vercel이 자동 배포한다. 작업 브랜치는 `bash scripts/merge-pr.sh "제목" "본문"`으로 PR 생성·머지까지 처리한다 (자세한 규칙은 `CLAUDE.md`).
