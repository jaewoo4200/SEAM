# 시작하기: 처음 10분

> [English](getting_started.md) · **한국어**

**수준: Basic.** **Starter (1 TX · 1 RX)** 프로젝트에서 보내는 10분입니다.
송신기 하나, 수신기 하나, 차 한 대가 있습니다. 객체를 선택하고, RF 재질을
지정하고, 경로와 radio map을 시뮬레이션하고, 링크를 분석하고, 수신기를
움직이고, 내 씬을 가져옵니다. 앱의 **Getting started** 카드에 있는 일곱 단계와
같은 순서, 같은 이름입니다. GPU, Sionna, LLM 모두 필요 없습니다. 내장 mock
백엔드로 전부 동작합니다.

---

## 시작하기 전에

SEAM Studio를 실행하는 방법은 두 가지입니다. 하나를 고르세요. 전체 설명은
[INSTALL.md](../../INSTALL.ko.md)에 있습니다.

### 경로 A: pip 설치 (패키지 앱)

```bash
pip install seam-studio
seam-studio
```

`seam-studio` 명령은 **http://127.0.0.1:8000** 에서 서버를 띄우고 브라우저를
엽니다. `~/.seam/projects` 에 Starter 프로젝트를 만듭니다(첫 실행에는 Sample
Demo 프로젝트도 만듭니다). 자주 쓰는 옵션: `--port 9000`,
`--project-root D:\twins`, `--no-browser`. `--project-root` 로 지정한 폴더에는
Starter가 생기지 않습니다.

### 경로 B: 소스 체크아웃 (개발 서버)

리포를 클론하고 설치 스크립트를 한 번 실행합니다
([INSTALL.md](../../INSTALL.ko.md)가 안내합니다). 그다음 두 서버를 띄웁니다:

```bash
# Windows
powershell -ExecutionPolicy Bypass -File scripts\start.ps1
# Linux/macOS
bash scripts/start.sh
```

**http://localhost:5173** 을 여세요. 패키지 앱도 똑같이 보입니다.

---

## 처음 보이는 화면

![새 브라우저에서 Basic 수준으로 연 Starter 프로젝트: 왼쪽 사이드바 맨 위에 0 / 7인 Getting started 카드, 그 아래 tx_001, rx_001, car_001이 있는 씬 트리, 툴바의 Basic | Advanced 스위치와 ? 버튼](../images/19_first_run.png)
*새 브라우저는 Starter를 Basic 수준으로 엽니다. **Getting started** 카드에 `0 / 7` 이 보입니다.*

새 브라우저는 Starter 프로젝트를 **Basic** 수준으로 엽니다. Basic은 첫
프로젝트에 필요한 컨트롤만 보여 줍니다. 왼쪽 사이드바 맨 위에 **Getting started**
카드가 있습니다. 아래 일곱 단계가 나열되어 있고, 단계를 마치면 저절로 체크됩니다.
단계 옆의 **Show me** 를 누르면 해당 위치로 안내합니다.

이 브라우저에서 SEAM Studio를 써 본 적이 있다면 **Advanced** 수준으로, 카드가 닫힌
채 열립니다. 그때는:

1. 툴바에서 **Basic** 을 누릅니다.
2. 툴바에서 **?** 를 누릅니다. 카드가 열립니다.
3. 왼쪽 위 프로젝트 셀렉트에서 **Starter (1 TX · 1 RX)** 를 고릅니다.

---

## 10분 따라 하기

### 1. Look around and select an object (둘러보고 객체 선택하기)

1. 툴바의 첫 번째 모드 탭인 **Visual** 에 그대로 있습니다.
2. 마우스 왼쪽 버튼으로 드래그하면 궤도 회전, 오른쪽 버튼으로 드래그하면 이동,
   휠로 줌입니다.
3. 건물을 클릭합니다. 오른쪽 인스펙터에 그 건물이 나옵니다.
4. 두 열을 비교합니다. **Visual material** 은 어떻게 보이는지,
   **RF material** 은 전파에 어떻게 반응하는지입니다.
