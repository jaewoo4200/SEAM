# 더 나아가기: 선택 설정, 저장된 config, 이론, API

> [English](going_further.md) · **한국어**

**수준: Advanced.** [15분 튜토리얼](../../TUTORIAL.ko.md)은 단계마다 한 가지 길만
갑니다. 이 가이드에는 튜토리얼에서 뺀 내용이 있습니다: 선택 AI·보정 기능, 솔버
노브와 프리셋과 저장된 config, radio map 변형, 채널 지표의 이론, 논문용 그림
내보내기, 그리고 기존 Scenario playback 카드와 UE trajectory 카드. 각 절은 이어지는
튜토리얼 단계의 이름을 땄습니다. 대부분 **Advanced** 수준이 필요합니다. 툴바에서
**Advanced** 를 누르세요. UI 버튼이 없는 엔드포인트는 README의
[프로그래매틱 API](../../README.ko.md#프로그래매틱-api-ui-없는-엔드포인트) 절에
있습니다.

---

## 2. 재질 하나 지정하기: 더 나아가기

(선택) **AI Assist** 탭에서 *Suggest RF materials (all unassigned)* 를 누르면
규칙 기반 제공자가 후보를 제안합니다(예: `window_01 → itu_glass`, evidence 표시).
각 카드에서 **Approve / Reject / Edit** 후 **Apply decisions (N)** 을 눌러야
비로소 적용됩니다. 아무것도 자동 적용되지 않습니다.

**(선택) 자연어 규칙으로 일괄 지정하기.** 프림 하나씩 제안받는 대신, "창문은 유리,
이름에 concrete 가 들어간 벽은 itu_concrete" 같은 **자연어 지시 한 문장**을 AI Assist
의 규칙 입력란에 넣으면(`POST /api/projects/{id}/ai/generate-rules`) 검토 가능한
**지정 규칙** 목록으로 바뀝니다. 각 규칙은 `이름에 포함될 문자열들 → RF 재질 id`
형태이고(대소문자 무시 부분일치), 프로젝트 라이브러리에 없는 재질을 가리키는 규칙은
경고와 함께 버려집니다(모델이 없는 재질을 만들 수 없음). 규칙을 확인·수정한 뒤
**Apply rules (N)**(`POST …/ai/apply-rules`)를 누르면, 일반 제안과 **완전히 같은
검토·적용 화면**에 매칭된 프림들이 `rule_assigned` 근거로 올라오고, 승인하기 전까지는
씬이 바뀌지 않습니다. 이미 **reject** 한 프림은 그대로 유지되고 다시 제안되지 않습니다.

**(선택) 검증 결과 설명 듣기.** **Validate** 로 나온 경고들이 무슨 뜻이고 무엇을
해야 하는지 헷갈리면 Validation 패널의 **Explain with AI**(`POST …/ai/explain-validation`)를 누르세요.
씬 검증을 돌린 뒤 각 이슈를 평문으로 풀어 설명해 줍니다(예: "프림 3개가 미지정이며,
28 GHz 에서 ITU 지면 재질이 대역 밖이라 `ground_28ghz` 로 바꾸세요"). 씬을 절대
바꾸지 않는 읽기 전용 기능이고, 각 이슈에는 UI 가 원클릭으로 보여 주는
`suggested_actions`(권장 조치)가 함께 붙습니다. AI 서버가 없으면 규칙 기반 제공자가
이슈 코드로 만든 템플릿 설명을 돌려줍니다.

**(선택) 측정값 CSV 불러오기.** 실측 링크 데이터(수신 위치 + 측정 path gain)를
CSV 로 붙여넣어 `POST /api/projects/{id}/calibrate/measurements/import-csv` 로
불러오면 `MeasurementSample` 목록으로 파싱되고(건너뛴 행 수·경고 함께), 이후
`GET …/calibrate/measurements` 로 다시 조회됩니다. 이 측정값이 위의 재질 보정과
RF 판별의 입력이 됩니다.

**(선택) RF 판별 — 측정으로 시각적으로 같은 재질 구분하기.** 유리처럼 눈으로는
똑같아 보여도 RF 관통손실이 크게(mmWave 에서 약 2.5–23.6 dB) 갈리는 재질은
카메라·텍스처 이름만으로 못 가립니다. 후보 재질 몇 개와 측정된 링크별 path gain 을
넣어 `POST /api/projects/{id}/calibrate/disambiguate` 를 호출하면, 각 후보를 해당
프림에 바인딩·재시뮬레이션해 측정과의 RMSE 가 가장 낮은 후보(`best_material_id`)를
돌려줍니다. 후보들의 RMSE 차가 0.05 dB 미만이면 그 위치에서는 구분 불가로 판단해
`best_material_id` 를 비우고 "indistinguishable" 경고를 반환합니다(프림에 더 가까운
측정을 추가하세요). 실제 재질 분리는 Sionna 백엔드에서 이뤄지며, mock 은 흐름
테스트용입니다.

**(선택) 임팩트 평가 — 이 재질이 링크에 얼마나 중요한가.**
`POST /api/projects/{id}/analyze/material-impact` 는 같은 TX→RX 를 지정재질 씬과
단일 기준재질 씬(`baseline_material_id`, 기본 `itu_concrete`)에서 각각 풀어
위치별 **NMSE / 코사인 유사도 / dRSS / 용량(Mbps)** 을 돌려줍니다(KICS 2026). NMSE 가
0 dB 에 가깝고 dRSS 가 크면 그 위치는 재질을 제대로 지정하는 것이 중요하다는 뜻이고,
NMSE 가 매우 낮고 코사인≈1·dRSS≈0 이면 기하/LoS 가 링크를 지배해 재질 영향이 작다는
뜻입니다(`sensitive_nmse_db`, 기본 −60 dB 초과 위치는 material-sensitive 로 표시).

---

## 3. 경로 시뮬레이션: 솔버 노브, 프리셋, 저장 구성

**Simulation** 패널의 **Global** 섹션에서 **Backend**(auto/mock/sionna),
**Frequency**(기본 28 GHz), **Seed** 등을 조정할 수 있습니다. **Paths** 섹션에는
**Max depth**, **Samples / it (log 10)** 슬라이더와 메커니즘 체크박스(Line of
sight, Specular reflection, Diffuse reflection, Refraction, Diffraction, Edge
diffraction, Lit-region diffraction)가 있습니다. 레이를 지우려면 **Remove**.

**정확도 프리셋(Preset).** 솔버 노브를 하나씩 만지는 대신, **Preset** 드롭다운에서
대표 배치 시나리오를 고르면 관련 노브가 한 번에 세팅됩니다: **28 GHz Indoor Lab**
(depth 5, 반사+굴절+산란, 격자 0.25 m), **28 GHz Outdoor Campus**(depth 3, 반사+산란,
2 m), **3.5 GHz Urban Macro**(depth 4, 반사+굴절+회절, 5 m), **60 GHz Indoor**(depth 4,
반사+굴절, 0.25 m). 프리셋은 경로 설정과 라디오맵 격자를 함께 바꾸며 백엔드·TX·RX
선택은 건드리지 않습니다. 노브를 손으로 바꾸면 자동으로 **Custom** 으로 전환됩니다.
프리셋은 출발점일 뿐 정답이 아니므로, 실측이 있으면 재질 보정으로 잔차를 줄이세요.

**저장 구성(Stored configs).** 프로젝트에는 시뮬레이션 구성을 여러 개 저장할 수 있습니다.
Sample Demo에는 **Default 28 GHz**(`default`, 프로젝트를 열 때 쓰는 구성)와 **Sensing demo
(3.5 GHz)**(`sensing_fr1`)가 있고, 둘 다 **Preset** 드롭다운 맨 위 *Stored configs* 묶음에
나옵니다. 하나를 고르면 그 구성이 경로·라디오맵 설정에 그대로 들어가고, 그 뒤의 모든 솔브가
그 구성으로 돌며 결과에 그 구성의 id가 붙습니다(드롭다운 아래 줄에 *Results tagged
`sensing_fr1`* 처럼 표시). 노브를 바꾸면 위와 같이 **Custom** 으로 바뀌고 그 줄에
*(edited)*가 붙지만, id는 그대로입니다. `sensing_fr1`이 활성이면 패널 맨 아래 버튼이
**Save to stored config "Sensing demo (3.5 GHz)"** 로 바뀌어 바꾼 값을 그 구성에 다시 쓰고,
첫 번째 구성이 활성이면 예전처럼 **Save as project default** 입니다.

---

## 4. 라디오맵: SINR, 영역 정밀화, 메시 라디오맵

**다중 TX SINR·서빙 셀 지도.** 씬에 TX 가 여러 개면 **Metric** 을 **SINR (multi-TX)**
(`sinr_db`) 로 두어
동일채널 간섭이 반영된 참 SINR(`S/(I+N)`) 지도를 그릴 수 있습니다. 이때 결과에는 각
셀의 **서빙 TX**(그 셀에서 가장 센 TX)가 함께 담겨(`serving_tx`), 어느 셀을 어느 기지국이
담당하는지 색으로 구분됩니다(단일 TX 씬에서는 SINR 이 SNR 로 되돌아갑니다).

**영역 정밀화(region refinement).** 관심 영역만 더 촘촘히 보고 싶으면 전체 맵을 다시
풀 필요 없이, 그 영역의 중심·크기(`center_xy`/`size_xy`)를 지정하고 더 작은 **Cell
size** 로 다시 계산하면 됩니다. 계산되지 않은 셀은 값을 지어내지 않고 빈칸으로 둡니다.

**메시 라디오맵(표면 커버리지).** 수평 평면 대신 실제 **벽면·바닥·도로 표면 위**에
커버리지를 칠하려면, 대상 프림을 선택하고 **Results** 패널의 **Mesh radio map** 섹션을 열어
**Run mesh radio map** 을 누르세요(`POST /api/projects/{id}/simulate/mesh-radio-map`). 각 삼각형 중심에
탐침 수신기를 면 법선 방향으로 살짝 띄워 놓고 풀며, 삼각형이 예산(`max_triangles`,
기본 2000)을 넘으면 k 개마다 하나씩 샘플링합니다. 3D 뷰가 파사드/바닥을 그대로
색으로 덮어 커버리지 사각지대를 표면 위에서 바로 확인할 수 있습니다.

---

## 6. 채널 분석: Live parameters와 이론

### Live parameters — 파라미터 즉시 조정 → 자동 재분석

Channel analysis 패널의 **Live parameters** 영역에서 다음 값을 슬라이더/입력으로 바로
조정할 수 있습니다: **Frequency (GHz)**, **Bandwidth (MHz)**, **TX power (dBm)**,
**Noise figure (dB)**, **SCS (kHz)**(부반송파 간격; 15=LTE, 30=5G FR1 기본,
60/120도 선택). 값을 바꾸면 **현재 TX↔RX 쌍이 이미 분석된 상태일 때 자동으로
재분석**되어(디바운스), Link budget·지표가 즉시 갱신됩니다. SCS 옆에는 현재
대역폭에서의 **N_RB**(자원블록 수 = ⌊BW/(12·SCS)⌋)가 함께 표시됩니다.
**Reset to config** 버튼은 이 값들을 현재 솔버 설정과 TX 디바이스 값으로 되돌립니다.

### 3GPP 측정 지표 (한 줄 요약)

Link budget에는 RSS·SNR·SINR·경로손실과 함께 3GPP TS 38.215 스타일 측정량이 나옵니다:

- **RSRP** (Reference Signal Received Power): 자원요소(RE)당 평균 수신전력 =
  `RSS − 10log10(N_sc)`. 광대역 RSS를 점유 부반송파에 균등 분배한 값.
- **RSSI** (Received Signal Strength Indicator): 대역 내 총 수신전력 = 신호+간섭+잡음
  선형 합(다중 TX 씬에서는 간섭 전력도 포함).
- **RSRQ** (Reference Signal Received Quality): 링크 품질 = `N_RB·RSRP/RSSI`;
  간섭·잡음 무시 신호지배 상한은 `10log10(1/12) = −10.79 dB`(간섭이 있으면 그 아래).

### 다중 TX 동일채널 간섭 (SINR)

씬에 TX가 여러 개면 **서빙 TX 이외의 모든 TX가 RX에 만드는 레이트레이싱 수신전력의
합**을 동일채널 간섭 `I`로 잡습니다. 이때 Link budget의 **SINR = S/(I+N)** 은
잡음만 쓰는 SNR보다 낮아지고, **간섭 전력**·**간섭원 수(num_interferers)**가 함께
표시되며, RSSI·RSRQ·Shannon 용량도 모두 이 간섭을 반영합니다. 간섭 TX가 없으면
`SINR = SNR`로 되돌아갑니다. 모든 간섭 TX가 같은 자원에서 동시에 송신하는
**풀버퍼(full-buffer) 최악조건** 가정이며(스케줄러/부분부하 모델 없음), 서빙 셀은
TX 선택으로 바꿀 수 있습니다.

### 논문용 그림 내보내기

- 모든 그림은 **흰 배경 · Times New Roman(serif) 논문 스타일**로 렌더됩니다.
- 각 차트 프레임에는 **PNG / SVG / CSV export** 버튼이 내장되어, 그림을 그대로
  비트맵/벡터로 저장하거나 원 데이터를 CSV로 뽑을 수 있습니다.
- KPI 표 전체를 `metric,value,unit` CSV로 받는 **Export all (CSV)** 버튼도 있습니다.

### 뷰포트 내보내기 버튼 — Snapshot vs Render

뷰포트 왼쪽 위의 카메라 버튼과 필름 버튼으로 씬 이미지를 저장합니다:

- **Snapshot**(카메라 아이콘) — **보이는 그대로(WYSIWYG) PNG 저장.** 현재 화면(레이·마커·오버레이
  포함)을 캔버스 전체 해상도로 그대로 내보냅니다. 논문/슬라이드용 스냅샷에 적합.
- **Render**(필름 아이콘) — **Mitsuba 오프라인 렌더.** 물리 기반 경로추적으로 (느리지만) 물리적
  으로 셰이딩된 이미지를 별도로 렌더합니다. 화면에 보이는 실시간 뷰가 아니라
  오프라인 렌더 결과라는 점에 유의하세요.

---

## 8. 액터 + 시나리오: Scenario playback 카드

튜토리얼은 **Motion** 카드에서 시나리오를 실행합니다. Advanced에서는 그 아래의 기존
**Scenario playback** 카드가 **Receiver motion** 선택과 **Sensing (ISAC)** 양식을
더합니다([10분 sensing](sensing_quickstart.ko.md)):

1. **Results** 모드에서 **Scenario playback** 패널을 엽니다(처음에는 접혀 있는 도킹 카드입니다.
   헤더의 **▸** 를 누르세요).
2. **Num frames**(예: 20)와 **dt**(s)를 설정합니다. 프레임마다 레이를 따로 추적합니다.
   자기 경로를 가진 수신기는 같은 시계에서 그 경로를 걷습니다(`rx_001` 에 경로를 주려면
   인스펙터의 **Route** 섹션을 쓰세요:
   [trajectory_uav.md 2절](trajectory_uav.ko.md)). 경로가 시나리오보다
   길면 패널이 **Fit to routes** 를 제안합니다. UE 궤적을 한 번 실행하고 나면(9절) 여기에
   **Receiver motion** 셀렉트도 나타납니다. **Scene routes and actors (default)** 를 그대로
   두거나, 그 실행을 대신 재생하려면 *Override with trajectory …* 를 고르세요.
3. **Simulate scenario** 를 누릅니다.
4. 재생 트랜스포트(▶ / ⏸, 프레임 슬라이더, ⟳ 반복, 속도 0.5×~4×)로 타임라인을
   재생하며, 프레임별 **Link metrics**(RSS / SINR / 경로 수)를 확인합니다. 뷰포트 왼쪽
   위 배너에 `Scenario · frame 5 / 20 · t = 0.40 s` 가 표시되고, 그동안 디바이스는 프레임
   위치에 서 있으며 이동 기즈모가 없습니다. **Back to scene** 을 누르면 저장된 위치로
   돌아옵니다.

---

## 9. 궤적 라이브 레이: UE trajectory 카드

튜토리얼은 **Motion** 카드에서 UE trajectory 카드의 기본값으로 궤적을 실행합니다.
Advanced에서는 **UE trajectory** 카드가 저장하지 않는 직선 실행, 점 개수, 지형
따라가기도 다룹니다(모든 필드는 [trajectory_uav.md](trajectory_uav.ko.md) 3절에
있습니다):

1. **Results** 모드의 **UE trajectory** 패널에서(처음에는 접혀 있는 도킹 카드입니다. 헤더의
   **▸** 를 누르세요) **Run:** 을 **Straight line start → end (not saved)** 로 둡니다(경로가
   있는 수신기가 없으면 이것만 고를 수 있고, 이번 실행에서만 첫 수신기 `rx_001` 을
   움직입니다). 그리고 이동 구간(**Start** / **End**), **Num points**, **dt**를 설정합니다.
   start/end 는 숫자로 직접 입력하거나,
   **⌖ Pick start → end in viewport** 를 눌러 **뷰포트에서 두 점을 클릭**해
   지정합니다 — 첫 클릭이 start, 둘째 클릭이 end 가 되고, 씬 지오메트리를 보며
   경로를 그리듯 찍을 수 있습니다.
2. 픽킹하는 동안 start→end 를 잇는 **점선 미리보기 선(dashed preview line)** 이
   뷰포트에 그려져 실제 이동 구간을 눈으로 확인할 수 있습니다.
3. (선택) **Follow terrain** 체크박스를 켜면 각 웨이포인트의 z 가 그 아래 지형
   표면에 스냅된 뒤 높이 오프셋만큼 올라갑니다 — 경사 실외 지형에서 RX 높이를
   일정하게 유지할 때 씁니다(실내 씬은 끄세요).

(선택) **Live & AI** 섹션(**Simulation** 패널 맨 아래, 접혀 있음)의 **Live sync**를 켜면 씬을
2초마다 폴링해 디바이스/액터 위치를 뷰어에 반영합니다.

---

## 관련 문서

- [../../TUTORIAL.md](../../TUTORIAL.ko.md): 이 절들이 이어지는 15분 튜토리얼
- [simulation.md](simulation.ko.md): 경로, radio map, 빔포밍, 채널 분석 자세히
- [materials_and_ai.md](materials_and_ai.ko.md): RF 재질, 검증, AI Assist
- [trajectory_uav.md](trajectory_uav.ko.md): 수신기 경로, UE trajectory 카드, UAV 액터
- [sensing_quickstart.md](sensing_quickstart.ko.md): 첫 sensing 실행
