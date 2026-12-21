# 두레온 (Dureon)

**An unofficial fork based on the T3 Code source code.** This project is not affiliated with, endorsed by, or maintained by T3 Tools, Inc. "T3 Code" is a trademark of T3 Tools, Inc.; see [TRADEMARK.md](./TRADEMARK.md). The source code is used under the [MIT License](./LICENSE), whose copyright notice is kept unchanged.

여러 AI 코딩 에이전트(Codex, Claude Code 등)를 이 컴퓨터에서 한 화면으로 쓰고, 원하는 사람만 대화별로 "직접 쓴 글"을 기부할 수 있게 만든 포크다.

홈페이지와 내려받기: <https://dureon.ai> · 약관과 정책: <https://dureon.ai/legal.html> · 취약점 신고: <https://dureon.ai/security.html>

## 원본과 다른 점

- **데이터 기부**: 대화마다 켜고 끄는 기부 기능. 기본값은 꺼짐이다. 켜면 그 뒤로 입력창에 직접 친 글만 기기에서 자동으로 검수해 전송 대기에 넣고, 약 10분 뒤 건별 확인 없이 자동으로 보낸다(그 전에는 지울 수 있다). 수집 서버는 받은 글을 한 번 더 검수해 보관한다. AI 답변, 생성 코드, 도구 실행 결과, 붙여 넣은 글은 넣지 않는다(여섯 글자가 안 되는 짧은 붙여넣기는 가려내지 못한다). 답변이 없는 대신 글마다 대화 속 자리(몇 번째 글인지, 앞 글과의 간격, 부탁의 종류, 길이, 글자 종류)를 정해진 목록의 값으로 붙이는데, 기부자가 쓴 글과 시각만으로 정한다. 대화마다 붙는 임의의 번호는 글 20개나 24시간마다 바뀐다. 기부자는 대기 중인 글에 결과와 난이도를 골라 표시할 수 있고, 새 자료 만들기·공개 자료에 싣기·직업군 알리기는 설정에서 따로 켜는 선택이다(기본 꺼짐). 답변까지 보내는 전송 형식은 약관이 허락하는 서비스용으로 엔진과 수집 서버에만 있고, 등록된 서비스가 없어 이 빌드에서는 어떤 답변도 나가지 않는다. 전화번호, 주소, 링크, 비밀번호, 차량번호 같은 형식이 있는 정보는 기기에서 가린다. 사람 이름은 호칭·직함·라벨이 붙은 것만, 회사 이름은 법인 표기가 붙은 것만 가린다. 건강·정치·종교처럼 민감할 수 있는 항목은 표시하고 기부자가 허락해야 보낸다. 허락을 받지 못했든 수집 서버에 닿지 못했든, 7일 동안 나가지 못한 항목은 보내지 않고 지운다. 설정에 적은 폴더(회사 저장소 등)에서 작업하는 대화는 기부를 켤 수 없다. 대화의 기부를 끄면 그 대화의 대기 항목도 지운다. 이미 보낸 것은 설정 → 데이터 기부의 "보낸 항목"에서 하나씩, 또는 "모두 철회"로 수집 서버에 삭제를 요청한다. "동의 철회"도 보낸 것을 모두 지워 달라는 요청을 함께 보낸다. 처리 엔진은 `packages/donation`, 서버 연결부는 `apps/server/src/donation`에 있다.
- **로컬 전용**: 이 컴퓨터(127.0.0.1)에서만 열린다. 원격 접속(LAN, Tailscale, 릴레이, 페어링 링크), 사용 통계, 업데이트를 막는 제한이 빌드된 앱에 기본으로 들어 있어서(`packages/shared/src/managedPolicyFile.ts`의 `BUILT_IN_POLICY`) 설치 방법과 무관하게 적용되고, 환경 변수로 끌 수 없다. 컴퓨터 관리자가 관리 정책을 따로 배포하면 그 정책이 이 기본값을 대신한다. 소스에서 바로 실행할 때(`vp run dev`, 테스트)는 원본처럼 제한이 없다. 빌드된 서버에서는 `t3 policy show`로 확인할 수 있다.
- **별도 데이터 폴더**: `~/.donation-client`를 쓴다. 원본 프로그램의 데이터를 열지 않는다.
- **데스크톱 앱 식별자 분리**: 앱 ID는 `app.donationclient.desktop`, Windows 설치 폴더와 업데이트 캐시 이름은 `donation-client`, 브라우저 프로필 폴더는 `%APPDATA%\donation-client`다. 원본 T3 Code가 깔린 컴퓨터에 함께 설치해도 원본을 덮어쓰거나 프로필을 같이 쓰지 않는다. 원본 프로필에서 자격 증명 키와 로컬 저장소를 가져오던 기능은 뺐다. 운영체제에 등록되는 나머지 이름도 나눴다. 앱 링크 주소는 `donation-client://`(개발 빌드는 `donation-client-dev://`), 관리 정책 위치는 Windows `HKLM\SOFTWARE\Policies\DonationClient`와 macOS `/Library/Managed Preferences/app.donationclient.desktop.plist`, `t3 service install`이 등록하는 백그라운드 서비스 이름은 `donation-client`(systemd), `app.donationclient.desktop.service`(launchd), `donation-client-<도메인>-<사용자>`(Windows 작업 스케줄러)다. Linux에서는 데스크톱 항목이 `app.donationclient.DonationClient`, 실행 파일이 `donation-client`, 화면 캡처용 GNOME 확장이 `snap-shot@donationclient.app`이다. 그래서 원본용으로 배포된 관리 정책은 이 앱에 적용되지 않고, 원본의 링크나 서비스를 가로채지도 않는다. 이 식별자들은 이름과 무관한 고정값이고, 첫 배포 뒤에는 바꾸면 안 된다(업데이트와 이용자 데이터가 끊긴다).
- **원본 모바일 앱과의 연결 선언 제거**: 웹 화면과 함께 배포되는 `.well-known/apple-app-site-association.json`과 `assetlinks.json`은 원본의 iOS·Android 앱이 그 사이트의 링크를 열도록 허용하는 선언이었다. 빈 선언으로 바꿨다. 스택 PR을 다시 쌓을 때 쓰는 커밋 작성자 주소도 원본 도메인에서 `noreply@donation-client.invalid`로 바꿨다.
- **`t3` 명령을 자동으로 설치하지 않음**: 원본 데스크톱 앱은 첫 실행 때 `t3` 명령을 사용자 PATH에 넣는다. 이 포크는 명령 이름이 원본과 같아서 자동으로 넣지 않고, 설정에서 설치를 누를 때만 넣는다.
- **수집 제외**: 약관을 확인한 세 경로(Codex, Claude Code, Antigravity)가 아닌 에이전트의 대화는 기부를 켤 수 없다. 이 세 가지도 사용자 지정 접속 주소나 Bedrock 같은 경로를 거치면 수집하지 않는다.
- **사용 통계 꺼짐**: 원본은 사용 통계를 원본 회사 서버로 보내는 것이 기본값이다. 이 포크는 기본값이 꺼짐이고, 기본 내장 제한에서도 꺼 둔다. 전송처 기본값(원본 회사의 주소와 키)도 비웠다. 그래서 소스 실행에서 켜더라도 `T3CODE_TELEMETRY_HOST`와 `T3CODE_TELEMETRY_KEY`를 직접 지정하지 않으면 아무것도 나가지 않는다.
- **원본 쪽 자동 접속 없음**: 모델 목록은 빌드에 들어 있는 것만 쓰고 원본 저장소에서 받아오지 않는다. 원본 저장소에 별을 줬는지 묻는 기능은 뺐다.
- **업데이트 꺼짐**: 이 포크는 아직 자체 릴리스가 없다. 릴리스 기본 주소를 접속되지 않는 주소(`releases.invalid`)로 바꿔, 업데이트를 눌러도 원본 빌드가 설치되지 않는다. 기본 내장 제한에서도 업데이트를 꺼 둔다. 자체 릴리스가 생기면 정책의 `limits.updates.feedUrl`이나 `T3CODE_RELEASE_BASE_URL`로 연결한다.
- **화면에서 뺀 기능**: 원본 저장소에 이슈를 올리는 triage와 원본 npm 패키지 조회는 화면에 나오지 않는다.
- **원본 사이트로 가는 링크 없음**: 개인정보 처리방침, 릴리스 페이지, 사용 설명서 링크는 주소가 비어 있으면 화면에 나오지 않는다. 주소는 각각 `apps/web/src/legalLinks.ts`, `T3CODE_DESKTOP_UPDATE_REPOSITORY`(웹)와 `apps/desktop/src/app/DesktopStartupRecovery.ts`의 `RELEASES_URL`, 해당 화면 파일의 상수에 넣는다. 시작 화면과 설정의 사용 통계 안내는 "기본적으로 보내지 않는다"로 바꿨다.
- **호스팅 앱 주소**: 원본의 호스팅 앱 주소 대신 접속되지 않는 주소(`app.invalid`)를 기본값으로 쓴다(`packages/shared/src/connectAuth.ts`). 그래서 복사한 스레드 링크는 앱 밖에서 열어도 원본 사이트로 가지 않고, 앱 안에서는 그대로 스레드 참조로 읽힌다. 프롬프트 링크는 본문이 주소에 들어가므로 `VITE_HOSTED_APP_URL`을 자체 주소로 지정한 빌드에서만 만든다.
- **빌드된 앱에는 `t3 triage` 없음**: 이 명령은 원본 저장소의 소스와 지침을 받아 오고 원본에 이슈를 올리도록 돼 있다. 빌드된 서버에서는 실행하면 사용할 수 없다고 나오고, 시작 오류 화면에서도 이 명령 안내를 뺐다. 소스 실행에는 원본 그대로 남아 있다.