5. 지붕 위의 빨간 마커를 클릭합니다. 송신기 `tx_001` 입니다. 거리의 파란 마커는
   수신기 `rx_001` 입니다.

![Starter의 Visual 모드: 건물 두 채, 나무 한 그루, 차가 있는 도로, 지붕 위 빨간 송신기와 거리의 파란 수신기](../images/01_visual_mode.png)
*Starter의 Visual 모드: 왼쪽에 씬 트리, 가운데 3D 뷰, 위에 툴바.*

![tx_001을 선택한 인스펙터](../images/02_inspector.png)
*`tx_001` 을 선택한 인스펙터.*

### 2. Assign an RF material (RF 재질 지정하기)

1. 툴바에서 **RF Materials** 를 누릅니다.
2. 도로를 클릭합니다. 도로의 RF 재질 `asphalt_custom` 은 아직 제안 상태입니다.
3. 오른쪽 **RF material library** 에서 `asphalt_custom` 행을 클릭합니다.
4. **Assign to selection (1)** 을 누릅니다.

도로의 상태가 `user_confirmed` 로 바뀌고 프로젝트에 저장됩니다. Starter의 건물과
나무에는 이미 확정된 재질이 있습니다. 그중 하나에 새 재질을 지정하면, 버튼이 기존
재질을 바꾸기 전에 한 번 더 묻습니다.

### 3. Simulate paths (경로 시뮬레이션)

1. 툴바에서 **Actions ▾** 옆의 파란 **Simulate paths** 버튼을 누릅니다(창이 좁으면
   툴바 두 번째 줄로 넘어감).
2. 앱이 **Results** 로 바뀌고 **Links** 탭이 열립니다.
3. `tx_001` 에서 `rx_001` 까지 레이가 그려집니다. 시안은 가시선(line of sight),
   마젠타는 반사, 주황은 회절입니다.
4. 레이 아래 표에 경로가 한 행씩 전력, 지연과 함께 나옵니다. 행을 클릭하면 그
   경로가 어디서 꺾이는지 보입니다.

mock 백엔드는 합성 레이를 그립니다. 앱을 익히기에는 충분합니다. Sionna RT를
설치하면 같은 버튼이 실제 레이를 추적합니다. 첫 Sionna 솔브 뒤의 노란 경고 상자(예: `rf projection was missing; compiled on
demand` 나 두께가 없는 재질)는 안내일 뿐이며, 솔브는 실행되었습니다.

![Simulate paths 뒤의 Links 탭: tx_001에서 rx_001까지의 레이와 경로 표](../images/06_paths.png)
*Links 탭에서 **Simulate paths** 를 누른 뒤: `tx_001` 에서 `rx_001` 까지 링크 하나.*

### 4. Simulate radio map (radio map 시뮬레이션)

1. Results 열 맨 위의 **Coverage** 탭을 누릅니다.
2. **Results** 카드 맨 위의 **Simulate radio map** 을 누릅니다.
3. 색 지도가 지면을 덮습니다. 범례에 지표 이름과 단위가 나옵니다.
   빨간색이 가장 강한 신호로, 지붕 위 송신기가 직접 보이는 트인 곳입니다.
   격자는 지면 가장자리 밖까지 이어지고, 경로가 닿지 않는 칸은 비어 있습니다.

격자를 바꾸려면 **Simulation** 카드의 **Radio map** 섹션을 여세요.
**Cell size**, **Height**, **Metric** 을 바꾼 뒤 **Simulate radio map** 을 다시
누릅니다.

![Starter 씬 위의 radio map과 범례](../images/07_radio_map.png)
*Coverage 탭의 radio map.*

### 5. Analyze a link (링크 분석하기)

