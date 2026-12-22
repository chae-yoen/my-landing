# Lightroom 연동 조사 결과

조사일: 2026-12-22

표시 뜻

- **공식**: Adobe 문서 원문을 직접 읽고 확인
- **공식(요약)**: Adobe 도움말이지만 자동 접근이 막혀 있어 검색 결과 요약으로만 확인
- **커뮤니티**: Adobe 커뮤니티 답변. Adobe가 보장한 동작은 아님
- **미확인**: 실제 Lightroom에서 시험한 기록이 없음

사용자가 0.3.0에서 라이트룸 연동이 된다고 확인했습니다. RAW, 프리셋 가져오기, 안드로이드 동기화 같은 항목별 결과는 기록이 없습니다.

## 결론

| 방법 | 쓸 수 있나 | 판단 |
|---|---|---|
| 보정값이 담긴 사진 사본을 Lightroom에 추가 | 조건부 | **기본 방식.** 사진마다 다른 값을 넘길 수 있는 유일한 현실적인 길. 실제 앱에서 확인 필요 |
| XMP 프리셋 가져오기 | 가능 | 공통 색감용. 등록만 되고 사진에 저절로 적용되지는 않음 |
| Lightroom Classic 플러그인(SDK) | Classic만 가능 | 일반 Lightroom에서는 쓸 수 없음. Classic을 쓴다면 2차에서 검토 |
| 클라우드 카탈로그 Lightroom API | 불가 | 승인된 파트너 프로그램만 사용 가능 |
| Firefly Services Lightroom API | 불가 | 2026-07-31에 종료됨 |
| Lightroom 내부 데이터베이스 직접 수정 | 하지 않음 | 요청서에서 금지했고 사진 보관함이 망가질 수 있음 |

그래서 버튼 하나로 Lightroom 안까지 자동으로 넣는 기능은 만들 수 없습니다. 지금 방식은 **버튼 한 번으로 전달 폴더를 만들고, Lightroom에서 그 폴더를 한 번 추가**하는 것입니다.

## 근거

**클라우드 API.** Adobe는 이 API가 "available only to entitled partner applications"라고 적고 있습니다. (공식, [시작하기](https://developer.adobe.com/lightroom/lightroom-api-docs/getting-started/))

**Firefly Services Lightroom API.** 2026-07-31에 지원이 끝났고 Photoshop API로 옮기라고 안내합니다. (공식, [종료 공지](https://developer.adobe.com/firefly-services/docs/lightroom/getting-started/deprecation-announcement/))

**Classic SDK.** Lua 플러그인 방식이며 Lightroom Classic용입니다. (공식, [Lightroom Classic SDK](https://developer.adobe.com/lightroom-classic/))

**파일에 담긴 보정값**

- Classic은 JPG·TIFF·PSD·DNG는 파일 안에, 카메라 전용 RAW는 옆의 `.xmp` 파일에 보정값을 저장합니다. 이미 가져온 사진은 [메타데이터 > 파일에서 메타데이터 읽기]로 다시 읽습니다. (공식(요약), [메타데이터 기본](https://helpx.adobe.com/lightroom-classic/help/metadata-basics-actions.html))
- 일반 Lightroom에 RAW와 이름이 같은 `.xmp`를 함께 추가하면 편집이 적용된다는 답변이 있습니다. (커뮤니티, [1](https://community.adobe.com/questions-680/bulk-import-xmp-sidecars-with-raw-910393), [2](https://community.adobe.com/questions-680/import-raw-files-with-xmp-settings-1617205)) 다만 두 번째 글에는 **약 5%만 적용됐다**는 사용자도 있어서 믿고 맡기기 전에 확인이 필요합니다.
- 편집이 담긴 JPG를 다시 가져왔더니 편집이 남아 있었다는 사용자 확인이 있습니다. (커뮤니티, [글](https://community.adobe.com/questions-680/export-original-jpg-and-settings-922911))

**프리셋 동기화.** PC용 Lightroom에 프리셋을 가져오면 같은 계정의 모바일에도 나타납니다. (커뮤니티, [글](https://community.adobe.com/questions-680/how-to-add-presets-to-my-lightroom-account-desktop-and-mobile-1617207). 공식(요약), [모바일 프리셋](https://helpx.adobe.com/lightroom/mobile/work-with-presets/import-and-export-presets.html))

## 파일별 전달 방식

| 원본 | 전달 파일 | 사진 데이터 |
|---|---|---|
| JPG, PNG | 사본 안에 XMP | 다시 압축하지 않음 |
| DNG | 사본 안에 XMP | 그대로 |
| 카메라 RAW (CR3, NEF, ARW 등) | 사본 + 같은 이름의 `.xmp` | 그대로 |
| HEIC, WebP | 품질 97 JPG로 바꾼 사본 안에 XMP | 다시 압축됨 |

RAW의 색온도를 바꾸지 않았거나 촬영 색온도를 알 수 없으면 숫자를 쓰지 않고 "촬영 당시 설정"으로 둡니다.

## 자동으로 확인한 것

- XMP에 쓴 값을 exiftool로 다시 읽었을 때 같음
- JPG·PNG는 픽셀이, DNG는 센서 데이터가 원본과 같음
- 원본 파일의 해시가 바뀌지 않음
- 기존 별점, 키워드, 카메라 정보가 남아 있음

## 직접 확인해야 하는 것

개발 환경에는 Lightroom이 없어서 아래는 시험하지 못했습니다. 프로그램의 [라이트룸 연동 > 테스트 파일 만들기]를 누르면 결과가 흑백으로 확실히 보이는 파일 3개가 만들어집니다.

1. `1_보정값이_담긴_사진.jpg`를 PC Lightroom에 추가했을 때 바로 흑백으로 보이는지
2. 그 사진이 안드로이드에서도 흑백으로 보이는지
3. `3_GGAEBEE_테스트_프리셋.xmp`를 가져와 2번 사진에 적용하면 흑백이 되는지
4. 그 프리셋이 안드로이드에도 나타나는지

1번이 안 되면 프리셋 방식이 대안입니다. 결과를 같은 화면에 기록해 두면 2차 개발의 전달 방식을 거기에 맞춥니다.