## 가리기 정확도 재기

`packages/donation/src/eval/pii-cases.synthetic.jsonl`에 정답을 표시한 합성 문장 260개가 있다(개인정보 212개, 개인정보 없는 문장 104개). 문장 속 개인정보를 `⟦유형|원문⟧`으로 표시하고, 유형 이름은 `PiiRemovalInfo`의 키와 같다.

```sh
cd packages/donation
node src/eval/measurePii.ts --show                 # 합성 세트
node src/eval/measurePii.ts 내묶음.real.jsonl --show  # 실제 입력으로 만든 세트
```

2026-12-07 합성 세트 결과는 재현율 93.9%(199/212), 가린 것 가운데 정답과 겹친 비율 98.5%다. 세트는 가리기 규칙을 보지 않은 채 따로 만들었지만, 그 결과를 보고 규칙을 고쳤으므로 실제 정확도를 뜻하지 않는다. 남은 놓침은 호칭 없이 부른 이름("민지야"), 쉼표로만 나열한 이름, 법인 표기 없는 회사 이름, 라벨 없는 날짜다. 공개 문서 링크도 가린다(링크는 모두 가리는 것이 의도다).

실제 정확도는 이용자가 쓸 만한 프롬프트 500~1,000개를 모아 같은 형식으로 표시한 뒤 재야 한다. 그런 파일은 이름을 `*.real.jsonl`로 하면 Git에 올라가지 않는다(`src/eval/.gitignore`). 실제 개인정보가 든 파일은 이 저장소 밖에 두는 편이 안전하다.

## 수집 서버 참조 구현

`packages/donation/src/collector`가 수집 서버의 규칙이고, 저장소는 둘 가운데 하나를 고른다. 파일에 두는 쪽은 개발과 시험용이고, Postgres에 두는 쪽(`infra/collector`)은 Vercel 함수로 올릴 수 있다. 어느 쪽이든 운영하려면 백업과 접근 통제를 따로 갖춰야 한다. 지금 들어 있는 것:

- 기부자 키별 가명, 추가만 하는 해시 사슬 원장, 데이터셋 버전과 제외 목록, 철회하면 본문 삭제와 점수 취소.
- 받을 때의 검수(`collector/review.ts`): 개인정보 가리기를 한 번 더 하고, 가린 뒤 남는 글이 없으면 받지 않는다. 더 가린 것이 있으면 원장에 `refined`로 남긴다. 데이터셋 버전을 만들 때 같은 검수를 그때의 규칙으로 다시 하고, 넘긴 뒤에 더 가린 레코드는 회수 목록에 싣는다.
- 기부자가 보낸 레코드의 상태 조회(`POST /v1/status`): 보관 중, 데이터셋 버전에 실림(버전 식별자), 검증에서 보류. 앱의 설정 → 데이터 기부 "보낸 항목"이 이 값을 보여 준다.
- 다른 기부자가 먼저 보낸 글(띄어쓰기·대소문자만 다른 것 포함)은 받되 점수 0으로 두고 데이터셋에서 뺀다.
- 기록마다 확인한 약관의 표시(`termsId`)를 두고, 약관이 끝나면(`POST /v1/admin/terms`) 그 기록을 묶음에서 빼고 회수 목록에 싣는다. 기부자가 붙인 표시는 가리키는 기록에 묶어 두고, 평가용으로 낼 때만 딸려 보낸다.
- 파생 레코드와 계보(`POST /v1/admin/derived`): 새 자료 만들기를 허락한 기록만 입력으로 받고, 입력이 철회되면 파생도 함께 지운다. 공개용 버전(`purpose: "public"`)은 공개를 허락한 지 `graceDays`(기본 30일)가 지난 기록만 싣고, 뺀 기록의 목록을 `GET /v1/public/recall/<버전>`으로 낸다.
- 기부자 속성(`POST /v1/profile`)은 기록과 다른 파일에 두고, 같은 조합이 5명 미만이면 넓은 묶음으로 바꿔 낸다. 이용 양상 집계는 `GET /v1/admin/stats`.
- 접근 기록: 기부자 요청은 시각·경로·결과만 남긴다. 파일 저장소(`access-YYYY-MM.jsonl`)는 관리 요청에 IP까지 남기고, Postgres 저장소(`access_log` 표)는 IP를 어디에도 두지 않는다. IP별 1분 300회, 기부자별 1분 60회로 제한하고, 한 번에 레코드 200개까지 받는다. 이 제한은 서버 프로세스마다 따로 세므로, 인스턴스가 여럿인 Vercel에서는 대략의 제한이다.
- 납품: `node src/collector/deliver.ts <데이터 폴더> create <버전> <받는 곳>`이 `deliveries/<id>/data.jsonl`과 `datasheet.json`을 만든다. 레코드 식별자 대신 납품마다 다른 식별자를 쓰고, 받은 날짜 대신 받은 달만 넣는다. `recall <납품 id>`는 그 뒤 철회된 레코드의 납품용 식별자를 낸다. 같은 일을 관리 경로 `/v1/admin/deliveries`로도 한다.

