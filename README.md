# 미리봄

고개를 좌우로 돌리는 영상을 찍으면, 그 실제 장면을 손가락으로 돌려 보며 성형수술 5가지와 피부 시술 5가지를 mm·cc·도·U·회·샷 단위로 조정하는 웹 앱입니다. 서버가 없고 모든 처리는 브라우저 안에서 끝납니다.

화면에 보이는 것은 언제나 본인이 찍힌 사진입니다. 장면들에서 얼굴의 3D 형태를 재지만 그 3D 모형은 보여 주지 않고, 수술로 피부가 움직이는 양을 각 장면에 옮기는 데만 씁니다. 찍지 않은 각도는 만들어 내지 않습니다. 정면 사진만 있으면 정면 결과만 나오고, 완전한 옆모습(약 90°)은 사진을 따로 올려야 합니다.

```sh
npm install
npm run dev        # http://localhost:5173
npm run build      # dist/ – 어느 폴더, 어느 정적 호스팅에서도 동작
npm test           # 수술 모델·복원 단위 시험
npm run test:e2e   # dist를 실제 브라우저로 시험 (Playwright, 카메라 시험은 ffmpeg 필요). 이름을 붙이면 그 시나리오만
```

카메라는 HTTPS 또는 localhost에서만 열립니다. `main`에 푸시하면 GitHub Actions가 빌드와 단위 시험을 거쳐 GitHub Pages에 배포합니다(`.github/workflows/deploy.yml`).

## 구조

| 위치 | 하는 일 |
| --- | --- |
| `src/vision` | MediaPipe Face Landmarker로 478개 점 검출, 촬영 안내, 영상에서 5°마다 가장 선명한 장면 선택(`capture.ts`). 눈꺼풀 선과 홍채 윤곽은 `eyes.ts`가 사진에서 직접 찾아 다듬음. 완전한 옆모습은 얼굴 인식 모델이 정확하지 않아 `profile.ts`가 윤곽선을 직접 따라가 코끝·입술·턱끝을 잽니다 |
| `src/core/reconstruct.ts` | 축척(홍채 11.7 mm + 동공 거리 63 mm, PD 입력 시 그 값), 머리 자세, 여러 각도의 삼각측량 |
| `src/core/anatomy.ts` | 항목마다 해부학적 변위장을 한 번 계산해 두고, 결과는 조정한 값을 곱해 더함. 지방은 주입량의 60 %를 실제 부피로 적분해 맞춤 |
| `src/core/measure.ts`, `skinindex.ts` | 계측 14종, 피부 지표 |
| `src/render` | three.js(WebGL2). 장면마다 사진 한 장과 얼굴 표면을 겹쳐 두고, 변위장이 표면과 그 둘레의 사진을 함께 움직임. 피부색을 멜라닌·헤모글로빈·음영 농도로 나누고 네 가지 크기로 걸러 모공·주름·색소·홍조를 따로 줄임 |
| `src/state.ts`, `src/ui` | 상태, 되돌리기, 화면 (Preact) |
| `data`, `tools/assets.mjs` | 원본 모델 파일과, 이를 배포용으로 바꾸는 스크립트. 모델은 JSON(base64)으로, 글꼴은 화면에 쓰는 글자만 남겨 `public/`에 만듦 |
| `tools/lab`, `lab.html` | 개발용 정확도 측정. 빌드에 들어가지 않음 |

새 항목은 `procedures.ts`에 한 줄(범위·단위), `anatomy.ts`에 한 줄(변위장 또는 피부 효과)을 더하면 화면과 결과지에 함께 나타납니다.

## 정확도

변화량(mm)은 얼굴의 3D 형태를 얼마나 정확히 쟀는지에 달려 있습니다. 형태를 아는 3D 두상 10개를 70 cm 거리에서 촬영한 것처럼 그려 전체 과정을 통과시킨 결과입니다(`node tools/lab/accuracy.mjs 0,1,2 700`, 개발 서버 필요).

| 평균 표면 오차 | 전체 | 코 | 턱끝 |
| --- | --- | --- | --- |
| 정면 1장 | 1.6 mm | 1.5 mm | 2.4 mm |
| 정면 + 좌우 35° 사진 | 0.9 mm | 0.9 mm | 0.7 mm |
| 좌우 50°까지 돌린 영상(21장면) | 1.1 mm | 1.0 mm | 1.0 mm |

- 합성 두상으로 잰 값이며 실제 사람의 3D 스캔이나 수술 결과와는 비교하지 않았습니다. 촬영 과정도 합성 두상 영상과 가상 카메라로만 시험했습니다.
- 40°를 넘으면 얼굴 인식 점이 부정확해져서, 그 장면은 보여 주기만 하고 형태를 재는 데는 거의 쓰지 않습니다.
- 옆모습(약 90°) 사진은 윤곽선을 그대로 잽니다. 사진이 정확한 90°라고 가정하므로 위 표에는 포함되지 않았습니다.
- 50 cm보다 가까운 셀피는 원근 왜곡으로 오차가 커집니다(1장 약 1.9 mm).
- 45° 이상 돌린 장면에서 콧대를 크게 높이면, 코에 가려 있던 뺨과 눈 안쪽은 사진에 없는 부분이라 확대했을 때 경계가 조금 보일 수 있습니다.
- 변위장과 횟수별 반응 곡선은 해부학과 통상적인 계획 범위를 바탕으로 만든 모델이며, 임상 데이터로 학습하거나 검증한 것이 아닙니다. 진단·치료 목적으로 쓰려면 의료기기 인허가와 임상 검증이 필요합니다.

## 개인정보

사진과 영상은 기기 밖으로 나가지 않고 저장되지 않습니다. MediaPipe는 원래 사용 통계(OS, 호출 횟수, 처리 시간)를 Google로 보내는데, `vite.config.ts`가 빌드할 때 이 전송을 제거합니다. 라이브러리가 바뀌어 제거할 수 없으면 빌드가 실패하고, e2e 시험은 외부 요청이 하나라도 있으면 실패합니다.

## 사용한 공개 자료

- [MediaPipe Tasks Vision](https://github.com/google-ai-edge/mediapipe) – Apache-2.0
- [ICT-FaceKit](https://github.com/ICT-VGL/ICT-FaceKit) – MIT, 시험과 정확도 측정에 쓰는 두상. 앱에는 들어가지 않음
- [three.js](https://github.com/mrdoob/three.js) – MIT · [Preact](https://github.com/preactjs/preact) – MIT
- [Pretendard](https://github.com/orioncactus/pretendard) – OFL-1.1
- 예시 얼굴 두 사람(`public/samples`, 첫 화면 이미지)은 프로젝트 소유자가 제공한 AI 생성 이미지로, 실제 인물이 아닙니다. 시험용 얼굴 `test/fixtures/older.jpg`는 [SFHQ](https://github.com/SelfishGene/SFHQ-dataset)(MIT)의 합성 이미지입니다
