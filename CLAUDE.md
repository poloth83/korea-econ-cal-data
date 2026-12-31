# korea-econ-cal-data — 데이터 생성기

이 repo는 korea-econ-cal 앱이 소비하는 ICS 캘린더 데이터를 생성한다. GitHub Actions(`sync-{us,kr}-data.yml`)가 `scripts/sync-*-data.mjs`를 돌려 `data/*.ics`를 재생성·커밋한다. **실행 트리거는 이중화**(2026-12-17): 예약 루틴 `korea-econ-cal-actions-kick-daily`가 매일 06:05 KST에 로컬 Mac에서 workflow_dispatch로 직접 실행하고, GitHub schedule cron(06:05·06:20 KST)은 예비로 유지(2026-12월부터 cron이 12~18시간 지연 시작되는 문제 대응; 하루 2회 돌아도 변경 없으면 커밋 안 하므로 무해).

- **규칙 수정** — 해당 `sync-*-data.mjs` 편집 → `node scripts/sync-kr-data.mjs --dry-run` 검증 → commit/push → 필요시 `gh workflow run sync-kr-data.yml`.
- **알려진 정상 케이스** — fed.ics는 KST 저장(10:00 ET 겨울 이벤트가 날짜 +1로 보이며 UID의 날짜가 실제 ET 발표일), BOK 차년도 미발표 시 `skippedYears`로 스킵. kostat 소스는 mods.go.kr(국가데이터처 개편, 2026-12-17 이전)이며 연도 전환 시 전년도 이벤트를 기존 파일에서 보존(`preservedPastYears` 메타). 연말에 차년도 보도계획 미게시로 차년도 0건인 것도 정상.
- **CB 소비자신뢰지수 발표일** — 기본은 매월 마지막 화요일 규칙이되, 공휴일 주간 등 공식 예외는 `sync-us-data.mjs`의 `CB_CONF_RELEASE_DATES`에 월 단위로 등록(2026-12 → 12/22, 2026-12-22 신설). 규칙과 어긋나는 달은 FF 교차검증 mismatch로 발행이 막혀 드러나므로, 그때 conference-board.org 공식 안내를 확인해 표에 한 줄 추가하면 됨.
- **BLS 지표는 FRED 공백 시 공식 일정 폴백** — FRED가 익년 발표일을 연초에야 올려 연말~연초에 NFP·CPI·PPI·JOLTS·수출입물가가 윈도우에서 통째로 빠짐(2026-12-31 발견: 2027년 전부 0건). `sync-us-data.mjs`의 `BLS_RELEASE_DATES`(release_id→날짜 목록)가 해당 release·월에 FRED 날짜가 없을 때만 보충하고, id가 `fred_*` 형식이라 FRED가 올라오면 자동 dedupe됨(status.json의 `fred.blsFallback`이 보충 건수). 매년 12월 BLS가 익년 일정을 게시하면(bls.gov/schedule/news_release/{empsit,cpi,ppi,jolts,ximpim}.htm) 1년치를 추가할 것.
- **FOMC 의사록은 규칙 생성** — FRED에 의사록 release가 없어 `sync-us-data.mjs`의 `generateFomcMinutesEvents()`가 금리결정일+21일 14:00 ET 연준 공식 규칙으로 생성(2026-12-29 신설). 그 전에는 fed.ics에 의사록이 아예 없어 의사록 발표 주마다(2026-10-07·11-18·12-30 주간) FF 교차검증 mismatch로 발행이 1주일씩 막혔다가 주가 넘어가면 저절로 풀리기를 반복했음.
- **금통위 일정은 하드코딩** — BOK 통계공표일정 페이지에 금통위는 없음(매년 10월 말 보도자료 첨부 PDF에만 게시). `sync-kr-data.mjs`의 `BOK_MPC_MEETINGS` 배열이 소스이고, 예약 루틴 `korea-econ-cal-bok-mpc-annual`(11/5·12/5)이 연 1회 갱신해 bok.ics로 방출.
- **생성 윈도우(-13개월~+180일)와 면제 대상** — 크롤링 소스(통계공표·moef·kostat·FRED)는 +180일 상한이 정상(먼 미래 부재는 버그 아님). 확정 연간 일정인 **금통위(`afterArchiveCutoff`, commit f92f54f)와 FOMC(필터 미적용)는 상한 면제**라 익년 연말까지 전부 방출됨 — 감사 루틴이 이를 이상으로 보고하지 말 것.
- **ForexFactory 검증 status 어휘** — 'ok'/'no-comparable-events'(조용한 주, 정상)/'mismatch'(커밋 게이트 차단 → 2026-10-04부터 워크플로를 실패로 종료해 알림)/'blocked'(피드 장애·fed.ics 누락). FF는 미 지표 임팩트를 주별 재평가하므로(2026-09-21주 High USD 0건) `verify-forexfactory.mjs`는 USD High+Medium을 검증 대상으로 삼음.

전체 운영 맥락(메모리·예약 루틴·iOS 릴리스 정책)은 짝 repo의 정문 문서 참조: `~/Desktop/Claude_workspace/korea-econ-cal/CLAUDE.md`.