### 내 컴퓨터에서 돌리기 (파일 저장소)

```sh
cd packages/donation
DONATION_SERVER_DATA=./collector-data DONATION_ADMIN_TOKEN=<16자 이상> PORT=8787 node src/collector/main.ts
```

`PORT`(기본 8787), `DONATION_SERVER_DATA`(자료 폴더, 기본 `./server-data`), `DONATION_ADMIN_TOKEN`(없으면 관리 경로를 쓸 수 없다)을 읽는다. 이 서버는 바로 기부를 받는다. `COLLECTOR_OPEN=false`로 닫을 수 있다.

### Vercel에 올리기 (Postgres 저장소)

함수 하나가 `/v1/*`를 모두 받고, 자료는 Postgres의 표에 둔다. Vercel의 GitHub 연동을 쓰지 않고, 만든 폴더를 명령줄로 올린다.

```sh
cd infra/collector
DATABASE_URL=postgres://... node src/createSchema.ts   # 표 만들기. 여러 번 돌려도 된다
node scripts/build.ts                                   # dist/에 배포 폴더를 만든다
cd dist
vercel deploy --prod                                    # 처음에는 vercel link로 프로젝트를 잇는다
```

Vercel 프로젝트에 넣을 환경 변수:

| 이름                          | 뜻                                                                                                                                                  |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`                | Postgres 주소. 없으면 `POSTGRES_URL`을 쓴다.                                                                                                        |
| `DATABASE_CA_CERT`            | Postgres가 자체 인증 기관을 쓸 때 그 인증서(PEM). 있으면 이 인증서로 서버를 확인한다.                                                               |
| `DONATION_ADMIN_TOKEN`        | 관리 경로의 토큰(16자 이상). 없으면 관리 경로가 닫힌다.                                                                                             |
| `COLLECTOR_OPEN`              | `true`일 때만 새 기부와 속성을 받는다. 그 전에는 503으로 답하고, 철회와 조회는 그대로 된다.                                                         |
| `COLLECTOR_ALLOWED_COUNTRIES` | 기부자 요청을 받는 나라(쉼표로 나열, 기본 `KR`). 그 밖에서 온 기부자 요청은 403으로 답한다.                                                         |
| `COLLECTOR_RETENTION_DAYS`    | 받은 글을 두는 날수(기본 1095, 3년). 지나면 철회와 같은 방식으로 지운다. 처리방침의 보유 기간과 같아야 한다.                                        |
| `CRON_SECRET`                 | 매일 도는 정리 요청(`/v1/cron/expire`)의 비밀값(16자 이상). Vercel이 예약 요청에 `Authorization: Bearer <값>`으로 붙인다. 없으면 그 경로는 403이다. |

- 함수는 `icn1`(서울)에서 돌고(`dist/vercel.json`), 처음 불릴 때 표가 있는지 한 번 확인한다.
- 보유 기간이 지난 글은 매일 18:00 UTC(한국 시간 03:00)에 Vercel의 예약 요청(`dist/vercel.json`의 `crons`)이 `/v1/cron/expire`를 불러 지운다. 예약 요청이 빠진 날에 대비해 차가운 시작 때도 한 번 지운다.
- 표를 만들 때 행 수준 보안을 켠다. Supabase처럼 `public` 표를 REST로도 내보내는 곳에서 그 길로는 아무것도 읽거나 쓰지 못하게 하려는 것이다. 표의 주인으로 붙는 이 서버는 영향을 받지 않는다.
- Supabase는 자체 인증 기관을 써서 `sslmode=require`만으로는 `SELF_SIGNED_CERT_IN_CHAIN`으로 실패한다. 검증을 끄지 말고 Supabase가 공개한 루트 인증서(대시보드 Database → SSL, `prod-ca-2021.crt`)를 `DATABASE_CA_CERT`에 넣는다.
- `dist/`는 만들 때마다 지워지므로 `vercel link`는 `infra/collector`에서 하고, 올릴 때 `.vercel/project.json`의 두 값을 `VERCEL_ORG_ID`·`VERCEL_PROJECT_ID`로 준 뒤 `vercel deploy --prod --cwd dist`를 쓴다.

**지금 운영 중인 배포 (2026-12-16 낮부터 열림).** Vercel 팀 `luaria`의 프로젝트 `dureon-collector`, 주소 `https://collect.dureon.ai`(가비아 DNS에 `CNAME collect → 763ddba9b5943755.vercel-dns-016.com.`, 인증서는 `vercel certs issue`로 받았다. `https://dureon-collector.vercel.app`도 같은 서버다). 저장소는 Vercel Marketplace로 만든 Supabase Postgres `dureon-collector-db`(서울 `icn1`, 무료 요금제)이다. `COLLECTOR_OPEN=true`를 넣어 열려 있다. 관리 토큰은 Vercel에만 있고(민감 값이라 다시 읽을 수 없다) 운영자 PC의 `~/.dureon/collector-admin-token.txt`에 사본이 있다. 베타 10부터 앱에 이 주소가 고정돼 있다. 연 날 베타 10 설치본으로 한 번 확인했다: 동의하고 기부를 켠 대화에서 쓴 글 한 건이 서버에 들어갔고(`/v1/me`의 기록 1건), 앱에서 모두 철회하니 서버 기록이 0건이 됐다. 시험 글은 그 철회로 지웠다. 닫으려면 Vercel에서 `COLLECTOR_OPEN`을 지우고 다시 배포한다(철회와 조회는 닫힌 동안에도 된다). 2026-12-17에 `CRON_SECRET`을 넣고 매일 도는 정리 요청을 켰다(사본은 운영자 PC의 `~/.dureon/collector-cron-secret.txt`). 대한민국 밖에서 온 요청을 막는 것은 같은 날 GitHub의 미국 러너에서 확인했다(`fork-smoke.yml`, 실행 49937167218: `/v1/policy` 200, `/v1/contributions`와 `/v1/me` 403). 남은 것: Supabase가 무료 요금제다. 무료 요금제는 일주일쯤 요청이 없으면 데이터베이스를 멈추는데, 매일 도는 정리 요청이 데이터베이스를 읽으므로 그 조건에는 걸리지 않을 것으로 본다(멈춘 적이 있는지는 지켜봐야 한다). 백업 기간과 용량 때문에 글이 쌓이기 시작하면 요금제를 올린다(결제는 운영자가 한다).

- 나라는 Vercel이 붙이는 `x-vercel-ip-country`로 가린다. 이 값이 없는 요청(내 컴퓨터의 서버)은 막지 않는다.
- 함수에는 파일을 둘 곳이 없어 `POST /v1/admin/deliveries`는 오류로 답한다. 납품과 공개 파일은 운영자의 컴퓨터에서 `DATABASE_URL=... node src/deliver.ts <파일을 둘 폴더> create <버전> <받는 곳>`으로 만든다(`list`, `recall`, `publish`도 같다).
- 관리 경로로 바꾼 정책 표는 Postgres에 남아, 다시 바꿀 때까지 코드에 든 기본 표보다 앞선다. 파일 저장소에서는 서버를 다시 켜면 기본 표로 돌아간다.

