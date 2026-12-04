# 시뮬레이션: 경로, 라디오맵, 빔포밍, 채널 분석

> [English](simulation.md) · **한국어**

**수준: Basic.** 기본 흐름은 Basic으로 충분하고, Advanced로 표시한 절은 Advanced 수준이 필요합니다(툴바에서 **Advanced** 를 누르세요). SEAM Studio의 모든 계산은 **Results** 모드에서 이뤄집니다: 레이 경로,
커버리지 라디오맵, MIMO 빔포밍, 링크별 채널 분석. 이 가이드는 각 솔버와
핵심 노브, 결과를 읽는 법을 차례로 안내합니다. Sionna RT가 설치되어 있지
않아도 전 과정이 **Mock 백엔드**로 동작하므로 GPU 없이 그대로 따라 할 수
있습니다.

---

## 1. Results 모드 화면 구성

툴바에서 **Results** 탭을 클릭하세요. 오른쪽 사이드바에 접이식 섹션 다섯 개를
가진 **Simulation** 패널(**Global**과 **Paths**는 펼쳐져 있고, **Radio map**,
**Beamforming**, **Live & AI**는 접혀 있습니다. 섹션 제목을 클릭하면 펼쳐집니다)과
**Results** 패널(실행 버튼, 오버레이 토글, 경로 테이블, 그리고 아래로 **Run
history**와 **Exports**까지 이어지는 접이식 섹션들)이 놓입니다. **Channel
analysis**, **Metrics dashboard**, **UE trajectory**, **Scenario playback**,
**ML dataset** 패널은 그 아래에 놓이는 도킹 가능한 카드입니다. 새 브라우저
프로필에서는 Metrics dashboard만 펼쳐진 채로 시작하므로, 나머지는 카드 헤더의
**▸**를 눌러 여세요. 어느 모드에서든 툴바의 **Panels ▾** 메뉴에서 플로팅하거나
좌/우 사이드바로 옮길 수 있고, 메뉴 마지막 행인 **Reset panel layout**은 모두
원래 자리로 되돌립니다. 열 위의 작업 탭(**Links**, **Coverage**, **Motion**,
**Data**, **All**)은 한 번에 한 작업만 보여 줍니다. Basic은 **Live & AI**와 기존
**UE trajectory**, **Scenario playback** 카드를 `▸ … advanced …` 줄 뒤에 숨깁니다.
보려면 Advanced로 전환하세요.

**Global** 섹션은 모든 솔버(경로/라디오맵/빔포밍/채널)가 공유하는 설정입니다:

| 필드 | 하는 일 |
|---|---|
| **Preset** | 대표 시나리오 설정을 Paths와 Radio map에 한 번에 적용: `28 GHz Indoor Lab`, `28 GHz Outdoor Campus`, `3.5 GHz Urban Macro`, `60 GHz Indoor`, `28 GHz UAV A2G`. 노브를 손으로 바꾸면 `Custom`으로 전환됩니다. 씬에 시뮬레이션 구성이 둘 이상 저장되어 있으면(Sample Demo의 `Default 28 GHz`와 `Sensing demo (3.5 GHz)`) 맨 위 **Stored configs** 묶음에 나옵니다. 하나를 고르면 그 구성이 그대로 Paths와 Radio map에 들어가고, 이후 모든 솔브의 결과 `simulation_config_id`에 그 id가 붙습니다(드롭다운 아래 *Results tagged …* 줄. 노브를 바꾸면 *(edited)*가 붙지만 id는 그대로). 프로젝트를 열면 첫 번째 저장 구성 위에 환경 프리셋의 솔버·격자 필드를 덮어 시작하므로, 첫 구성이 그 프리셋과 다른 프로젝트에서는 열자마자 *(edited)*가 붙습니다. 그 구성을 고르면 그대로 불러옵니다. 패널 아래 **Save as project default**는 Paths 구성을 그것을 불러온 저장 구성에 다시 씁니다. 두 번째 이후 저장 구성이 활성일 때는 버튼이 **Save to stored config "…"**로 바뀌고 그 구성의 id와 이름을 유지하며, 첫 번째 구성이 활성이면 예전처럼 프로젝트 기본 구성에 저장합니다. |
| **Backend** | `auto` / `mock` / `sionna`. `auto`는 Sionna RT가 설치되어 있고 Dr.Jit 백엔드가 동작하면(CUDA GPU, 또는 CPU의 LLVM. [INSTALL](../../INSTALL.ko.md#실제-sionna-rt-엔진-자동-설치됨) 참고) 사용하고, 아니면 mock 솔버로 대체하며 그 이유를 결과 경고에 적습니다. |
| **Engine** | Advanced 전용. 등록된 Sionna RT 버전이 둘 이상일 때만 표시 — paths 솔브를 돌릴 버전을 고릅니다(예: `Sionna RT 1.2.2`). [../engines.ko.md](../engines.ko.md) 참고. |
| **Frequency** (GHz) | 반송파 주파수(기본 28 GHz). |
| **Bandwidth** (MHz) | 잡음·CFR·용량 계산에 쓰는 채널 대역폭. |
| **Noise figure** (dB) | SNR/SINR용 수신기 잡음지수. |
| **Seed** | Advanced 전용. 난수 시드 — 시드가 같으면 레이도 같습니다. |

**Beamforming array** 설정은 별도의 **Beamforming** 섹션(4절)에 있습니다.
**Live sync**(2초마다 씬을 폴링해 뷰어의 디바이스·액터 위치를 갱신)와 **Attach
viewport to AI**는 **Live & AI** 섹션(Advanced)에 있습니다.

**디바이스 안테나.** TX와 RX는 디바이스 인스펙터에서 저마다 안테나(패턴, 편파, 배열
크기)를 갖지만, Sionna RT에는 씬 단위 TX 배열과 RX 배열이 하나씩뿐입니다. 그래서
Sionna의 경로·센싱·시나리오 솔브는 처음 선택한 TX(RX)의 안테나를 모든 TX(RX)에
적용하고, v0.1.14부터는 안테나가 다른 디바이스 이름을 적어 경고합니다.

---

## 2. 경로 (Paths)

![3D 씬 위에 송신기에서 수신기로 그려진 레이 경로와 오른쪽에 열린 Simulation 패널](../images/06_paths.png)
*Starter에서의 경로 솔브 결과: TX→RX 링크 하나(가시선 경로는 시안)와 Simulation 패널의 Global·Paths 섹션.*

같은 솔브를 실행하는 **Simulate paths** 버튼이 세 개 있습니다:

- 툴바 오른쪽의 파란 버튼(어느 모드에서든 원클릭),
- Simulation 패널 **Paths** 섹션 안의 버튼(노브를 먼저 조정하고 실행할 때),
- Results 패널 실행 버튼 줄의 첫 번째 버튼.

1. 어느 것을 누르든 토스트가 결과를 알려줍니다(예:
   `Simulated 5 path(s) via sionna backend`).
2. 3D 씬 위에 TX→RX 폴리라인이 오버레이됩니다. 상호작용별 색상:
   **LOS 시안, 반사 마젠타, 회절 주황, 산란 초록**. TX 마커는 빨강,
   RX 마커는 파랑입니다.
3. **Results** 패널의 테이블에 경로가 나열됩니다(**type / dBm / ns / #int**
   열). 행을 클릭하면 정점과 상호작용이 prim id·RF 재질로 매핑되어
   표시되고, **Delay vs power** 산점도와 **AoA / AoD** 플롯이 함께
   나타납니다.

### 정확도 프리셋 (Accuracy)

레이 수를 하나씩 만지는 대신 Paths 섹션의 **Accuracy** 세그먼트 버튼을
쓰세요:

| 프리셋 | Samples/it | Max depth |
|---|---|---|
| **Preview** | 10^5 | 2 |
| **Balanced** | 10^6 | 3 |
| **High** | 5×10^6 | 5 |

이 절의 나머지는 Advanced가 필요합니다. **Max depth**(0–12)나
**Samples / it (log 10)**(10^4–10^7) 슬라이더를 직접 움직이면 **Custom**으로 표시됩니다. 그 아래 메커니즘 체크박스
(**Line of sight**, **Specular reflection**, **Diffuse reflection**,
**Refraction**, **Diffraction**, **Edge diffraction**,
**Lit-region diffraction**)로 솔버가 추적할 상호작용을 고릅니다.
**Candidate paths / source**(`max_num_paths_per_src`)는 소스당 솔버 탐색
예산으로, GPU 메모리와 시간을 제한합니다. **Keep paths / TX**
(`max_returned_paths_per_tx`)는 송신기마다 가장 강한 완성 경로 N개만 결과와
레이 보기에 남깁니다. 비워 두면 전부 남깁니다.

### 오버레이 토글과 필터

Results 패널의 **Show:** 줄에서 오버레이를 각각 켜고 끕니다 — **Rays**,
**Radio map**, **Beamforming**, **UE trajectory**, **Scenario**,
**Playback**, **Beam lobe**, **Sensing**. Basic에서는 결과가 있는 토글만 보이고,
Advanced에서는 여덟 개가 모두 보입니다. 토글은 해당 결과가 생기기 전까지
회색으로 비활성입니다(Playback은 `sensor_data/` 재생 팩이 있는 프로젝트,
Beam lobe는 코드북 스윕 빔포밍 실행이 있어야 켜집니다).
뷰어 컨트롤로 그려지는 경로를 거를 수 있습니다: **Strongest N**(또는
**All**), **Min power**(dBm), **Color by** `type`/`power`/`depth`,
**Line width by power**. 레이 오버레이를 완전히 지우려면 Paths 섹션의
**Remove**를 누르세요. **Auto update**는 기본으로 켜져 있습니다. 디바이스나
액터를 드래그하는 동안 레이가 따라오고(저장하지 않는 미리보기 솔브), 이동을 마친 뒤와
디바이스나 액터를 바꾸는 Undo / Redo 뒤에 다시 계산됩니다. 체크박스를 직접 켜 두면
다른 씬 편집 뒤에도 다시 계산됩니다. 경로가 있는 수신기를 끌면 점선 경로가 함께
옮겨지고, 레이는 옮겨진 경로의 시작점에서 계산됩니다. Auto update는 재생 중 Visual
모드에 무엇이 보일지도 정합니다. Paths가 보이고 Auto update가 켜져 있으면 Visual이 UE
궤적, 시나리오, GT vs DT 재생을 그리고, 디바이스를 옮기거나 고치면 그 재생이
끝납니다. 그렇지 않으면 Visual은 씬을 그대로 보여 주고, 뷰포트 배너가 재생이 *is
shown in Results* 라고 알려 줍니다([trajectory_uav.ko.md](trajectory_uav.ko.md)
5절 참고).

---

## 3. 라디오맵 (Radio map)

![jet 컬러맵 커버리지 히트맵과 Path gain 범례, 결과 토스트](../images/07_radio_map.png)
*씬에 깔린 라디오맵: jet 컬러맵, "Path gain" dB 컬러바, 완료 토스트.*

라디오맵은 씬 위에 수신 격자를 깔고 수신 세기를 히트맵으로 칠합니다:

1. Simulation 패널의 **Radio map** 섹션을 펼치고(처음에는 접혀 있으니 제목을
   클릭) **Simulate radio map**을 누릅니다. Results 패널의 **Simulate radio
   map** 버튼도 같은 솔브를 실행합니다.
2. **jet** 컬러맵(파랑=약함, 빨강=강함) 히트맵이 나타나고, 뷰포트의 컬러바
   범례가 지표 이름 아래에 값 범위를 보여줍니다: **Path gain**(dB),
   **RSS**(dBm), 또는 **SINR**(dB).
3. 옵션: **Cell size**(m), **Height**(m), **Metric** — `Path gain (dB)`,
   `RSS (dBm)`, `SINR (multi-TX)`. 섹션에는 별도의 **Accuracy** /
   **Max depth** / **Samples** / 메커니즘 노브도 있습니다(**Accuracy** 외에는
   Advanced).
4. **Remove**로 오버레이를 지웁니다. **Auto update**(섹션 헤더에 있어서
   섹션이 접혀 있어도 쓸 수 있습니다)는 씬 편집 시 재계산하고, **every** 셀렉트(Advanced; 10 s / 30 s / 1 min / 5 min)는 라이브
   센싱 씬을 위해 고정 주기로 다시 풉니다.

### 셀 맵 vs 메시 맵

위의 맵은 고정 높이의 수평 격자, 즉 **평면 셀 맵**입니다. 커버리지를
**실제 표면**(벽·바닥·도로)에 칠하려면 대상 프림을 선택한 뒤 Results
패널의 **Mesh radio map** 접이식 섹션을 열고 **Run mesh radio map**을
누르세요. 삼각형마다 탐침을 하나씩 풀어 색을 지오메트리 위에 입히고,
전용 **Mesh map** 체크박스로 오버레이를 토글하며, 값 범위는 예를 들어
`Path gain range −95.2 … −61.4 dB (jet: low → high)`처럼 표시됩니다.

---

## 4. 빔포밍 어레이 (Beamforming array)

![빔포밍 결과 토스트와 Beamforming 섹션의 어레이 설정](../images/08_beamforming.png)
*코드북 스윕 결과: Beamforming 섹션의 어레이 설정과 요약 토스트.*

1. Simulation 패널의 **Beamforming** 섹션(Radio map 아래, 처음에는 접혀 있음)을
   펼치고 **Beamforming array**를 설정합니다:
   **TX rows × cols**, **RX rows × cols**(각각 1/2/4/8/16, 예: 4 × 4).
2. **Mode**를 고릅니다:
   - **codebook sweep** — 양단의 빔 각도를 스윕합니다.
     **Sweep start / Sweep stop / Sweep step**(°) 필드가 나타납니다.
   - **TX-MRT** — TX 측 최대비 전송.
   - **SVD** — 양단 SVD 빔포밍.
3. **Beamforming** 버튼을 누릅니다(Results 패널과 툴바
   **Actions ▾ → Beamforming**에서도 실행 가능).
4. 토스트가 실행 결과를 요약합니다(예:
   `Beamforming 4x4→4x4 (mock) · codebook 25.0 dB · best TX 0° / RX 0°`).
   결과 카드에는 단일 소자 기준값과 이득이, 코드북 스윕에서는 TX/RX
   각도별 이득의 jet 히트맵이 함께 표시됩니다. Beamforming 섹션 헤더의 **Auto
   update** 체크박스를 켜면 씬이 바뀔 때 자동으로 다시 실행됩니다.

---

## 5. 채널 분석 (Channel analysis)

![링크 버짓 KPI와 CIR/CFR 차트가 있는 플로팅 Channel analysis 패널](../images/09_channel_analysis.png)
*뷰포트 위에 플로팅한 Channel analysis 패널: 링크 버짓, CIR 전력-지연 프로파일, CFR 크기.*

**Channel analysis** 패널은 오른쪽 사이드바의 도킹 가능한 카드입니다. 새 브라우저
프로필에서는 접혀 있으니 헤더의 **▸**를 누른 뒤 안쪽의 **Channel analysis** 섹션을
펼치세요. **Panels ▾**에서 열고, 3D 뷰와 나란히 보고 싶으면 플로팅하세요.

1. **TX**와 **RX** 디바이스를 고릅니다. Advanced에서는 **CFR points**(대역 내
   주파수 표본 수, 기본 128)도 설정합니다.
2. Advanced에서는 필요하면 **Live parameters**를 조정합니다: **Frequency (GHz)**,
   **Bandwidth (MHz)**, **TX power (dBm)**, **Noise figure (dB)**,
   **SCS (kHz)**(15/30/60/120). SCS 옆에는 파생값 **N_RB**(자원블록 수 =
   ⌊BW/(12·SCS)⌋)가 실시간으로 갱신되고, **Reset to config**는 값을 현재
   솔버 설정과 TX 디바이스 값으로 되돌립니다.
3. **Analyze**를 누릅니다. 결과 줄에 TX→RX 쌍이 **fixed link** 배지와
   함께 표시됩니다(현재 위치에서의 스냅샷 — 이동 수신기 스윕은 UE
   trajectory 패널 담당). 백엔드, 주파수, 3D 거리, 경로 수도 함께
   나옵니다.

그 아래:

- **Link budget** — **RSS**, **SNR**, **SINR**, **Interference**(다중 TX
  씬에서는 간섭 TX 수 포함), **Shannon** 용량, **K-factor**, **RMS DS**
  (지연확산), **Coh. BW**, 그리고 시변 채널이면 **Doppler spread**·
  **Coh. time**. TX나 RX에 속도가 있거나(움직이는 액터에 타고 있거나 t = 0에
  움직이는 경로를 따르는 경우 포함), 씬에 t = 0에 움직이는 궤적을 가진 액터가 하나라도 있으면 시변
  채널로 봅니다(Sionna 백엔드, [sensing.ko.md](sensing.ko.md) 4절 참고).
  움직이는 액터에 닿는 경로가 하나도 없어도 마찬가지이며, 이때 Doppler
  spread는 0 Hz로 나오고 Coh. time은 표시되지 않습니다.
- **CIR (power delay profile)** — 탭마다 경로 종류 색으로 그린 스템 플롯.
- **CFR magnitude** — 대역에 걸친 |H| (dB).
- **Path-loss models vs RT** — 3GPP 모델 예측과 레이 트레이싱 기준 대비
  차이.

한 번 분석한 뒤 Live parameter를 바꾸면 같은 쌍이 자동으로 재분석됩니다
(디바운스). **Auto update** 체크박스는 씬이 바뀔 때마다 마지막 분석을
다시 실행합니다(먼저 수동 **Analyze**가 한 번 필요). **Clear**는 결과를
지웁니다.

접혀 있는 세 개의 확장 섹션(Advanced)도 있습니다: **Channel sweep**(설정 필드
하나를 스윕하며 링크 지표를 차트로 — **Run sweep**), **Doppler-time
spectrogram**(**Compute spectrogram** — 시변 채널의 STFT 히트맵),
**Flight-log validation**(**Validate** — 경로를 따라 실측 vs 예측
path gain 비교).

---

## 6. 백엔드, 결과 보존, stale 표시

- Sionna RT가 없으면 **모든 솔버가 Mock 백엔드로 대체**됩니다(툴바 칩이
  **Mock only**로 표시). mock은 결정적이고 결과 형식이 동일하므로, 어느
  노트북에서든 전체 워크플로를 만들어 시험한 뒤 실 장비에서 **Backend**를
  `sionna`로 바꾸면 됩니다.
- **mock 레이는 물리적으로 정확하지 않습니다.** UI 파이프라인 확인용으로
  고정된 데모 경로(LOS + 지면 반사 + 벽 반사 1개)를 내보낼 뿐, 반사·굴절
  지점을 씬 지오메트리에 대해 실제로 추적하지 않습니다. 레이의 물리적
  타당성은 Sionna 백엔드에서만 판단하세요.
- 결과는 프로젝트별로 보존됩니다: 경로 결과는 프로젝트 폴더의
  `results/{backend}_paths_{NNN}.json`에 쌓이고, 종류별 최신 결과는
  프로젝트를 열 때 함께 로드됩니다.
- Results 패널의 **A/B compare (pin A → re-solve → B)** 는 현재 경로 +
  채널 결과를 기준선 **A**로 고정합니다. 파라미터를 바꾸고 다시 solve하면
  경로 수, 최강 경로 파워·게인, 최초 도달, RSRP/RSRQ/RSSI/RSS/SINR,
  RMS 지연확산의 A / B / Δ 표와 출처 칩 두 개 — *solver config*(솔버 노브만)와
  *scene*(디바이스·재질·지오메트리; 의도한 파라미터 편집이면 *scene differs*로
  보이는 게 정상) — 가 표시됩니다. 핀은 클라이언트 전용이라 지우거나
  프로젝트를 바꾸기 전까지 유지되며, 디스크에는 아무것도 추가로 쓰지 않습니다.
- Results 패널의 **Run history** 접이식 섹션이 결과 탐색기입니다: 지난
  실행을 종류별로 묶어 보여주고, 클릭 한 번으로 다시 로드하며, 라벨을
  붙이고, 정리할 수 있습니다(**Keep latest** N per kind →
  **Prune old results**; 라벨 붙은 실행은 보존).
- 계산 후 씬이 바뀌면 결과에 **⚠ stale** 배지가 붙습니다 — 오래된 숫자를
  조용히 보여주는 일은 없으니, 다시 실행해 갱신하세요.

---

## 관련 문서

- [시작 가이드](getting_started.ko.md) — 설치, 첫 프로젝트, 모드 둘러보기
- [TUTORIAL](../../TUTORIAL.ko.md) — 15분 첫 세션 전체 흐름
- [엔진](../engines.ko.md) — 다른 Sionna RT 버전으로 paths 솔브
- [Sionna 버전](../sionna_versions.ko.md) — 버전별 기능·재질 변천사
- [정확도](../accuracy.ko.md) — RT 정확도의 한계와 측정 보정
- [ML 데이터셋](../ml_datasets.ko.md) — 솔브 결과를 학습 데이터로
