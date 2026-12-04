# 15분 첫 세션 튜토리얼 (TUTORIAL)

> [English](TUTORIAL.md) · **한국어**

**수준: Basic.** SEAM Studio를 처음 켠 사용자가 **Starter (1 TX · 1 RX)** 프로젝트에서
**15분 안에** 씬 탐색 → 재질 지정 → 경로 시뮬레이션 → 라디오맵 → 빔포밍 → 채널 분석 →
디바이스 이동 → 차와 함께하는 시나리오 → 궤적 라이브 레이 → ML 데이터셋 생성까지 한 바퀴
돌아보는 실습 가이드입니다. 단계마다 한 가지 길만 갑니다. 선택 설정, 저장된 config, 이론
설명, HTTP API는 [더 나아가기](docs/guides/going_further.ko.md)에 있습니다.

시작 전에 [INSTALL.md](INSTALL.ko.md)로 설치를 마치고 서버를 띄우세요:

```bash
# Windows
powershell -ExecutionPolicy Bypass -File scripts\start.ps1
# Linux/macOS
bash scripts/start.sh
```

> 이 튜토리얼의 **버튼/탭 이름은 실제 UI 라벨 그대로**입니다(예: `Simulate paths`,
> `Beamforming`, `Analyze`, `Simulate scenario`). Mock 백엔드만으로 전 과정이
> 동작하므로 GPU/Sionna 없이 그대로 따라 할 수 있습니다.
> 여러 섹션과 카드가 접힌 채로 시작합니다. **▸** 가 붙은 제목을 클릭하면 펼쳐집니다.

---

## 0. 앱 열기 (1분)

1. 브라우저에서 **http://localhost:5173** 을 엽니다.
2. 새 브라우저는 **Starter (1 TX · 1 RX)** 프로젝트를 **Basic** 수준으로 엽니다.
   송신기 `tx_001`, 수신기 `rx_001`, 차 `car_001` 이 하나씩 있습니다.
3. 이 브라우저에서 SEAM Studio를 써 본 적이 있다면 **Advanced** 로 열립니다. 툴바에서
   **Basic** 을 누르고, 왼쪽 위 프로젝트 셀렉트에서 **Starter (1 TX · 1 RX)** 를 고르세요.

왼쪽 위의 **Getting started** 카드에는 이 튜토리얼의 짧은 버전이 있습니다. 그대로
따라가거나 **×** 로 닫으세요(툴바의 **?** 가 다시 엽니다).

툴바 오른쪽 상태칩 두 개를 확인하세요:

- **Sionna** / **Mock only** — 레이 트레이싱 백엔드 가용성.
- 제공자 이름 / **AI off** — AI 제안 제공자 상태(옆의 **⚙** 버튼은 AI 설정을 엽니다).

둘 다 Mock/off여도 튜토리얼 전체를 진행할 수 있습니다.

---

## 1. 다섯 가지 모드 둘러보기 (1분)

툴바 가운데 **모드 탭**이 5개 있습니다. 클릭하며 좌/우 패널이 어떻게 바뀌는지
보세요.

![Visual 모드: 씬 트리, 디바이스/액터, 모드 탭 5개가 있는 툴바](docs/images/01_visual_mode.png)
*Starter 프로젝트의 Visual 모드 — 왼쪽에 씬 트리, 툴바에 모드 탭과 상태 칩이 보입니다.*

| 탭 | 하는 일 |
|---|---|
| **Visual** | 텍스처 3D 씬 궤도(orbit)/이동/줌, 오브젝트 픽킹, 씬 트리, 인스펙터. |
| **RF Materials** | RF 재질별 색 오버레이. 선택한 오브젝트에 재질 지정. |
| **Validation** | 씬 검증 경고(미지정 RF 재질, 시각/RF 모순, 두께 누락, 잘못된 메시 참조 등). |
| **AI Assist** | 승인, 거절, 편집을 거쳐야 적용되는 AI 재질 제안. |
| **Results** | 모든 시뮬레이션. **Links**, **Coverage**, **Motion**, **Data**, **All** 탭으로 나뉩니다. |