1. **Links** 탭을 누릅니다.
2. **Channel analysis** 카드까지 스크롤하고 헤더의 **▸** 를 클릭합니다.
3. 카드 안의 **Channel analysis** 섹션을 클릭해 엽니다.
4. **TX** 는 `tx_001`, **RX** 는 `rx_001` 그대로 둡니다.
5. **Analyze** 를 누릅니다.

카드에 링크의 **Link budget** 과 채널 차트가 나옵니다. **Metrics dashboard**
카드는 같은 숫자를 논문 스타일 차트로 보여 줍니다.

### 6. Make the receiver move (수신기 움직이기)

1. **Motion** 탭을 누릅니다.
2. **Motion** 카드가 먼저 수신기에 경로를 주라고 안내합니다. **Draw from here** 를
   누릅니다.
3. `rx_001` 에서 도로를 따라 더 나아간 곳에 점을 두세 개 클릭합니다.
4. Enter를 누릅니다. 경로가 저장되고 점선으로 표시됩니다.
5. **What moves?** 아래에 `rx_001` 과 차 `car_001` 이 둘 다 체크되어 있습니다.
6. **Simulate scenario** 를 누릅니다.
7. 카드의 재생 버튼을 누릅니다. 차가 달리는 동안 `rx_001` 이 경로를 걷고, 레이가
   프레임마다 따라갑니다. **Link metrics** 에 현재 프레임의 링크가 나옵니다.
8. 3D 뷰 왼쪽 위 배너의 **Back to scene** 을 누릅니다. 모든 디바이스가 저장된
   위치로 돌아갑니다.

**dt** 필드는 이미 가장 긴 경로나 액터 궤적에 맞춰져 있어서, 한 번 실행하면 경로
전체를 지나갑니다. 자동차는 도로를 5 m/s로 달려 12초가 걸립니다. 그린 경로가 이보다
짧으면 수신기는 경로 끝에서 자동차가 다 지나갈 때까지 기다립니다.

![시나리오 뒤의 Motion 카드: rx_001과 car_001이 체크된 What moves?, 재생 트랜스포트, Link metrics](../images/20_motion_card.png)
*시나리오를 실행한 뒤의 **Motion** 카드(**Simulate scenario**).*

### 7. Import your own scene (내 씬 가져오기)

1. 툴바에서 **Import** 를 누릅니다.
2. 실제 장소의 건물을 가져오려면 **OpenStreetMap** 을, 씬 파일을 불러오려면
   **Mitsuba XML** 을 고릅니다.
3. 대화상자를 채우고 **Import** 를 누릅니다. 필드 설명은
   [scene_import.md](scene_import.ko.md)에 있습니다.
4. 새 프로젝트가 열립니다. 아직 송신기도 수신기도 없어서 씬 트리 위에
   **Next steps** 카드가 나타납니다.
5. 그 카드에서 **+TX**, **+RX**, **Simulate paths** 를 차례로 누릅니다.

이제 **Getting started** 카드에 `7 / 7` 이 보입니다.

---

## 다음으로

- [TUTORIAL.md](../../TUTORIAL.ko.md): 같은 Starter에서 단계마다 한 가지 길로 가는
  15분 세션. 빔포밍과 ML 데이터셋까지 다룹니다.
- [10분 sensing](sensing_quickstart.ko.md): 첫 레이더 sensing 실행.
- [더 나아가기](going_further.ko.md): 선택 설정, 저장된 config, programmatic API.
- 주제별 가이드: [simulation.md](simulation.ko.md),
  [trajectory_uav.md](trajectory_uav.ko.md), [scene_import.md](scene_import.ko.md),
  [materials_and_ai.md](materials_and_ai.ko.md).

---

## 창 한눈에 보기

### 툴바, 왼쪽부터