운영하는 수집 서버 주소는 `apps/server/src/donation/DonationStore.ts`의 `OPERATOR_COLLECTION_ENDPOINT`에 있다(지금 `https://collect.dureon.ai`). 이 주소가 들어 있으면 글은 이 주소나 같은 PC 주소로만 가고, 설정에는 주소를 적는 칸 없이 받는 곳만 보여 준다. 남이 퍼뜨린 주소로 글이 새는 것을 막으려는 것이다. 동의 화면이 "받는 곳"으로 알리는 운영자 이름은 `apps/web/src/legalLinks.ts`의 `DONATION_OPERATOR`이고, 처리방침의 이름과 같아야 한다. 다른 수집 서버로 시험하려면 앱을 띄울 때 환경 변수 `T3CODE_DONATION_ENDPOINT`에 그 주소를 준다(빈 값이면 고정 주소가 없는 상태가 된다). 포크해서 다른 사람이 운영한다면 두 값을 자기 것으로 바꾼다.

보유 기간은 수집 서버가 지킨다. 받은 지 `COLLECTOR_RETENTION_DAYS`일이 지난 글은 서버가 차갑게 시작할 때마다 찾아 철회와 같은 방식으로 지우고 원장에 `retention_expired`로 남긴다. 글을 지울 때(철회든 기간 만료든) 같은 글 찾기에 쓰던 내용 해시도 함께 지운다.

민감할 수 있다고 표시된 글은 기부 동의만으로는 나가지 않는다. 설정의 "민감할 수 있는 글도 기부하기"(따로 받는 동의, 기본 꺼짐)를 켠 뒤 하나씩 허락한 것만 나가고, 이 선택을 끄면 아직 나가지 않은 글의 허락도 거둔다.

## 하지 않는 것

- 로그인 정보, 토큰, API 키를 수집하거나 중개하지 않는다. 에이전트의 로그인은 원본과 같이 각 에이전트가 맡는다.
- 모델 요청을 우리 서버로 중계하지 않는다.

## 이름 바꾸기

이름은 아직 확정이 아니다. 지금 들어 있는 이름은 `brand.json`에 있고, 아래 명령 한 번으로 화면 문구, 번역 카탈로그, 설치 정보까지 함께 바뀐다.

```sh
node scripts/set-brand.ts                                     # 지금 이름 보기
node scripts/set-brand.ts --name "Dureon" --name-ko "두레온"  # 이름 바꾸기
node scripts/set-brand.ts --clear                             # 이름 비우기(중립 표기로 되돌림)
```

- 이름은 영문 글자와 숫자, 한글 이름은 한글·영문·숫자만 쓸 수 있고 낱말 사이는 한 칸만 띄운다. Git이 추적하는 파일만 바꾼다.
- 중간에 실패하면 `brand.json`을 그대로 두고 멈춘다. 원인을 고친 뒤 같은 명령에 `--force`를 붙여 다시 돌리면 이어서 끝낸다.
- 바꾼 뒤에는 타입 검사와 테스트를 다시 돌린다. 에이전트에게 보내는 안내문 길이가 달라지므로 `apps/server`에서 `vp test run src/provider/AgentContextBudget.test.ts`를 돌리고, 테스트가 알려 주는 값을 `src/provider/agentContextBudget.json`에 넣는다.
- 데이터 폴더(`~/.donation-client`)와 정책 파일 경로는 이름과 무관한 고정 식별자다. 이름을 바꿔도 이용자 데이터 위치가 달라지지 않게 하려는 것이다.
- 로고는 글자가 없는 표식이라 이름을 바꿔도 다시 그릴 필요가 없다.

## Windows 설치 파일 만들기

2026-12-15 11:31에 이 저장소의 `94ca1889` 커밋으로 `release/Dureon-0.1.14-x64.exe`(223,573,954바이트, 서명 없음)를 만들었다. SHA-256은 `E8D9CB9ED6222322CE752C80122883527A3D6D98126198B4B95FD3FC468114F8`이다. 바로 아래 `adb364ba` 빌드에서 날짜와 시각 표기만 고쳤다. 화면 언어가 컴퓨터 언어와 다르면 화면 언어의 표기를 쓴다(한국어 Windows에서 영어 화면을 고르면 "Dec 15, 2026, 11:54 AM"). 이 PC에 덮어쓰기 설치해 다음을 확인했다(확인을 빨리 하려고 대기 시간만 3분으로 줄였다).

- 한국어 화면: 동의 화면, 글 네 건(두 건 자동 전송, 한 건 대기, 한 건 건강 표시로 허락 대기), 날짜는 전과 같이 "2026. 12. 15. 오전 11:42".
- 영어 화면: 설정의 대기 목록과 보낸 글, 대화의 시각이 영어 표기로 나온다. 영어로 쓴 글도 모이고 기록의 글자 종류는 "English letters"다.
- 가린 자리의 표시(`[이메일]`, `[전화번호]`)는 보내는 자료의 일부라서 화면 언어와 상관없이 그대로다.
- 영어로 쓴 짧은 글 두 건이 앞선 AI 답변과 낱말이 겹쳐 "수정 기록"으로 갈렸다("Show the average amount at the bottom too." 등). 이런 글은 본문이 아니라 고친 조각만 평가용으로 간다. 오판인지는 따로 볼 일로 남겼다.
- 민감 표시(건강 등)와 이름 가리기 규칙은 한국어 낱말로만 되어 있어 영어 글에는 걸리지 않는다.

아래는 이전 빌드들의 기록이다.

2026-12-15 10:54에 이 저장소의 `adb364ba` 커밋으로 `release/Dureon-0.1.14-x64.exe`(223,576,202바이트, 서명 없음)를 만들었다. SHA-256은 `8E328D1A7393B00A772578EF9A1BEBD1B29AE3DB90C43C499BE552D10A5F7C1B`이다. 이 빌드는 아래 `391d14a1` 빌드에 대화 속 자리 정보, 글에 붙이는 표시, 선택 동의를 넣고 동의 문서를 `consent-v5`로 올린 것이다(`b67fb85b`, `8eab211c`, `adb364ba`). 이 PC에 덮어쓰기 설치해 Codex 대화와 같은 PC의 수집 서버로 다음을 확인했다(대기 시간은 기본값 10분 그대로 두었다). 처음 세 항목은 `b67fb85b` 빌드에서, 나머지는 `adb364ba` 빌드에서 봤다. 두 빌드의 차이는 부탁 종류를 가르는 규칙과 표시 칸의 너비뿐이다.

- 예전 동의로 켜 둔 스레드는 꺼진 채로 시작하고, 다시 켜면 `consent-v5` 동의 화면이 뜬다. 확인 문장에 대한민국 거주와 만 14세 이상이 들어 있다.
- 직접 친 글은 대기 목록에 "함께 가는 기록"(몇 번째 글, 앞 글과의 간격, 부탁의 종류, 길이, 글자 종류)과 함께 들어간다. 기록에는 `format: 1`, `termsId`, `context`, `ref`가 붙는다.
- 대기 글에 표시(조금 풀림, 쉬움)를 붙이자 대기 끝(01:44:39Z)에서 1분 안에 글과 표시 기록이 함께 수집 서버에 도착했다(수신 01:44:58Z). 학습용 묶음 `train-1`에는 글만 실리고 표시는 실리지 않았다.
- "출력해 줘", "넣어 줘" 같은 부탁이 "써 달라는 글"로 갈린다. 표시 칸의 글자가 잘리지 않는다.
- 보낸 글의 상태가 "보관 중"과 "데이터 모음 train-1에 실림"으로 나온다.
- "동의 철회"를 누르자 수집 서버 원장에 이 기기에서 보낸 기록 전부의 철회 요청과 본문 삭제가 남았다.
- 설정의 "더 보태기(선택)"에 AI의 답변(꺼짐, 바꿀 수 없음), 대화의 글 묶기, 새 자료 만들기, 공개 자료, 나에 대해 알려 주기가 나온다.

