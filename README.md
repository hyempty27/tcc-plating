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

## 면용량별 이미지 figure
- 원하는 면용량(mAh/cm²), charge 후 시간 또는 시각을 쉼표로 입력하면 가장 가까운 사진을 골라 전압 곡선 위에 화살표로 붙임
- 면용량: 전극 면적(cm²)을 넣으면 cycler 전류 |I| 적분 ÷ 면적, 아니면 전류밀도 j × charge 후 시간
- ROI crop, scale bar, plating 영역 overlay 선택. PNG 3배 해상도 저장

## 영상 (타임랩스)
- 폴더만 골라도 재생 가능. 구간(charge 후 min), 사진 간격, fps, 크기(960/1920), ROI crop 선택
- 시각·charge 후 시간·면용량·coverage 글자, scale bar, ROI 윤곽, plating 영역 overlay(분석 후)
- **MP4로 저장**: WebCodecs H.264 + mp4-muxer, 실시간보다 빠르게 인코딩. 미지원 브라우저는 MediaRecorder로 대체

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
- `js/movie.js` 영상 재생/저장
- `vendor/plotly-2.35.2.min.js`, `vendor/mp4-muxer-5.1.5.mjs` (MIT), `vendor/xlsx-0.18.5.full.min.js` (Apache-2.0, cycler Excel 읽기)

## 확대 영역 (분석 ROI와 별도)
- 노란 선 = 분석 ROI (바꾸면 Run analysis 다시 필요), 하늘색 점선 = 확대 영역 (다시 Run 필요 없음).
- 확대 영역의 coverage는 기존 onset map에서 바로 다시 계산돼 Overview, Frame viewer, coverage 그래프, per-frame CSV(`zoom_coverage_pct`)에 나와요.
- 영상과 figure의 "자르기"에서 없음 / 분석 ROI / 확대 영역을 고를 수 있어요.
- 확대 영역이 분석 ROI나 마스크 밖으로 나가면 그 부분은 계산에서 빠지고 경고가 떠요.
- 작은 blob 제거(min blob size)는 전체 영역 기준으로 이미 적용된 결과를 써요.
