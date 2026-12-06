# Signal Hub

4개 투자 시그널 앱(`Stock Signal`, `Asset Signal`, `DCA Signal`, `Trend Signal`)의 실전 상태를 한 화면에서 확인하는 통합 허브 대시보드(PWA)입니다.

## 특징
- **Zero-Backend**: 별도 구글 시트/GAS 없이 기존 4개 앱의 GAS 및 GitHub Pages 데이터를 직접 조회
- **공통 PIN**: PIN 1회 입력으로 보안 설정된 앱 자동 연동
- **모바일 최적화 PWA**: 2×2(PC) / 1열(모바일) 카드 그리드 및 홈 화면 추가 지원

## 배포 (GitHub Pages)
1. GitHub에 `signal-hub` 레포지토리 생성 후 푸시
2. `Settings` → `Pages` → `main` 브랜치 루트(`/`) 활성화
3. `https://ktm9898.github.io/signal-hub/` 접속 후 상단 `PIN` 입력