**Visual** 모드에서 마우스 좌드래그로 궤도 회전, 휠로 줌합니다. 창문(`window_01`)을
클릭하면 인스펙터에 **Visual material**(`blue_glass_pbr`)과
**RF material**(`itu_glass`)이 나란히 표시됩니다.

**Results** 모드의 오른쪽 사이드바에는 **Simulation** 카드와 **Results** 카드가 있고, 그
아래에 **Metrics dashboard**, **Channel analysis**, **ML dataset** 같은 도킹 카드가
있습니다. 카드 헤더 왼쪽의 **▸** 를 누르면 열립니다. 카드를 옮기는 버튼은
[창 한눈에 보기](docs/guides/getting_started.ko.md#창-한눈에-보기)에 설명되어 있습니다.

---

## 2. 재질 하나 지정하기 (2분)

1. **RF Materials** 탭으로 전환합니다.
2. 씬이나 씬 트리에서 도로(`/roads/r01/surface`)를 클릭합니다. 도로의 재질
   `asphalt_custom` 은 아직 제안 상태입니다.
3. 오른쪽 사이드바 **RF material library** 에서 `asphalt_custom` 행을 클릭합니다.
4. **Assign to selection (1)** 을 누릅니다.
5. 인스펙터에 상태가 **`user_confirmed`**, 소스가 사용자 지정으로 기록됩니다. 값은
   프로젝트 폴더에 저장됩니다.

> 여러 오브젝트를 한 번에 지정하려면 씬 트리에서 Ctrl-클릭으로 다중 선택한 뒤
> 지정하세요. AI 제안과 자연어 규칙은
> [더 나아가기](docs/guides/going_further.ko.md#2-재질-하나-지정하기-더-나아가기)에 있습니다.

---

## 3. 경로 시뮬레이션 (Simulate paths) (2분)

1. 툴바에서 **Actions ▾** 옆의 파란 **Simulate paths** 버튼을 누릅니다(창이 좁으면
   툴바 두 번째 줄로 넘어감).
2. 앱이 **Results** 와 그 **Links** 탭으로 바뀝니다.
3. 3D 씬에 TX→RX 레이 폴리라인이 오버레이됩니다. AODT 스타일 범례:
   **LOS 시안 / 반사 마젠타 / 회절 주황**, TX 빨강 / RX 파랑 마커.
4. 레이 아래 표에 경로가 한 행씩 type, 전력(dBm), 지연(ns)과 함께 나옵니다. 행을
   클릭하면 정점(vertices)과 상호작용(interaction)이 prim id·RF 재질로 매핑되어 표시되고,
   delay/power 차트가 나타납니다.

![경로 시뮬레이션 결과와 Simulation 패널이 보이는 Results 모드](docs/images/06_paths.png)
*Links 탭에서 푼 Starter의 레이 경로: `tx_001` 에서 `rx_001` 까지 링크 하나.*

첫 Sionna 솔브 뒤의 노란 경고 상자(예: `rf projection was missing; compiled on
demand` 나 두께가 없는 재질)는 안내일 뿐이며, 솔브는 실행되었습니다.

**Simulation** 카드의 **Global** 섹션에는 **Backend**(auto/mock/sionna)와
**Frequency**(기본 28 GHz)가 있습니다. **Paths** 섹션은 **Preview**, **Balanced**,
**High** 로 정확도를 정합니다. 레이를 지우려면 **Paths** 섹션의 **Remove** 를 누릅니다.
솔버 노브, 프리셋, 저장 구성은
[더 나아가기](docs/guides/going_further.ko.md#3-경로-시뮬레이션-솔버-노브-프리셋-저장-구성)에 있습니다.

---

## 4. 오버레이 토글 & 라디오맵 (2분)

1. Results 열 맨 위의 **Coverage** 탭을 누릅니다.
2. **Results** 카드 맨 위의 **Simulate radio map** 을 누릅니다.
3. 격자 위 수신 세기가 jet 컬러맵으로 지면에 깔립니다. 범례에 지표 이름과 단위가
   표시됩니다.
4. 격자를 바꾸려면 **Simulation** 카드의 **Radio map** 섹션을 엽니다(처음에는 접혀
   있으니 제목을 클릭). **Cell size** (m), **Height** (m), **Metric**
   (**Path gain (dB)**, **RSS (dBm)**, **SINR (multi-TX)**)을 바꾼 뒤
   **Simulate radio map** 을 다시 누릅니다.

![Path gain 범례가 있는 라디오맵 히트맵](docs/images/07_radio_map.png)
*계산된 라디오맵이 jet 컬러맵 히트맵으로 씬 위에 깔리고, 범례에 dB 범위가 표시됩니다.*

지우려면 **Radio map** 섹션의 **Remove** 를 누릅니다.

**오버레이 토글:** **Results** 카드의 **Show:** 줄에서 오버레이를 하나씩 켜고 끕니다:
**Rays**, **Radio map** 등. Basic에서는 결과가 있는 오버레이만 이 줄에 나옵니다.
조명·표시 설정은 뷰포트 패널에 있습니다. 뷰포트 왼쪽 위의 슬라이더 버튼으로 열고,
**Reset defaults** 버튼으로 초기화합니다.

SINR 맵, 영역 정밀화, 메시 라디오맵은
[더 나아가기](docs/guides/going_further.ko.md#4-라디오맵-sinr-영역-정밀화-메시-라디오맵)에 있습니다.

---

## 5. 빔포밍 — 코드북 스윕 (Beamforming) (1분)

1. **Links** 탭을 누르고 **Simulation** 카드의 **Beamforming** 섹션을 펼칩니다(처음에는
   접혀 있음).
2. **Beamforming array** 를 설정합니다(**TX rows × cols**, **RX rows × cols**; 예: 4 × 4).
3. **Mode** 를 **codebook sweep** 로 둡니다. **Sweep start** / **Sweep stop** / **Sweep step** (°) 필드가 나타납니다.
4. 그 섹션의 **Beamforming** 버튼을 누릅니다.

결과로 TX-MRT / 양단 SVD 빔포밍 이득이 나옵니다(4×4에서 약 12 dB / 약 24 dB 수준).
코드북 스윕 히트맵으로 각도별 이득을 봅니다.

---

## 6. 채널 분석과 Metrics dashboard (Analyze) (2분)

1. **Links** 탭에서 **Channel analysis** 카드(처음에는 접혀 있음)를 찾아 헤더의
   **▸** 를 클릭합니다.
2. 안쪽의 **Channel analysis** 섹션을 엽니다.
3. **TX** 는 `tx_001`, **RX** 는 `rx_001` 그대로 둡니다.
4. **Analyze** 를 누릅니다.
5. **Link budget**, **CIR (power delay profile)**, **CFR magnitude**, 그리고
   **Path-loss models vs RT**(경로손실 모델 대비 레이 트레이싱) 표가 나옵니다.
   지우려면 **Clear** 를 누릅니다.

**Metrics dashboard** 카드(새 브라우저에서는 펼쳐져 있음)는 마지막 채널 분석의 모든
지표를 한눈에 보여 줍니다. 위에는 KPI 그리드(RSS, RSRP, RSSI, RSRQ, 경로손실, SNR, 용량,
K-factor, 지연확산 등; 셀에 마우스를 올리면 정의가 나옴), 아래에는
**Power-delay profile**, **CFR magnitude**, **Doppler fading envelope |h(t)|** 차트가
있습니다. **Export all (CSV)** 는 KPI 표 전체를 저장합니다. 차트마다 있는 **PNG**, **SVG**,
**CSV** 버튼은 Basic에서는 카드의 `▸ 1 advanced option` 줄 뒤에 있습니다(Advanced에서는 항상
보임).

Live parameters(Advanced로 전환), 3GPP 지표 정의, 논문용 그림 내보내기는
[더 나아가기](docs/guides/going_further.ko.md#6-채널-분석-live-parameters와-이론)에 있습니다.

---

## 7. 디바이스 이동 → 자동 업데이트 (1분)

1. 씬 트리나 뷰포트에서 **`rx_001`**(수신기)을 선택합니다.
2. 인스펙터의 **X (m)** / **Y (m)** / **Z (m)** 필드를 편집하고 **Apply** 를 누릅니다.
3. **Paths** 섹션 헤더의 **Auto update** 체크박스는 기본으로 켜져 있으므로, 디바이스를 옮길
   때마다 레이가 다시 계산됩니다(기즈모로 드래그하는 동안에도 따라옵니다). **Radio map**과
   **Beamforming** 섹션 헤더에도 각자의 **Auto update** 가 있고 기본으로 꺼져 있습니다.
   켜 두면 그 결과도 옮길 때마다 다시 계산됩니다.

> 팁: 디바이스나 액터를 선택하면 뷰포트에 X/Y/Z 이동 기즈모(gizmo)도 나타납니다.
> 기즈모를 끌어 옮기고, 정확한 값은 인스펙터의 위치 필드로 입력하세요.

---

## 8. 액터 + 시나리오 (Simulate scenario) (1분)

Starter에는 움직이는 **액터**가 하나 있습니다: 도로를 달리는 차 `car_001`(Sedan).
액터는 자체 RF 형상으로 컴파일되어 프레임마다 이동합니다. 이 단계에서는 차가 달리는
동안 수신기가 경로를 걷습니다.

1. **Results** 모드에서 **Motion** 탭을 누릅니다. 맨 위에 **Motion** 카드가 있습니다.
2. `rx_001` 에 아직 경로가 없으면 카드가 **Draw from here** 를 먼저 보여 줍니다. 누르세요.
3. `rx_001` 에서 도로를 따라 더 나아간 곳에 점을 두세 개 클릭하고 Enter를 누릅니다. 경로가 저장되고
   점선으로 그려집니다.
4. **What moves?** 아래에 `rx_001` 과 `car_001` 이 둘 다 체크되어 있습니다.
5. **dt** 필드는 이미 가장 긴 경로나 액터 궤적에 맞춰져 있습니다. **Simulate scenario** 를 누릅니다.
6. 카드의 재생 버튼을 누릅니다. 프레임마다 레이를 따로 추적하고, **Link metrics** 에
   현재 프레임의 RSS, SNR(TX가 여러 개면 SINR), 경로 수가 나옵니다.
7. 뷰포트 왼쪽 위 배너에 `Scenario · frame N / 20 · t = … s` 가 표시됩니다(시간은 그린 경로에 따라 다르며, 실행은 최소한
   자동차가 도로를 5 m/s로 달리는 12초 동안 이어짐). 그동안
   디바이스는 프레임 위치에 서 있으며 이동 기즈모가 없습니다. **Back to scene** 을 누르면
   저장된 위치로 돌아옵니다.

![시나리오 뒤의 Motion 카드: rx_001과 car_001이 체크된 What moves?, 재생 트랜스포트, Link metrics](docs/images/20_motion_card.png)
*시나리오를 실행한 뒤 Motion 탭의 **Motion** 카드.*

레이더 sensing으로 드론을 탐지하고 추적하려면
[10분 sensing](docs/guides/sensing_quickstart.ko.md)으로 이어가세요.

---

## 9. 궤적 라이브 레이 (Simulate trajectory) (1분)

1. **Motion** 카드에서 `car_001` 의 체크를 끕니다. `rx_001` 만 체크된 채로 남습니다.
2. 버튼이 **Simulate trajectory** 로 바뀝니다. 누르세요.
3. 수신기가 경로를 따라 움직이며 지점마다 솔브를 한 번씩 합니다. 지점별 **RSS / path
   gain / RMS delay spread** 가 계산됩니다.
4. 재생 버튼을 누릅니다. `rx_001` 마커 자체가 움직이며 경로를 따라 레이가 갱신됩니다.
   배너에 `RX route playback · rx_001 · step 3 / 8` 가 표시되고, **Back to scene** 을
   누르면 저장된 위치로 돌아옵니다.

UE trajectory 카드(Advanced)는 점 개수, 지형 따라가기, 저장하지 않는 직선 실행을
더합니다. [더 나아가기](docs/guides/going_further.ko.md#9-궤적-라이브-레이-ue-trajectory-카드)를
보세요.

---

## 10. ML 데이터셋 생성 (Generate dataset) (1분)

1. **Data** 탭을 누릅니다. **ML dataset** 카드를 엽니다(처음에는 접혀 있음. 헤더의 **▸**
   를 누르세요).
2. **Name**, **Sampling mode**(`random` / `grid` / `trajectory`), **Num samples**,
   **Height** 를 설정합니다.
3. **Generate dataset** 를 누릅니다.
4. 생성이 끝나면 데이터셋 목록에 이름/샘플 수/생성 시각/크기와 다운로드 링크
   (**npz**, **json**)가 나타납니다.

### 파일이 저장되는 위치

프로젝트 폴더 아래에 결과물이 쌓입니다(예: 소스 체크아웃은 `projects/starter.seam/`,
pip 설치는 `~/.seam/projects/starter.seam/`):

| 산출물 | 경로 |
|---|---|
| ML 데이터셋 | `export/datasets/<dataset_id>/dataset.npz` + `metadata.json` |
| RFData 내보내기 (툴바 **Actions ▾ → Export RFData**. 내보낸 파일은 **Data** 탭의 **Exports** 섹션에 나열됨) | `export/rfdata/` (scenario_meta, devices, paths, trajectory.csv, radio_map.csv, calibration_points) |
| 경로 결과 | `results/{backend}_paths_{NNN}.json` (예: `results/mock_paths_001.json`, `results/sionna_paths_001.json`) |
| 컴파일된 RF 프로젝션 (**Actions ▾ → Compile RF**) | `rf/generated_scene.xml`, `rf/meshes/`, `rf/compile_manifest.json` |
| AI 제안 로그 | `ai/suggestions.jsonl` |

---

## 다음 단계

- 이 튜토리얼에서 뺀 내용(선택 설정, 저장 구성, 이론, HTTP API): [docs/guides/going_further.md](docs/guides/going_further.ko.md)
- 첫 레이더 sensing 실행: [docs/guides/sensing_quickstart.md](docs/guides/sensing_quickstart.ko.md)
- 엔진 버전 교체 (Sionna RT 버전별 paths 솔브): [docs/engines.md](docs/engines.ko.md)
- Sionna 버전별 기능·재질·모델 변천사: [docs/sionna_versions.md](docs/sionna_versions.ko.md)
- RT 정확도의 한계와 완화책(측정 보정, 확산 산란 등): [docs/accuracy.md](docs/accuracy.ko.md)
- 아키텍처 / 씬·프로젝트 포맷: [docs/architecture.md](docs/architecture.ko.md),
  [docs/scene_format.md](docs/scene_format.ko.md)
- RF 재질 라이브러리와 AI 어시스턴트: [docs/rf_materials.md](docs/rf_materials.ko.md),
  [docs/ai_assistant.md](docs/ai_assistant.ko.md)
- 레이더 센싱, 시간에 따른 ISAC, EKF 추적, 센싱 데이터셋: [docs/guides/sensing.md](docs/guides/sensing.ko.md)
- 로드맵(이미 나온 것과 남은 것): [docs/roadmap.md](docs/roadmap.md)