개발용 실행(소스)에서만 확인한 것: 선택 동의를 켠 뒤 기록에 `scopes`가 붙는 것, 직업군 값이 `/v1/profile`로 가고 동의 철회 때 서버에서 지워지는 것. 확인하지 못한 것: 수집 서버에 닿지 못한 상태에서 동의를 철회한 뒤 다음 연결 때 삭제 요청이 먼저 가는 흐름(코드와 단위 시험으로만 봤다), 답변을 함께 담는 둘째 형식(등록된 모델이 없어 쓰이지 않는다).

2026-12-15 06:46에 이 저장소의 `391d14a1` 커밋으로 `release/Dureon-0.1.14-x64.exe`(223,581,042바이트, 서명 없음)를 만들었다. SHA-256은 `DD7FCEA15D6E1794BD1D595967DA89333DBB74490AF8EA658C60BC6FF36F2C5C`이다. 이 빌드는 아래 `c60f83d8` 빌드에서 보내는 흐름을 바꾼 것이다(`a403ce9b`, `391d14a1`). 하루를 기다린 뒤 직접 눌러 보내던 것을, 기기의 자동 검수를 통과한 글은 쓴 지 10분 뒤 자동으로 보내고 수집 서버가 받을 때 한 번 더 검수하도록 했다. 이 PC에 덮어쓰기 설치해 Codex 대화와 같은 PC의 수집 서버로 다음을 확인했다(대기 시간은 기본값 10분 그대로 두었다).

- 예전 동의(`consent-v3`)로 켜 둔 스레드는 꺼진 채로 시작하고, 그 동의 아래 대기 항목은 지워진다. 다시 켜면 `consent-v4` 동의 화면이 뜬다.
- 직접 친 글은 대기 목록에 "보내는 시각"(쓴 지 10분 뒤)과 함께 들어가고, 그 시각에서 1분 안에 단추 없이 수집 서버에 도착했다(대기 끝 22:02:19Z, 서버 수신 22:03:16Z).
- 건강 이야기가 든 글은 "건강" 표시와 함께 "허락한 뒤"로 남고, 대화 머리글에 "허락할 글 1건"이 뜬다. "보내도 됨"을 누르자 보내는 시각이 붙었고 그 시각에 자동으로 나갔다.
- 보낸 글의 상태: 처음에는 "보관 중", 수집 서버에서 데이터셋 버전을 만든 뒤에는 "데이터 모음 train-1에 실림"으로 바뀐다. 실린 글을 철회하자 원장에 철회 요청·본문 삭제·점수 조정이 남았다.
- 수집 서버의 검수(서버에 직접 보내 확인): 전화번호와 이메일이 든 글은 가린 내용으로 보관하고 `refined`로 답한다. 가리고 나면 남는 글이 없는 것은 받지 않는다.
- 수집 서버 주소가 없으면(공개 빌드의 상태) 대기 목록의 보내는 시각이 "-"로 나오고, "받는 곳(수집 서버)이 정해지지 않아 아무것도 보내지 않습니다. 여기서 기다리는 글은 7일 뒤 지웁니다."라고 알려 준다.

아래는 이전 빌드들의 기록이다. 그때의 흐름(24시간 대기, "보낼 수 있는 것 보내기", 머리글의 "기부 n건 보내기")은 위 빌드에서 바뀌었다.

2026-12-14 23:44에 이 저장소의 `c60f83d8` 커밋으로 `release/Dureon-0.1.14-x64.exe`(223,571,543바이트, 서명 없음)를 만들었다. SHA-256은 `83584E9349B8CDCE074D88D383F215DE8DBE5FAF813901C61B49CA6A8209C079`이다. 서명하거나 다시 빌드하면 값이 바뀐다. 이 빌드는 `169cfadc` 빌드에서 네 가지를 바꾼 것이다. Claude 로그인 토큰을 읽어 Anthropic 서버를 직접 부르던 원본 기능(사용 한도 재설정 조회와 사용)을 뺐고(`29532343`), 시작 화면과 설정의 개인정보 처리방침 링크를 `https://dureon.ai/privacy.html`로 연결했다(`22f472a0`, 주소는 `e1cabc7e`에서 dureon.ai로 바꿈). 한글은 Pretendard로 그려 원본의 영문과 크기감을 맞췄다(본문 `97491f5d`, 코드 블록 `b95df4e6`). 한국어 화면의 글은 일반 사용자가 읽기 쉽게 고쳤다(`180fe5c7`, `c60f83d8`). 기기는 컴퓨터, 대기열은 대기 목록, 항목은 글로 적는다. 덮어쓰기 설치, 첫 화면, 시작 화면의 처리방침 링크 주소, 한글 글꼴까지 다시 확인했고, 아래 기부 흐름은 `169cfadc` 빌드에서 확인한 내용이다.

이 설치 파일을 Windows 11 PC에 실제로 설치해서 확인한 것:

- 무인 설치(`/S`), 덮어쓰기 설치, 제거. 사용자 단위로 `%LOCALAPPDATA%\Programs\donation-client`에 들어가고, 시작 메뉴와 바탕 화면에 바로가기가 생긴다. 사용자 PATH는 바뀌지 않는다.
- 제거하면 설치 폴더, 바로가기, 제거 항목, `donation-client://` 링크 등록이 지워진다. 데이터 폴더(`~/.donation-client`)와 브라우저 프로필(`%APPDATA%\donation-client`), 업데이트 캐시(`%LOCALAPPDATA%\donation-client-updater`)는 남는다. 데이터 폴더에 기부자 키가 있어서 일부러 남긴다.
- 한국어 Windows에서 한국어 화면으로 시작하고, 데이터가 `~/.donation-client`에 쌓인다.
- Codex 대화로 기부 흐름 전체. 24시간 대기는 `state.json`의 `holdMs`를 0으로 둔 시험용 데이터 폴더로 건너뛰었고, 수집 서버는 `packages/donation/src/collector/main.ts`를 같은 PC에서 띄웠다.
  - 동의: 내 대화로 만든 예시를 보여 주는 동의 화면이 뜨고, 본인 확인 칸을 체크해야 동의 버튼이 눌린다. 예전 동의 버전으로 켜 둔 스레드는 꺼진 채로 시작하고 다시 동의를 받는다.
  - 수집 범위: AI 답변과 붙여 넣은 글은 빠지고 직접 친 글만 대기 목록에 들어간다. 스레드마다 무작위 ID가 붙고, 기부를 껐다 켜면 새 ID가 된다.
  - 가리기: 전화번호, 이메일, 주소, 링크, 비밀값, 주민등록번호, 카드번호, 계좌번호, IP 주소, 폴더 경로의 사용자 이름.
  - 스레드에서 기부를 끄면 그 스레드의 대기 항목이 이 기기에서 지워진다.
  - 수집 서버 주소: `https://`가 아닌 주소는 저장하지 않는다(같은 PC 주소는 예외). 서버에 닿지 못하면 이유를 알려 주고 대기 항목을 그대로 둔다.
  - 보내기, 수집 서버 저장, 모두 철회(서버 본문 삭제와 점수 취소가 원장에 남는다), 동의 철회(동의·스레드 설정·대기 항목이 모두 지워진다).
