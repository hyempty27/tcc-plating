# TCC · operando Li plating image analysis (web)

Leica 광학현미경 operando 이미지(15 s 간격, ~24 h, ~5,760장)에서 Li plating이
**언제, 어디서** 시작되고 퍼지는지 분석하는 정적 웹앱.

- **이미지는 서버로 올라가지 않음.** 브라우저가 로컬 폴더를 직접 읽고 Web Worker 안에서 처리.
- 빌드 단계 없음 (HTML + ES modules). Vercel에 그대로 배포.
- 권장 브라우저: Chrome / Edge (폴더 선택 `webkitdirectory`, `createImageBitmap` resize 사용).

## 사용
1. **이미지 폴더 선택**: `Leica_YYYY-MM-DD HHMMSS.jpeg` 파일들 (+ `.metadata`가 있으면 µm/px 자동 입력)
2. (선택) **분석 영역(ROI)**: 미리보기에서 "양극 영역 그리기"로 양극 경계를 클릭해 다각형을 그리면 그 안만 분석. 브라우저에 기억됨
3. 파라미터 확인 후 **Run analysis**
4. Overview / Spatial / Artifact QC / Frame viewer / Cycler sync / Export

## 파이프라인
1. timestamp: 파일명 (없으면 15 s 고정 간격)
2. mask: 우하단 날짜/배율 overlay + 가장자리
3. reference: 처음 N장(기본 20장 = 5 min)의 median, 픽셀별 noise(MAD)
4. drift: reference 대비 phase correlation (FFT, sub-pixel)
5. 조명 보정: frame별 median 정규화
6. 변화: |ΔI/I| > threshold **AND** |z| > threshold가 `persistence` frame 연속 → onset time 기록,
   onset 시점의 부호로 darker / brighter 구분
7. 출력: onset-time map, contrast map, max |ΔI/I| map, plated area(t), region별 area(t),
   x/y profile, 양극 가장자리로부터 거리별 plated %·onset, blob(nucleus) 표, cycler V와 onset 동기화

## Artifact QC
| flag | 기준 | 의심 원인 |
|---|---|---|
| focus | Laplacian variance 25% 이상 하락 | defocus, 셀 팽창/압력 |
| illum | frame 간 global intensity 2% 이상 점프 | lamp, 노출 |
| drift jump | stage 급이동 | registration error |
| global change | 시야 전체 median ΔI/I 증가 | focus, SE 전체 변색 |

## 검증
- 합성 시퀀스(240장, 18 nuclei + drift/lamp/defocus): 17/18 onset을 1 frame(15 s) 이내로 검출,
  artifact 구간 가짜 plating 0. Python 프로토타입과 같은 결과.
- 속도: 240장(4K JPEG) 약 48 s (headless Chromium 기준) → 24 h 약 20분 예상.

## 배포 (Vercel)
Vercel → Add New Project → 이 GitHub repo Import → Framework preset **Other**, build command 없음 → Deploy.

## 파일
- `index.html`, `style.css`
- `js/core.js` 분석 엔진, `js/worker.js` Web Worker, `js/app.js` UI
- `vendor/plotly-2.35.2.min.js` (MIT)
