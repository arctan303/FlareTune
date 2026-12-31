# FlareTune 빠른 시작

[한국어](quickstart.ko.md) · [English](../README.en.md) · [简体中文](../README.md)

FlareTune은 Cloudflare에서 동작하는 **개인 스트리밍 미디어 허브**입니다. Workers가 서버와 웹 플레이어를 제공하고, D1에 메타데이터, 비공개 R2에 오디오와 커버를 저장하므로 VPS를 운영할 필요가 없습니다. 직접 업로드한 음악과 관리자가 활성화한 외부 음원(예: YouTube Music)을 하나의 라이브러리로 통합해 웹과 [Windows / Android 클라이언트](https://github.com/arctan303/FlareTune-Client/releases)에서 같은 인스턴스 주소로 로그인해 감상할 수 있습니다.

1. Cloudflare 계정을 준비하고 R2를 활성화한 뒤 [Deploy to Cloudflare](https://deploy.workers.cloudflare.com/?url=https://github.com/arctan303/FlareTune)로 독립 리소스를 생성·연결합니다.
2. 32자 이상의 무작위 `SETUP_SECRET`를 설정하고 안전하게 보관합니다.
3. 배포된 URL을 열어 시크릿을 검증하고 첫 관리자 계정을 생성합니다.
4. 웹에서 「설정 → 사이트 관리 → 라이브러리 관리」를 열고 「곡 업로드」를 선택해 사용 권한이 있는 곡을 추가합니다. 외부 음원은 「서비스 및 음원 → 라이브러리 소스」에서 연결할 수 있습니다.

R2 Standard는 월 10 GB-month 무료 한도를 제공하지만, 계정 전체 사용량·요청량 및 선택 기능에 따라 비용이 발생할 수 있습니다. 자세한 내용은 [배포 및 요금 안내(영문)](https://flaretune.arcinks.com/en/docs/deployment/)를 확인하세요. 처음 설치할 때는 빈 D1 데이터베이스를 사용합니다.

전체 가이드(영문): [사용 안내](https://flaretune.arcinks.com/en/docs/using-flaretune/) · [배포](https://flaretune.arcinks.com/en/docs/deployment/) · [관리](https://flaretune.arcinks.com/en/docs/administration/) · [서드파티 클라이언트](https://flaretune.arcinks.com/en/docs/subsonic/)