- 2026-12-07 추가 기능(04:06 빌드로 확인하고, 04:16 최종 빌드에서는 바뀐 제목 하나만 다시 봤다):
  - 동의 화면이 `consent-v3` 문구(가리는 범위, 민감 항목, 유상 제공, 사람 검수)로 바뀌고, 예전 동의로 켜 둔 스레드는 다시 동의를 받는다.
  - "고객 ○○○ 님", "사번은 ○○"을 `[이름]`, `[식별번호]`로 가린다. 건강 이야기가 든 항목은 "건강" 표시와 함께 대기 목록에 남고, "보낼 수 있는 것 보내기"를 눌러도 가지 않는다. "보내도 됨"을 누른 뒤에 보내진다.
  - 보낸 항목 목록에 나타나고, 항목별 "철회"로 서버 본문이 지워진다(원장에 철회·삭제 기록). 수집 서버 접근 기록에는 시각·경로·결과만 남는다.
  - 기부 제외 폴더: 상대 경로는 저장하지 않고 안내 문구를 띄운다. 스레드가 있는 폴더를 넣으면 그 스레드의 기부가 꺼지고, 다시 켜려 하면 "이 스레드는 기부할 수 없습니다" 창이 뜬다.
- 2026-12-08 추가 기능(06:27 빌드에 설치해 확인했다. 06:35 최종 빌드는 머리글 숫자 계산만 다르고, 이 빌드에서도 메시지를 보낸 지 4초 안에 "기부 1건 보내기"가 뜨고 머리글에서 보내지는 것까지 다시 확인했다):
  - 대화 머리글에서 바로 기부를 켜고 보낸다. 기부 중인 대화에는 "기부 중" 표시가 붙고, 보낼 수 있는 항목이 있으면 "기부 n건 보내기", 아직 기다리는 항목만 있으면 "n개 대기 중"(누르면 설정 → 데이터 기부)이 뜬다.
  - 직접 친 메시지를 보내면 몇 초 안에 머리글 숫자가 바뀐다. 첫 메시지를 보내기 전의 새 대화에서 "기부 켜기"를 누르면 언제 켤 수 있는지 안내한다.
  - 머리글에서 4건을 보내고 "기부 4건을 보냈습니다" 알림을 확인했다. 설정의 보낸 항목에 4건이 나타났고, 그중 하나를 철회하자 수집 서버 원장에 철회 요청·본문 삭제·점수 취소가 남았다.
  - 설정 → 데이터 기부가 지금 보낼 수 있는 건수나 다음에 보낼 수 있는 시각을 알려 주고, 보낼 것이 없으면 보내기 버튼을 막는다.
  - 붙여 넣은 글은 6글자 조각으로 기억해서 뺀다. 예전에 붙여 넣은 글과 공백을 빼고 6글자 이상 겹치는 부분은 직접 쳐도 빠질 수 있다.
- Antigravity 제공자를 추가하면 앱이 런타임을 내려받아 `~/.donation-client/tools/antigravity-acp` 아래에 설치한다. 내려받은 실행 파일의 서명이 Google LLC로 유효한 것까지 확인했다.

확인하지 못한 것: Claude Code와 Antigravity 대화의 기부 흐름(둘 다 이 PC에서 로그인 전이다), 약관상 모으지 않는 제공자의 스레드에서 뜨는 안내 화면(단위 테스트로만 확인했다), 서명된 설치 파일, 다른 Windows 버전.

화면 기록은 `release/verify/`에 있다. `consent.png` 말고는 시험한 PC의 이름이 찍혀 있으니 밖에 쓰지 않는다.

빌드가 `EBUSY`로 멈추던 문제는 `scripts/prepare-server-compile-cache.cjs`에서 고쳤다. 서버 컴파일 캐시를 만든 직후 Windows가 실행 파일을 잠깐 잡고 있어서 다음 단계가 실패했고, 지금은 파일이 풀릴 때까지 기다린다.

필요한 것: Rust(`x86_64-pc-windows-msvc` 대상), Python 3, Visual Studio Build Tools(C++ 도구와 Windows SDK), 그리고 PATH에 `vp`와 `pnpm`. 빌드 중에 electron-builder가 NSIS와 7zip을 자기 캐시(`%LOCALAPPDATA%\electron-builder\Cache`)로 내려받는다.

```sh
cargo build --locked --release --manifest-path native/resource-monitor/Cargo.toml --target x86_64-pc-windows-msvc
T3CODE_DESKTOP_REUSE_RESOURCE_MONITOR=true node scripts/build-desktop-artifact.ts --platform win --target nsis --arch x64
```

- 첫 줄은 리소스 모니터를 먼저 빌드한다. 둘째 줄의 환경 변수는 그 결과를 재사용하게 한다. 이 변수 없이 돌리면 스크립트가 Visual Studio의 Spectre 라이브러리 구성 요소까지 요구하는데, 이 빌드에는 없어도 됐다.
- 결과는 `release/`에 나온다. 설치하면 `%LOCALAPPDATA%\Programs\donation-client`에 들어간다.
- 패키징 결과의 파일 수 한도(`WINDOWS_PACKAGED_PAYLOAD_FILE_LIMIT`)를 80에서 160으로 올렸다. 원본 최신 커밋이 추가한 서버 컴파일 캐시가 파일 46개를 더해 원본 한도로는 검증에서 멈춘다.
- 서명이 없어서 내려받아 실행하면 Windows SmartScreen 경고가 뜬다. 배포하려면 코드 서명 인증서가 필요하다(`--signed`, Azure Trusted Signing 설정).

## macOS 설치 파일 만들기

macOS용 설치 파일(`.dmg`)은 아직 만들어 보지 못했다. 이 저장소 작업은 Windows PC에서 했고, macOS 빌드는 macOS에서만 된다. 아이콘을 바꾸는 `sips`와 `iconutil`, 받아쓰기 도우미를 컴파일하는 Xcode 26 이상이 필요하기 때문이다. 앱 이름, 앱 ID, 링크 주소, 설치 화면 문구는 macOS 쪽도 이미 이 포크 것으로 바뀌어 있다.

만드는 방법은 두 가지다.

**Mac에서 직접 만들기.** Xcode 26 이상(명령줄 도구 포함), Rust, PATH에 `vp`와 `pnpm`이 필요하다.

```sh
rustup target add aarch64-apple-darwin x86_64-apple-darwin
vp install
vp run dist:desktop:dmg:arm64   # Apple 실리콘 Mac용
vp run dist:desktop:dmg:x64     # Intel Mac용
```

결과는 `release/Dureon-<버전>-arm64.dmg`와 `release/Dureon-<버전>-x64.dmg`다.

**Mac 없이 만들기.** `.github/workflows/fork-desktop.yml`이 GitHub의 macOS 러너에서 같은 빌드를 돌린다. 이 저장소를 자체 GitHub 저장소에 올린 뒤 Actions → "Fork desktop build" → Run workflow를 누르면 macOS arm64, macOS x64, Windows x64, Linux x64(AppImage) 설치 파일과 SHA-256 값이 실행 결과의 Artifacts에 14일 동안 남는다. 워크플로는 아무 데도 게시하지 않는다. 릴리스에 올리는 일은 사람이 따로 한다.