1. 프로젝트 셀렉트, 그다음 **Rename** 과 **Duplicate**.
2. **Import**: 새 씬을 새 프로젝트로 가져옵니다.
3. 모드 탭 다섯 개:

   | 탭 | 하는 일 |
   |---|---|
   | **Visual** | 3D 탐색, 픽킹, 씬 트리, 인스펙터. |
   | **RF Materials** | RF 재질별 색 오버레이, 재질 지정. |
   | **Validation** | 씬 검사(미지정 재질 등). |
   | **AI Assist** | 검토 후 적용하는 AI 재질 제안. |
   | **Results** | 모든 시뮬레이션: 경로, radio map, 빔포밍, 채널, 움직임, 데이터셋. |

4. **Panels ▾**: 도킹 가능한 카드 전부. 마지막 행 **Reset panel layout** 은 모든
   카드를 오른쪽 사이드바로 되돌립니다.
5. **Env**: `Auto`, `Indoor`, `Outdoor` 솔버 프리셋.
6. **Basic | Advanced**: 수준. Basic은 연구용 옵션을 숨기고, Advanced는 모든 옵션을
   보여 줍니다. 브라우저가 선택을 기억합니다.
7. 상태 칩 두 개: **Sionna** 또는 **Mock only**(실제 레이 트레이싱이 설치되어
   있는지), 그리고 AI 제공자 또는 **AI off**. **⚙** 는 AI 설정을 엽니다.
8. **?** 는 **Getting started** 카드를 다시 엽니다.
9. **Actions ▾**(검증, 컴파일, 내보내기 등)와 파란 **Simulate paths** 버튼.

### Results 열

탭이 열을 작업별로 나눕니다: **Links**(경로, 빔포밍, 채널 분석, 지표),
**Coverage**(radio map), **Motion**(움직이는 수신기와 액터), **Data**(ML 데이터셋,
내보내기, 실행 기록), **All**(전부 한 열에). Advanced 수준에는 **Sensing** 탭이
더 있습니다. 솔브를 실행하면 그 결과의 탭이 열립니다. **All** 이나 **Data** 에 있을
때는 그대로 둡니다.

Basic에서는 숨긴 옵션 묶음마다 `▸ 2 advanced options: Engine, Seed` 같은 줄이
하나 보입니다. 클릭하면 이번 세션 동안 보입니다. 숨긴 옵션이 프리셋 값과 다르면
카드 제목 아래 칩이 그 이름을 알려 줍니다(`Advanced settings in use: …`). 숨긴
옵션도 값을 유지하고 모든 실행에 그대로 보내집니다.

### 도킹 카드

Results 카드 아래의 카드들(Metrics dashboard, Channel analysis, ML dataset 등)은
**▸** 로 열고 **▾** 로 닫습니다. 카드 헤더 오른쪽 버튼으로 옮깁니다: **◧ / ◨** 는
왼쪽이나 오른쪽에 도킹하고, **⧉** 는 3D 뷰 위에 띄웁니다. 띄운 카드는 모드 탭을
바꿔도 남아 있습니다.

### 씬 트리

**Devices** 헤더의 **+TX**, **+RX** 로 송신기와 수신기를 추가합니다. **⤓ JSON**
은 파일에서 디바이스를 가져옵니다([point_import.md](../point_import.ko.md)).
**↶ Undo** 와 **↷ Redo**(왼쪽 아래, 또는 Ctrl+Z, Ctrl+Shift+Z)는 씬 편집을 한
단계씩 오갑니다. 솔브는 되돌리지 않습니다.

---

## 관련 문서

- [TUTORIAL.md](../../TUTORIAL.ko.md): 15분 첫 세션, 처음부터 끝까지
- [INSTALL.md](../../INSTALL.ko.md): 전체 설치 가이드(Sionna RT, 로컬 LLM)
- [architecture.md](../architecture.ko.md): 프론트엔드, 백엔드, 엔진의 구성
- [scene_format.md](../scene_format.ko.md): `.seam` 프로젝트와 씬 형식
- [rf_materials.md](../rf_materials.ko.md): RF 재질 라이브러리
- [ai_assistant.md](../ai_assistant.ko.md): AI 재질 제안 흐름