- 2026-12-15에 `677c372c` 커밋으로 처음 끝까지 돌렸다(실행 49453663888). 네 작업이 모두 성공했고 결과물은 2026-12-29까지 그 실행의 Artifacts에 남는다.
- 같은 날 macOS 두 파일과 Linux 파일을 `v0.1.14-beta.8` 릴리스에 "실제 기기 확인 전"이라고 표시해 올렸다. 올린 뒤 GitHub가 계산해 보여 주는 SHA-256 값이 아래 해시와 같은지 확인했다. 홈페이지의 내려받기에는 실제 기기에서 확인한 뒤에 올린다. 러너에서 만든 Windows 파일은 올리지 않았다(릴리스의 Windows 파일은 이 PC 빌드 그대로다).
  - `Dureon-0.1.14-arm64.dmg` SHA-256 `fce2b5758d6a091091787ccbc52fc32d61a92f05bea72d33c8a3ea51dd7e6266`
  - `Dureon-0.1.14-x64.dmg` SHA-256 `3acec0331ec312434db42d66bb942af0c65fef239d27dfa48a8e0fa31f5a8a6c`
  - `Dureon-x86_64.AppImage` SHA-256 `4406f1e2e56cec96c87ddbb705ad5741ce9d3dd518f74ad39c37059a60a61d85`
  - `Dureon-0.1.14-x64.exe` SHA-256 `227785e998aeb0cedaeb78e34ecc08a638fc5961294b2ef4d63a858688ae2881` (러너에서 새로 만든 것이라 릴리스에 올린 이 PC 빌드와 해시가 다르다)
- 2026-12-15 저녁에 `1a91191b` 커밋(작은 화면에서 처음 창을 줄이는 수정)으로 다시 돌렸다(실행 49512026217). macOS x64 작업이 서버 컴파일 캐시를 만드는 단계에서 시간 초과(`spawnSync … ETIMEDOUT`)로 한 번 실패했고, 그 작업만 다시 돌려 성공했다. 네 파일을 `v0.1.14-beta.9` 릴리스에 올렸다. 이번에는 Windows 파일도 러너에서 만든 것이다. 이 PC(Windows 11)에 설치해 열리는 것을 확인했고, 처음 창 크기를 쟀다(1920×1080 화면: 100%에서 1116×788, `--force-device-scale-factor=1.5`에서 1558×889, 고치기 전 1672×1043). macOS·Linux 파일은 이번에도 "실제 기기 확인 전"이다. 베타 8 릴리스에는 새 판 안내를 붙였다.
  - `Dureon-0.1.14-x64.exe` SHA-256 `f5c945aa2d59f08cbcc9e57523b8febf89efd95f732f8da1a33f66bcf4c2e661`
  - `Dureon-0.1.14-arm64.dmg` SHA-256 `9e065235894d2c3182a7133e5bfaaa7ca42cf08bb70c3df06731c2799f7fff76`
  - `Dureon-0.1.14-x64.dmg` SHA-256 `dc0fa040c7769ed6214ce816b42b9dcdd2defbf4d84849dff3990811beeb06dd`
  - `Dureon-x86_64.AppImage` SHA-256 `f30db15cb3c26f830213285a2c3075b38bf338152308fb4e8158ab7dc2348364`
- 2026-12-16에 `fe66045e` 커밋(받는 곳·보유 기간 표시, 민감 글 별도 동의, 받는 주소 고정, `consent-v6`)으로 돌렸다(실행 49719801399). macOS x64 작업이 이번에도 같은 시간 초과로 한 번 실패했고, 그 작업만 다시 돌려 성공했다. 네 파일을 `v0.1.14-beta.10` 릴리스에 올렸다. Windows 파일은 이 PC(Windows 11)에 설치해 실제 수집 서버로 보내기와 철회까지 확인했다. macOS·Linux 파일은 이번에도 "실제 기기 확인 전"이다. 베타 9 릴리스에는 새 판 안내를 붙였다.
  - `Dureon-0.1.14-x64.exe` SHA-256 `7b36af220ac0388bce46472d38dd9fac9074f77e018ee88ebad32de51c9e8ac2`
  - `Dureon-0.1.14-arm64.dmg` SHA-256 `951e6fc68aae8f972c287afc0dda49d30e4e2f7c63e0c1a6a50db95891283620`
  - `Dureon-0.1.14-x64.dmg` SHA-256 `339441a233a500e01f8fa358ce6f75cbaa6fcbf467e55669c5638308e2c253a4`
  - `Dureon-x86_64.AppImage` SHA-256 `365f67fce11d0b845943698f4b9f8d4c2e072d6d14bfb73d4b90f0b24b76a5d4`
- 2026-12-17에 `fork-smoke.yml`로 `v0.1.14-beta.10` 릴리스의 네 파일을 러너에서 내려받아 열었다(실행 49938369329, 모두 성공). macOS 26 arm64, macOS 15 arm64, macOS 15 Intel, Ubuntu 24.04, Windows Server 2025에서 첫 화면이 나오고 설정의 데이터 기부 화면에 `collect.dureon.ai`가 보였다. macOS 파일은 임시 서명(adhoc)이라 `spctl`이 거절한다. 러너에서는 격리 표시가 없어 그대로 열리지만, 브라우저로 받은 사람은 "그래도 열기"를 거쳐야 한다. Ubuntu 24.04에는 libfuse2가 기본으로 없어 `libfuse2t64`를 설치해야 AppImage가 열린다(샌드박스는 끄지 않고 열렸다). 개인이 쓰는 Mac·Linux 컴퓨터에서는 아직 열어 보지 못했다.
- 2026-12-21에 `e4e13991` 커밋(화면 언어를 영어·한국어·일본어·중국어 간체로 줄임, 문서 미리보기의 한중일 글꼴은 한국어 글꼴 하나만 실음, patches 폴더와 `.pdb` 파일을 포장에서 뺌)으로 돌렸다(실행 50700772093). Windows 설치 파일이 223,574,213바이트에서 192,920,232바이트로, 설치 뒤 크기가 약 700MB에서 약 638MB로 줄었다. 언어와 군더더기만 뺀 `0ba52110` 빌드(실행 50699446572)는 약 206MB였으므로 줄어든 것의 대부분은 글꼴이다. 해시는 Windows `c7dacbdff84c135fa194f56efdcd7a498b6ed49496e03c3263772f6facb7cb89`, macOS arm64 `486005879832dc7254747aa6b15dfa287512cde0f7827d01c1c06b4a24c24a3b`, macOS x64 `f7ebf1f2a745b5c1e4170acc920f0dd09f4fa7beb7fa475b8d430aa15cc3bedf`, Linux `5da2e988f5636e5b03b918e1f896e4ff224072de2a231cd1db345d855440785f`. `v0.1.14-beta.11`로 올린 네 파일을 `fork-smoke.yml`로 러너에서 열었다(실행 50704213724, 모두 성공).
- 만들어지는 것까지만 확인했다. macOS 판과 Linux 판은 실제 기기에서 열어 보지 못했다. macOS 판은 서명 없이 만든 것이다(아래 "서명과 공증").
- 첫 실행(`58f2aea8`)에서는 Linux 작업만 멈췄다. electron-builder가 `homepage` 없이는 AppImage와 deb를 만들지 않아서였고, `scripts/build-desktop-artifact.ts`의 stage `package.json`에 `homepage`를 넣어 고쳤다.
- 이 저장소는 2026-12-14 특허 출원 뒤에 공개했다. 공개 저장소에서는 GitHub가 제공하는 표준 러너를 무료로 쓴다. 2026-12-15에 저장소의 Actions를 켜고, 원본에서 온 워크플로 30개는 저절로 돌지 않게 하나씩 꺼 두었다(Actions → 워크플로 → Disable workflow). 지금 켜져 있는 것은 "Fork desktop build" 하나다. 원본을 새로 합치면 새 워크플로가 켜진 채 들어올 수 있으니 합친 뒤 목록을 다시 본다.

**서명과 공증.** 서명하지 않은 앱은 내려받은 Mac에서 바로 열리지 않는다. macOS가 실행을 막고, 이용자가 시스템 설정 → 개인정보 보호 및 보안에서 "그래도 열기"를 눌러야 한다. 배포하려면 Apple Developer Program(연 99달러)에 가입해 Developer ID Application 인증서와 App Store Connect API 키를 받아야 한다. 저장소 Secrets에 아래 다섯 값을 넣으면 워크플로가 서명과 공증까지 한다.

| Secret             | 값                                     |
| ------------------ | -------------------------------------- |
| `CSC_LINK`         | 인증서(`.p12`)를 base64로 바꾼 문자열  |
| `CSC_KEY_PASSWORD` | 인증서를 내보낼 때 정한 암호           |
| `APPLE_API_KEY`    | App Store Connect API 키(`.p8`)의 내용 |
| `APPLE_API_KEY_ID` | 그 키의 ID                             |
| `APPLE_API_ISSUER` | 그 키의 발급자 ID                      |

원본은 서명 빌드에 원격 접속용 passkey 프로비저닝 프로필을 반드시 요구한다. 이 포크는 원격 접속이 없어서, 그 값이 하나도 없으면 passkey 없이 서명하도록 바꿨다(`scripts/build-desktop-artifact.ts`의 `hasMacPasskeySigningInputs`). 서명된 macOS 빌드는 아직 만들어 보지 못했다.

**첫 macOS 빌드에서 확인할 것.** Windows에서 확인한 항목을 그대로 다시 본다.

- 한국어 macOS에서 한국어 화면으로 시작하고 데이터가 `~/.donation-client`에 쌓이는지.
- Codex 대화로 기부 흐름 전체(켜기, 동의 화면, AI 답변 제외, 개인정보 치환, 전송 대기, 보내기, 모두 철회).
- `donation-client://` 링크가 이 앱으로 열리는지, 원본 T3 Code가 깔린 Mac에서 서로 덮어쓰지 않는지.
- 아이콘과 설치 화면(DMG 창)의 모양.
- 받아쓰기 도우미는 macOS 26 이상에서만 동작한다. 그보다 낮은 macOS에서 앱이 뜨는지 따로 본다.

## 아직 바꾸지 못한 것

- 아이콘은 모두 하트 표식으로 바꿨다. macOS용 `.icns`는 저장소에 없고 macOS 빌드가 `*-macos-1024.png`에서 만든다. 다만 PNG는 Icon Composer 프로젝트에서 내보낸 것이 아니라 직접 그린 것이라, macOS에서 `vp run icons:check`는 맞지 않는다고 나올 수 있다.
- 모바일 앱(`apps/mobile`, `apps/mobile-nitro`), 마케팅 사이트(`apps/marketing`), `docs/`의 원본 브랜드. 이 포크는 이 부분을 배포하지 않는다.
- 개인정보 처리방침: 게시용은 홈페이지의 `privacy.html`이고 앱의 시작 화면과 설정이 `https://dureon.ai/privacy.html`로 연결한다(`apps/web/src/legalLinks.ts`). 홈페이지를 올리기 전에는 이 링크가 열리지 않는다. [PRIVACY.md](./PRIVACY.md)는 그 문서의 초안이다. 운영자 정보, 보유 기간, 제공받는 자 같은 빈칸은 수집을 시작하기 전에 채우고 변호사 검토를 거친다.
- 배포 전에 채워야 하는 그 밖의 주소: 릴리스 페이지, 사용 설명서.
- macOS·Linux 빌드는 이 저장소에서 만들어 보지 못했다(Windows PC에서 작업했다). macOS는 위 "macOS 설치 파일 만들기"대로 만든다. 식별자는 테스트가 덮는 범위까지 바꿨다. Linux 화면 캡처 도우미 가운데 Rust로 된 두 개(`native/kde-snap-shot`, `native/hyprland-snap-shot`)는 Windows에서 `cargo check --locked --tests --target x86_64-unknown-linux-gnu`로 컴파일 검사만 통과시켰고, GNOME 확장(`apps/desktop/gnome-extension`)은 자체 단위 테스트만 돌렸다. 어느 것도 실제 Linux 데스크톱에서 실행해 보지는 못했다. macOS나 Linux 빌드를 내기 전에 해당 운영체제에서 빌드와 테스트를 돌려야 한다. `packaging/aur`의 Arch 패키지 정의는 원본 것 그대로이고 쓰지 않는다.
- 명령줄 이름은 원본과 같은 `t3`이다. 그래서 자동으로 PATH에 넣지 않는다. 환경 변수 이름(`T3CODE_*`), 앱 제어용 파이프 이름, 사용자 에이전트 문자열 같은 내부 이름도 원본 것 그대로다. 이 이름들은 운영체제에 등록되지 않거나 데이터 폴더별로 따로 만들어진다.
- 설치 프로그램의 게시자 표시는 임시로 `Dureon`이다(`scripts/build-desktop-artifact.ts`의 `author`). 운영자 이름으로 바꾸고 코드 서명을 해야 Windows가 "알 수 없는 게시자" 경고를 띄우지 않는다.
- 원격 접속(T3 Connect) 화면에 남은 원본 주소: 문제 해결 문서 링크와 원본 계정 페이지 안내. 원격 접속이 잠겨 있어 이 화면은 열리지 않는다. 원본 설치 스크립트 주소와 원본 npm 패키지를 실행하게 하는 안내(`npx t3@<버전>`, `npx t3@latest`, `sudo npx t3 browser setup`)는 뺐다.
- 자체 호스팅 앱이 생기면 `VITE_HOSTED_APP_URL`(웹)과 `T3CODE_HOSTED_APP_URL`(서버)로 지정한다. 그 전까지 복사한 스레드 링크는 앱 안에서만 쓸모가 있다.
- `t3 triage`의 지침 문서(`apps/server/src/triage/triagePrompt.ts`)는 원본 저장소 기준 그대로다. 자체 저장소가 생기면 지침을 고쳐 쓰고 빌드에서 다시 켠다.
- 원격 접속(T3 Connect)은 빌드 값이 비어 있어 동작하지 않고 기본 내장 제한으로도 잠겨 있다. `.env.example`의 원본 값은 주석 처리했다. `.env`를 만들 때 원본 값을 넣지 않는다.

원본 README는 [docs/UPSTREAM_README.md](./docs/UPSTREAM_README.md)에 그대로 두었다.
