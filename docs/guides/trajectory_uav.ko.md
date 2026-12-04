# 궤적과 UAV: 이동 수신기, 재생, POV 뷰

> [English](trajectory_uav.md) · **한국어**

**수준: Basic.** 기본 흐름은 Basic으로 충분하고, Advanced로 표시한 절은 Advanced 수준이 필요합니다(툴바에서 **Advanced** 를 누르세요). 정적 TX→RX 솔브가 한 순간의 스냅샷이라면, **궤적(trajectory)** 은 수신기가
씬을 날거나 달리거나 걸어가는 동안 링크가 어떻게 변하는지를 보여줍니다. 이
가이드에서는 수신기 자신의 경로(씬에 저장됨), 그 경로를 따라 솔브하는 UE 궤적
실행, 안테나를 부착한 UAV 액터, 뷰포트에서 무엇이 디바이스를 움직이는지 알려
주는 배너, 그리고 엔티티별 POV 인셋을 다룹니다. 전 과정이 Mock 백엔드만으로
동작하므로 GPU/Sionna RT 없이 그대로 따라 할 수 있습니다.

---

## 1. 수신기를 움직이는 세 가지 방법

| 방식 | 위치 | 무엇이 움직이나 |
|---|---|---|
| **수신기 경로** | **Visual** 모드 → RX 선택 → 인스펙터 **Route** 섹션 | 수신기 자체. 경로는 씬에 저장되고, 시나리오는 수신기를 그 경로를 따라 움직이며, UE 궤적 실행은 그 경로를 따라 솔브합니다. |
| **UE 궤적 실행** | **Results** 모드 → **Motion** 탭: **Motion** 카드, 또는 **UE trajectory** 카드(Advanced) | 저장된 경로들(UE trajectory 카드의 **Scene routes (N receivers)**)을 실행하거나, Advanced에서는 저장하지 않는 직선을 따라 수신기 하나를 움직입니다. 스텝마다 한 번씩 솔브하고 레이도 함께 나옵니다. |
| **액터 비행 경로** | 액터 선택 → 인스펙터 **Trajectory** 섹션 | 액터(예: UAV)가 자신의 웨이포인트를 따라가고, 액터에 부착된 수신기가 함께 이동합니다. |

수신기는 자신의 경로를 따르거나 액터에 타거나 둘 중 하나이며, 둘 다일 수는
없습니다. 모든 보기에서 지키는 규칙은 하나입니다: **디바이스 하나 = 마커 하나**.
움직이는 것은 수신기 자신의 마커이고, 그 마커는 계속 선택할 수 있으며,
뷰포트 왼쪽 위의 배너가 그 마커를 움직이는 시계가 무엇인지 알려 줍니다.

UE 궤적 실행의 결과는 스텝별 샘플 시계열(**RSS / path gain / SINR / RMS
delay spread / 경로 수**)과 스텝별 레이이며, 뷰어에서 재생할 수 있습니다.

---

## 2. 따라 하기: `rx_001` 에 경로 주기

Sample Demo를 씁니다(`rx_001` "Street RX" 는 도로 위에 서 있고, 자동차
`car_001` 이 그 도로를 달립니다). 단계마다 눌러야 할 버튼 이름을 그대로 적었습니다.

1. **수신기를 선택합니다.** **Visual** 모드에서 씬 트리나 뷰포트의 `rx_001` 을
   클릭합니다. 인스펙터에 디바이스 카드가 나타나고, 그 안의 **Route** 섹션(기본으로
   펼쳐짐)에 *Fixed at its position.* 이라고 적혀 있습니다.
2. **경로를 그립니다.** **Draw from here** 를 누릅니다. 경로는 항상 수신기에서
   시작합니다. `rx_001` 에서 마우스까지 선이 따라오고, 뷰포트 위쪽 배너에
   `Route for rx_001 · 0 points · Enter or Esc saves · × discards` 가 표시됩니다.
   수신기에서 동쪽으로 약 15 m 떨어진 도로 위 한 점을 클릭한 뒤 **Finish (1)**
   을 누릅니다(Enter나 Esc도 같습니다). 한 번만 클릭해도 됩니다. 경로는 `rx_001`
   의 위치와 클릭한 점으로 이루어집니다. 점을 더 클릭하면 구간이 늘어납니다.
   **×** 는 찍은 점을 버리고 *Route not saved.* 를 보여 줍니다. 클릭한 점은 클릭한
   표면에서 **Height above surface (m)**(기본 1.5)만큼 위에 놓입니다.
3. **저장된 내용을 확인합니다.** 알림에 *Route of rx_001 saved* 가 뜹니다. 이제
   Route 섹션에는 `2 points · 15.0 m · one pass 10.0 s · once` 같은 요약, 웨이포인트
   표, 진행 속도 칸이 보입니다. 씬 트리에서는 `rx_001` 뒤에 **route** 배지가
   붙고(툴팁에 점 수, 길이, 모드), 뷰포트는 경로를 수신기 색의 점선으로 그립니다.

   ![Visual 모드에서 선택한 rx_001: 도로를 따라 그린 점선 경로, 씬 트리의 route 배지, 요약·웨이포인트 표·진행 속도 칸·Preview 줄이 있는 인스펙터의 Route 섹션](../images/17_rx_route.png)
   *점 2개짜리 경로를 가진 `rx_001` — 도로를 따라 그린 점선, 씬 트리의 **route** 배지, 그리고 요약, 웨이포인트 표(**start**, **2**), **Speed (m/s)**, **Mode**, **Preview**, **Remove route** 가 있는 **Route** 섹션.*

4. **미리 봅니다(솔브 없음).** Route 섹션의 **Preview** 줄에서 **▶** 를 누릅니다.
   `rx_001` 마커가 점선을 따라 실제 시간으로 움직이고, 배너에
   `Route preview · rx_001 · t = 3.2 / 10.0 s` *(Inspector › Route)* 와 **Back to
   scene** 버튼이 표시됩니다. 슬라이더를 끌어 원하는 시점으로 옮길 수 있습니다.
   미리보기는 마커만 움직이고 레이는 그리지 않습니다. **⏸** 는 잠시 멈추고,
   **Back to scene** 은 미리보기를 끝내고 마커를 시작점으로 되돌립니다.
5. **레이와 함께 재생합니다.** **Results** 모드로 바꾸고 **Motion** 탭을 누릅니다.
   **Motion** 카드의 **What moves?** 아래에 `rx_001 · 2 points · 15.0 m · 1.5 m/s ·
   once` 행과, 궤적이 있는 액터마다 한 행(Sample Demo에서는 `car_001`, `human_001`,
   `uav_001`)이 모두 체크된 채 나옵니다. 액터 행의 체크를 꺼서 `rx_001` 만 남기면
   버튼이 **Simulate trajectory** 로 바뀝니다. 누른 뒤 카드의 재생 버튼을 누릅니다.
   `rx_001` 자신의 마커가 스텝마다 레이와 함께 경로를 따라 움직이고, 배너에
   `RX route playback · rx_001 · step 3 / 8` *(Results › Motion)* 가 표시됩니다.
   경로를 따라 8개 점으로 실행합니다. 점 개수 등은 UE trajectory 카드(3절,
   Advanced)에서 정합니다.
6. **자동차와 함께 시나리오를 돌립니다.** 모든 행을 다시 체크합니다. 버튼이
   **Simulate scenario** 로 바뀝니다. **Num frames** 는 20이고 **dt** 는 이미 경로에
   맞춰져 있어서, 마지막 프레임이 `rx_001` 경로의 끝에 닿습니다. **dt** 를 바꿔
   시나리오가 경로보다 짧아지면 카드가 알려 주고, **Fit to routes** 가 **dt** 를 다시
   맞춥니다. **Simulate scenario** 를 누른 뒤 재생 버튼을 누릅니다. `car_001` 이
   도로를 달리는 동안 `rx_001` 이 자신의 경로를 걷고, 배너에
   `Scenario · frame 5 / 20 · t = 2.11 s` *(Results › Motion)* 가 표시됩니다.
   `rx_001` 을 클릭하면 선택은 되지만 이동 기즈모는 나타나지 않고, 배너 둘째 줄에
   *rx_001 moves with the Scenario. Back to scene to move or delete it here.* 가
   표시됩니다. **Back to scene** 을 누르면 모든 디바이스가 저장된 위치로 돌아옵니다.

   ![Motion 탭에서 시나리오를 돌린 뒤의 Motion 카드(Starter에서 찍은 화면으로, 궤적이 있는 액터는 차뿐): 경로가 있는 rx_001과 car_001이 체크된 What moves?, 트랜스포트, Link metrics](../images/20_motion_card.png)
   *시나리오를 실행한 뒤의 **Motion** 카드: **What moves?** 의 행들, 트랜스포트, **Link metrics**. 이 화면은 궤적이 있는 액터가 차뿐인 Starter이며, Sample Demo에서는 `human_001` 과 `uav_001` 도 나옵니다.*

7. **경로를 지웁니다.** **Visual** 모드에서 `rx_001` 을 선택한 채 Route 섹션의
   **Remove route** 를 누릅니다. 알림에 *Removed the route of rx_001; it is fixed
   at its position. Undo restores the route.* 가 뜨고, **route** 배지와 점선이
   사라집니다.
8. **되돌립니다.** **↶ Undo**(왼쪽 아래) 또는 Ctrl+Z를 누릅니다. 경로와 수신기
   위치가 함께 돌아옵니다. 경로 추가, 편집, 삭제는 각각 실행 취소 한 단계이고,
   **↷ Redo**(Ctrl+Shift+Z)를 누르면 다시 지워집니다.

### 경로를 추가하는 다른 방법

- **Pick start and end** — 뷰포트에서 시작점과 끝점을 클릭합니다. 수신기는
  **시작점으로 옮겨지고**(선택 배너에도 그렇게 적혀 있습니다), 경로는 거기서
  끝점까지 이어집니다.
- **Import JSON…** — JSON 파일에서 웨이포인트를 불러옵니다(직교 `x/y/z` 와 지리
  `lat/lon` 자동 감지, 지리 좌표는 씬의 측지 앵커 필요). 수신기는 불러온 첫 점으로
  옮겨집니다. 웨이포인트별 안테나 방향은 그대로 유지되고, 이때 섹션에
  *Orientation per waypoint: k set (from import)* 와 **Clear orientations** 버튼이
  나타납니다. 지하로 들어간 점은 저장 알림에 ⚠ 로 표시됩니다. 포맷 상세:
  [../point_import.ko.md](../point_import.ko.md).

경로가 있으면 **Redraw from here** 로 수신기에서 시작하는 새 경로를 그릴 수
있습니다(기존 경로를 대체하며, Undo로 되돌릴 수 있습니다).

### 웨이포인트 표

행 이름은 **start, 2, 3, …** 입니다. **start** 행은 수신기의 위치이므로 표에서는
고칠 수 없습니다(*The start is the receiver's position. Drag the receiver or edit
its Position to move the whole route.*). 나머지 행에는 편집 가능한 **X / Y / Z**
칸(칸을 벗어나거나 Enter를 누르면 저장), 순서를 바꾸는 **↑ / ↓**, 뒤에 점을
끼워 넣는 **+**, 행을 지우는 **×** 가 있습니다. 경로에는 점이 2개 이상 있어야
하므로, 점이 2개면 × 가 비활성화됩니다(*A route needs at least 2 points. Use
Remove route to make the receiver fixed.*). 행 이름을 클릭하면 점선 위의 그
웨이포인트가 강조됩니다. 지면 아래나 씬 범위 밖의 점은 그 행에 주황색 ⚠ 메모가
붙습니다. 표 아래의 **+ Waypoint** 는 마지막 점 뒤에 점을 추가하고,
**⌖ Pick waypoint** 는 뷰포트에서 클릭한 점을 추가합니다.

진행 속도와 모드:

- **Speed (m/s)** — 일정한 이동 속력이며, 각 구간에 길이 / 속력만큼 시간이
  걸립니다. 새 경로는 1.5 m/s로 시작합니다. 칸을 비우면(플레이스홀더 *time per
  step*) 시간으로 진행합니다.
- **Time per step (s)** — 웨이포인트 사이가 얼마나 멀든 한 스텝에 걸리는
  초입니다. 속력이 지정돼 있으면 흐리게 표시되고 쓰이지 않습니다.
- **Mode** — **Once (stop at the end)**, **Loop (jump back to the start)**,
  **Ping-pong (back and forth)**.

0 이하의 값은 칸 아래에 거부 메시지가 뜹니다(*Speed must be above 0 m/s*,
*Time per step must be above 0 s*, *Enter a number*).

### 경로가 있는 수신기 옮기기

수신기의 위치가 곧 경로의 시작점입니다. 기즈모로 수신기를 끌거나, 카드의
**X / Y / Z**(*Position (moves the whole route)* 라고 표시됨)를 고친 뒤 **Apply**
를 누르면 **경로 전체**가 같은 만큼 한 번의 저장(실행 취소 한 단계)으로
옮겨집니다. 점선은 드래그를 따라오고, **Auto update** 가 켜져 있으면 레이도
드래그를 따라오다가 놓은 뒤 다시 솔브됩니다. 경로가 있는 수신기의 속도 칸은
비활성화됩니다: *Velocity: Comes from the route.* 경로를 줄 때 수신기에 속도가
있었거나 시작 방향이 달랐다면, 저장 알림이 무엇을 지웠는지 알려 주고 Undo로
되돌릴 수 있습니다.

일반 솔브(Simulate paths, 채널 분석, 센싱, ISAC)는 수신기를 경로의 시작점에 두고
경로의 시작 속도로 움직이는 것으로 계산합니다(Sionna 백엔드에서는 이 속도가
도플러를 만듭니다).

---

## 3. UE trajectory 패널

**수준: Advanced.** 기존 **UE trajectory** 카드와 다음 소절의 **Scenario playback**
카드는 Advanced에서 **Motion** 탭의 Motion 카드 아래에 보입니다. Basic에서는 Motion
카드의 `▸ 2 advanced cards` 줄 뒤에 숨어 있습니다. Motion 카드와 같은 요청을 보내고,
선택지가 더 많습니다.

![Results 모드의 RX route playback: Back to scene 이 있는 배너 RX route playback · rx_001 · step 3 / 8, 도로 위 rx_001 에서 끝나는 그 스텝의 레이, 그리고 Run: Scene routes (1 receiver)·rx_001 행·재생 줄이 있는 UE trajectory 패널](../images/18_rx_route_playback.png)
*`rx_001` 의 경로를 따라 돈 실행의 8스텝 중 3번째 — 배너가 시계를 알려 주고, `rx_001` 자신의 마커가 그 스텝의 레이를 받으며, **UE trajectory** 패널(여기서는 띄워 둠)에 **Run:** **Scene routes (1 receiver)**, 경로 행, 재생 줄이 보입니다.*

**Run:** 은 실행에서 무엇을 움직일지 고릅니다:

- **Scene routes (N receivers)** — 경로가 있는 수신기가 하나라도 있으면 기본값.
  경로가 있는 수신기마다 행이 하나씩 있고(`rx_001 · 2 points · 15.0 m · 1.5 m/s ·
  once`), 행의 체크박스를 끄면 이번 실행에서만 빠집니다. **Edit in Visual** 은 그
  수신기를 Visual 모드에서 선택해, Route 섹션에서 편집할 수 있게 합니다. 여기에는
  삭제 버튼이 없습니다. 경로 삭제는 인스펙터에서 합니다. 시간 간격은 경로들의
  진행 속도에서 정해지므로(*Time step … s (from the routes' pace)*) **dt** 칸이
  없습니다. 실행이 경로를 그대로 재현하지 못하면 메모가 알려 줍니다. loop와
  ping-pong 경로는 한 번만 지나가고, 길이(시간)가 다른 경로들은 한 시계를 함께
  쓰며, 구간 길이가 다른 시간 진행 경로는 고른 속도로 움직입니다. **Scenario** 는
  모두 그대로 재생합니다.
- **Straight line start → end (not saved)** — 이번 실행에서만 씬의 첫 수신기를
  직선을 따라 움직입니다(*Moves rx_001 (the first receiver).* 그 수신기에 경로가
  있으면 *It has a saved route; this run ignores it.*). **⌖ Pick start → end in
  viewport** 는 두 번 클릭해 두 점을 정하고(점선 노란 선이 구간을 미리 보여 줌),
  **Start at RX** 는 첫 수신기 위치로 **Start** / **End** 를 채우며, **dt** 는
  스텝당 초를 정합니다.

실행 선택 아래:

- **Draw from here** 와 **⤓ Import JSON…** 은 Route 섹션과 똑같이 경로를
  추가하거나 바꾸고 수신기에 저장합니다. 수신기가 여럿이면 셀렉트로 대상을
  고릅니다(이미 경로가 있으면 *(redraw)* 가 붙고, 액터에 탄 수신기는 목록에
  없습니다). 그린 경로는 수신기에서 시작하므로 점 N개를 클릭하면 구간이 N개입니다.
- **Follow terrain** 은 각 웨이포인트를 그 아래 표면에 드레이프한 뒤 **UE
  height** 만큼 올립니다(실외 경사; 실내에서는 끄세요). 저장된 경로에서는 기본으로
  꺼져 있습니다: *Drapes the routes at solve time; a Scenario uses the stored
  waypoints.*
- **Include fixed UEs**(Scene routes)를 켜면 이번 실행에 없는 수신기도 매 스텝
  씬 위치에서 함께 솔브됩니다.
- **Num points**(2–200)는 솔브 스텝 수이며, 모든 경로가 이 수로 리샘플링됩니다.

**Simulate trajectory** 를 누릅니다(경로가 둘 이상이면 **Simulate trajectory
(2 UEs)** 처럼 표시). 스텝마다 이동한 위치에서 TX→RX 전체 솔브가 한 번씩 실행되고,
TX가 여러 개면 스텝별 **SINR**·간섭도 함께 나옵니다.

결과 줄에는 UE id, *moving UE* 칩, 샘플 수와 백엔드, 그리고 트레일과 레이
오버레이를 즉시 지우는 **✕ Remove** 버튼이 표시됩니다.

### 시나리오에서

**Simulate scenario** 는 경로가 있는 모든 수신기를 액터와 함께 시나리오 시계에서
각자의 경로를 따라 움직입니다. `once` 경로가 끝나기 전에 시나리오가 끝나면,
백엔드가 수신기가 마지막 웨이포인트에서 얼마나 못 미쳐 멈추는지 경고합니다.
패널의 **Fit to routes** 로 이를 피할 수 있습니다. UE 궤적 결과가 하나라도 있으면
**Scenario playback** 패널에 **Receiver motion** 셀렉트도 나타납니다:
**Scene routes and actors (default)**, 또는 저장된 실행을 대신 재생하는
*Override with trajectory …*. 저장된 실행은 그 안에 든 수신기의 경로만 대신하고,
나머지 경로 수신기는 자기 경로를 따릅니다.

---

## 4. UAV 액터

### 생성과 포즈

씬 트리의 **Actors** 줄에서 **+UAV** 를 누릅니다(**+Car**, **+Human**,
**+Custom** 옆). UAV는 씬 중심 상공에 떠 있는 상태로 생성됩니다. 선택하면
인스펙터에 액터 카드와 함께 **Pose & size** 섹션이 나타납니다: **Name**,
**X / Y / Z (m)**, **Yaw (°)**, **Length / Width / Height (m)**, 그리고 **Apply**.
위치는 **Z-up ENU 미터**(X 동 · Y 북 · Z 상)이고 yaw는 +Z 축 기준 회전입니다.
뷰포트 기즈모로 드래그해 옮길 수도 있습니다.

UAV는 절차적 쿼드로터 모델(동체, 로터 암 4개, 스키드, 짐벌 카메라)로
렌더링됩니다. 넓은 실외 씬에서는 *시각* 모델이 디바이스 마커 수준의
가시성으로 확대됩니다 — 실제 0.6 m 드론은 캠퍼스 스케일에서 화소보다 작아
보이지 않기 때문입니다. RF 프로젝션은 실제 `size_m` 박스를 그대로 씁니다.

![UAV 액터 선택 화면: 이동 기즈모, 캠퍼스 위의 노란 웨이포인트 선, uav_001 → TX tx_001 POV 인셋, 그리고 POSE & SIZE·ATTACHED DEVICES·TRAJECTORY 웨이포인트 행이 있는 인스펙터](../images/12_uav_trajectory.png)
*선택된 `uav_001` — 뷰포트의 기즈모와 노란 비행 경로, 라이브 POV 인셋(uav_001 → TX tx_001), 부착 컨트롤(**Choose receiver…** / **Move onto actor**, **Attach in place (keeps its position)**)과 웨이포인트 표가 있는 액터 인스펙터.*

### 부착 디바이스 — 액터가 RF 엔드포인트가 되는 법

액터는 산란체일 뿐이고, **레이는 안테나에서 끝납니다**. UAV를 RF 엔드포인트로
만들려면 **Attached devices** 를 엽니다:

- 기존 수신기를 액터에 올리려면 셀렉트(처음에는 **Choose receiver…**)에서 고르고
  **Move onto actor** 를 누릅니다. 수신기가 액터 위로 옮겨져(정확한 위치는 버튼
  툴팁에 나옴) 함께 이동합니다. 알림에 *Moved rx_001 onto uav_001. Undo puts it
  back.* 가 뜹니다. 경로가 있는 수신기는 *rx_001 (has a route)* 로 표시되고 고를
  수 없습니다. 먼저 경로를 지우세요.
- 그 자리에 새 수신기를 만들려면 **New receiver** 를 고르고 **Move onto actor**
  를 누릅니다. **+ Attach TX here** 는 송신기(UAV 릴레이/기지국)를 만듭니다.
- **Attach in place (keeps its position)** 에는 모든 디바이스가 체크박스와 함께
  나열됩니다. 체크하면 그 디바이스가 지금 자리에서 부착됩니다.

부착된 디바이스는 **액터가 움직일 때 함께 이동**하므로, 경로 솔브는 항상 액터의
현재 위치에서 계산됩니다. 씬 트리에서는 액터에 탄 디바이스 뒤에 **on uav_001**
배지가 붙고, 그 수신기의 Route 섹션은 대신 자기 경로를 주는 방법을 알려 줍니다
(*rx_001 rides uav_001. Detach it in uav_001's Attached devices to give it its
own route.*).

### 비행 경로 — Trajectory 섹션

**Trajectory** 섹션의 **Define waypoints** 를 체크하면 액터에 비행 경로가
생깁니다. 각 웨이포인트 행에는:

- 행 번호(클릭하면 그 웨이포인트가 3D 뷰에서 강조),
- 편집 가능한 **X / Y / Z** 필드,
- **↑ / ↓** — 순서 바꾸기(이전/다음 웨이포인트와 교환),
- **+** — 이 행 뒤에 웨이포인트 삽입(다음 점과의 중간점; 마지막 행 뒤는
  X 방향 +2 m),
- **×** — 삭제(웨이포인트가 2개일 때는 차단 — 궤적에는 최소 한 구간이
  필요하므로, 경로 전체를 없애려면 **Define waypoints** 체크를 해제하세요).

표 아래의 **+ Waypoint** 는 액터의 현재 위치를 추가하고, **⌖ Pick
waypoint** 는 뷰포트에서 클릭한 점을 추가하며, **Record current pos** 는 방금
드래그해 놓은 포즈를 기록합니다. **dt**(s), **Speed**(m/s), **Mode**(`once` /
`loop` / `pingpong`)가 애니메이션을 제어하고, 재생은 시나리오에서 합니다: **Motion** 탭의
**Motion** 카드, 또는 Advanced의 **Scenario playback** 카드(`Simulate scenario` 가 모든 액터를 각자의 웨이포인트를
따라 움직입니다).

**진행 방식: dt 또는 Speed.** 기본값은 **dt** 진행입니다. 구간이 길든 짧든
구간 하나에 `dt`초가 걸리므로, 웨이포인트를 멀리 찍을수록 액터가 빨라집니다.
웨이포인트를 50 m 간격으로 찍은 드론은 `dt = 0.25 s`에서 200 m/s로 날고,
도플러도 이 속력을 따릅니다. 인스펙터는 Speed 칸 아래에 이렇게 정해진 속력을
보여 줍니다(*implied N m/s from dt*. 구간마다 다르면 최고 속력도 함께 표시하고,
최고 속력이 종류별 일반 속력의 3배를 넘으면 주황색). **Speed** 를 입력하면 그
일정한 속력으로 움직입니다. 각 구간에는 길이 / 속력만큼 시간이 걸리므로 긴
구간일수록 그만큼 오래 걸립니다. 입력칸의 플레이스홀더는 종류별 일반 속력(차
10, 사람 1.4, UAV 10, custom 5 m/s)을 제안할 뿐이고, 값을 입력하기 전까지는
비어 있는 상태(dt 진행)입니다. 속력이 지정돼 있는 동안 **dt** 는 흐리게
표시되고 쓰이지 않지만 값은 남아 있으며, 속력을 지우면 다시 dt로 진행합니다.
시나리오 프레임, 센싱 타깃의 t = 0 속도, 그 액터를 샘플링하는 데이터셋
(`actor_id`), AODT 산란체 경로, **⚡ Simulate paths along trajectory** 모두 같은
진행 방식을 따릅니다. 씬에는 `trajectory.speed_m_s` 로 저장됩니다
([../scene_format.ko.md](../scene_format.ko.md) 참고). 수신기 경로도 같은 진행
규칙을 씁니다.

궤적은 도플러 계산에 쓰이는 액터 속도도 정합니다(Sionna 백엔드).
`Simulate scenario` 는 프레임마다 그 시점의 속도를 씁니다. 그 밖의 경로
솔브(Simulate paths, 채널 분석, 데이터셋, **⚡ Simulate paths along trajectory**를
포함한 UE 궤적, GT 재생)에서는 액터가
작성한 자세에 그대로 있되 t = 0의 궤적 속도로 움직입니다. 그래서 TX와 RX가 정지해
있어도 그 액터에서 반사되는 경로에는 액터의 도플러가 붙고, 액터에 붙은 디바이스도
함께 움직입니다. 예외는 액터 자신의 경로를 샘플링하는 데이터셋으로, 이때 그 액터는
정지 상태입니다([sensing.ko.md](sensing.ko.md) 4절 참고).

이 속도는 궤적 접선 × 속력입니다. 정확히 경유점 시각이면 나가는 구간의 속도, `once`
궤적의 끝에서는 0(액터가 멈춤), pingpong 반환점에서는 반대 방향 구간의 속도입니다.
v0.1.14 이전에는 이런 프레임이 두 구간의 평균(10 m/s로 90° 꺾이면 7.07 m/s)이나
속력의 절반을 보고했으므로, 경유점 프레임의 도플러와 `velocity_true`는 v0.1.14에서
바뀌었습니다.

### ⚡ Simulate paths along trajectory

**`⚡ Simulate paths along trajectory`** 버튼(웨이포인트 2개 이상 *그리고*
부착된 RX가 있어야 활성화)은 액터의 비행 경로를 궤적 엔진으로 보냅니다:
**비행 경로의 각 스텝에서 TX→RX 솔브를 한 번씩, 스텝별 레이와 함께** 실행합니다.
경로를 실제로 나는 것은 부착된 RX이며, 액터 위의 장착 오프셋(시나리오가 RX를
두는 곳과 같은 점)을 그대로 유지하고, 한 바퀴에 액터 자신의 시간(웨이포인트당
dt, 또는 길이 / 속력)이 걸립니다. 부착된 RX가 없으면 툴팁이 먼저 RX를 부착하라고
알려 주고(*Attached devices → Move onto actor*), 웨이포인트가 모두 한 점에 겹치면
버튼이 비활성화됩니다(*This flight path has no length.*). 결과는 다른 실행처럼
**UE trajectory** 카드(Advanced)에 나타나고, Motion 카드의 트랜스포트는 두 수준 모두에서
재생합니다. 배너는 이 재생을 **Trajectory playback** 이라고
부릅니다.

---

## 5. 누가 디바이스를 움직이나 — 뷰포트 배너

뷰포트 왼쪽 위의 얇은 배너는 지금 디바이스 위치를 정하는 것이 무엇이고 어디서
조작하는지를 항상 알려 줍니다:

| 배너 | 표시되는 때 | 조작하는 곳 |
|---|---|---|
| `Scene`(흐리게, 버튼 없음) | 모든 디바이스가 저장된 위치에 있을 때 | — |
| `Route preview · rx_001 · t = 3.2 / 10.0 s` | 경로 미리보기 중 | *(Inspector › Route)* |
| `RX route playback · rx_001 · step 3 / 8` | Scene routes의 UE 궤적 실행을 재생할 때 | *(Results › UE trajectory)* |
| `Straight-line run · rx_001 · step 3 / 8` | 직선 start → end 실행을 재생할 때 | *(Results › UE trajectory)* |
| `Trajectory playback · rx_005 · step 3 / 8` | 그 밖의 저장된 실행(액터의 ⚡ 비행, 이전 결과)을 재생할 때 | *(Results › UE trajectory)* |
| `Scenario · frame 5 / 20 · t = 2.11 s` | 시나리오를 재생할 때 | *(Results › Scenario playback)* |
| `GT vs DT playback · rx_001 · frame 5 / 40` | 측정 재생 중 | *(Results › GT vs DT playback)* |

Basic에서는 궤적과 시나리오 행이 *(Results › Motion)* 으로 표시됩니다. Basic은 UE
trajectory 카드와 Scenario playback 카드를 Motion 카드의 advanced 줄 뒤에 숨기기
때문입니다.

`Scene` 을 뺀 모든 배너에는 **Back to scene** 버튼이 있습니다. 재생이나
미리보기를 멈추고 모든 디바이스를 저장된 위치로 되돌립니다. 카운터 뒤에 붙는
말은 추가 정보입니다: `· stale`(결과를 계산한 뒤 씬이 바뀜), `· per-receiver
scrub`, `· rx_009 is no longer in the scene`, 그리고 경로가 있는 수신기의 직선
실행이면 `· rx_001 (not its saved route)`. 점을 찍는 동안에는 선택 배너가 그
자리를 대신합니다(따라 하기 2단계 참고).

뷰어는 다음 규칙을 따릅니다:

- **디바이스 하나에 마커 하나.** 모든 보기에서 움직이는 것은 디바이스 자신의
  마커입니다. 경로 미리보기, UE 궤적 실행, 시나리오, GT vs DT 재생에서 경로가 있는
  수신기 자신이 움직이며, 옆에 "움직이는 UE" 구가 따로 생기지 않습니다. 씬에 더는
  없는 수신기의 샘플만 `rx_009 (not in scene)` 이라고 적힌 회색 마커로 따로
  그려집니다.
- **움직이는 디바이스는 선택할 수 있지만 기즈모가 없습니다.** 선택하면 배너에 그
  이유를 알려 주는 둘째 줄이 붙습니다. 예: *rx_001 moves with the RX route
  playback. Back to scene to move or delete it here.* 시나리오에서는 모든 디바이스가
  프레임 위치에 놓이므로, 움직이지 않는 디바이스는 *The Scenario is showing frame
  poses. Back to scene to move or delete tx_001.* 이라고 표시됩니다.
- **뷰포트의 Delete는 그런 디바이스를 지우지 않고** 알림으로 알려 줍니다
  (*rx_001 is moving with the RX route playback. Back to scene to delete it here,
  or delete it in the scene tree.*). 씬 트리의 × 로는 그대로 지울 수 있습니다.
- **움직이는 디바이스의 위치나 경로를 고치면** 편집이 저장된 뒤 씬으로 돌아오고
  *Saved rx_001. Back to the scene: the Scenario was moving rx_001.* 알림이
  뜹니다. 다른 편집(전력, 안테나)은 보기를 그대로 둡니다.
- **궤적을 실행하면 재생이 활성화(engage)됩니다.** 새로 **Simulate trajectory**
  를 누르면(액터의 ⚡ 버튼도 동일) **UE trajectory** 오버레이 토글(Advanced 카드가 아니라
  **Show:** 줄의 토글, 두 수준 모두)이 켜지고, 그 스텝의 레이가 수신기에 그려집니다. 슬라이더를 스크럽하거나 ▶ 를 누르면 수신기가
  움직이며 프레임별 레이가 다시 그려집니다.
- **`Simulate paths` 를 누르면 재생이 완전히 해제(disengage)됩니다.** 뷰어가 새
  정적 경로 결과로 전환되면서 **UE trajectory** 토글이 꺼지고, 재생이 멈추고,
  프레임(과 UE별 스크럽)이 0으로 리셋되어, 모든 수신기가 새 레이 옆 저장된 위치로
  돌아옵니다. 이후에도 두 오버레이는 각각 독립적으로 다시 켤 수 있습니다.
- **프로젝트를 다시 열면 해제된 상태로 도착합니다.** 저장된 궤적 결과가 자동
  로드되어 트랜스포트와 차트는 준비되지만, **UE trajectory** 토글은 꺼진 채
  시작하고, ▶ 를 누르거나 스크럽하거나 토글을 다시 켜기 전까지 배너는 `Scene`
  입니다.
- **Visual 모드.** Visual에서는 Paths가 보이고 **Auto update** 가 켜져 있을 때만
  재생을 그립니다. 이때 배너 툴팁이 *Moving or editing a device ends this view
  (Auto update).* 라고 경고합니다. 그렇지 않으면 Visual은 씬을 보여 주고, 배너의
  칩이 *Scenario is shown in Results*(또는 실행 이름)와 함께 **Open Results** 와
  **Back to scene** 을 보여 줍니다.

궤적 결과가 생기면 **UE trajectory** 카드(Advanced. Motion 카드에는 더 간단한 것이 있음)
아래에 재생 트랜스포트가 붙습니다:
**▶ / ⏸**, `현재/전체` 카운터가 달린 프레임 슬라이더, **⟳** 반복, 속도
셀렉트(0.5×–4×). 다중 UE 실행에서는 UE별 스크럽 바와 **KPI UE** 셀렉터가
추가됩니다.

![재생이 활성화된 비행 중간 장면: 마젠타 프레임별 레이가 움직이는 rx_001 마커로 수렴하고, 정적 TX와 씬은 그대로 유지](../images/13_trajectory_playback.png)
*비행 중간에 재생이 활성화된 모습 — 프레임별 레이가 움직이는 `rx_001` 로 수렴하고, TX와 씬은 그대로 있습니다. 왼쪽 위 배너에는 `Trajectory playback · rx_001 · step 4 / 8` (Results › UE trajectory) 가 보입니다. 저장된 경로를 돈 실행이 아니라 이 프로젝트에 저장돼 있던 이전 실행이기 때문입니다.*

---

## 6. 엔티티 POV 인셋

**TX**, **RX**, 액터 중 아무거나 클릭하면 뷰포트 우상단에 라이브 인셋이
열립니다: **그 엔티티가 링크 상대를 바라보는 시점**을 렌더링합니다. 헤더는
예를 들어 **`TX tx_001 →`** 뒤에 상대 셀렉터가 붙는 형태입니다(TX는 기본으로
첫 RX를, 나머지는 첫 TX를 바라봅니다). 궤적·시나리오 재생 중에는 인셋이
실시간 렌더 포즈를 따라갑니다. POV 패스에서는 소스 자신의 기체가 숨겨지므로
UAV 카메라가 자기 로터에 가리지 않습니다. 카메라 버튼은 POV 뷰를 전체 해상도
PNG로 저장하고, **×** 는 인셋을 닫습니다(다음 선택 때 다시 열립니다).

![TX 선택 화면: RX를 향한 초록 레이가 보이는 TX tx_001 → RX rx_001 POV 인셋, 그리고 ANTENNA ORIENTATION의 Yaw/Pitch/Roll, Look at…, Aim이 있는 디바이스 인스펙터](../images/14_pov_inset.png)
*`tx_001` 을 선택하면 인셋이 초록 LOS 레이를 따라 TX tx_001 → RX rx_001 시점을 보여줍니다. 인스펙터의 ANTENNA ORIENTATION 섹션(Yaw / Pitch / Roll, `Look at…`, `Aim`)으로 보어사이트를 다른 디바이스로 향하게 할 수 있습니다.*

관련: 디바이스 인스펙터의 **ANTENNA ORIENTATION** 섹션에서 **Yaw (°) /
Pitch (°) / Roll (°)** 을 직접 입력하거나, **Look at…** 에서 대상을 고르고
**Aim** 을 누르면 보어사이트가 그 대상을 향합니다 — 방금 날린 UAV를 향해
지향성 TX를 조준할 때 편리합니다.

---

## 7. 숫자는 어디로 가나

재생 줄에는 프레임별 KPI(t, 위치, **RSS**, **Path gain**, **SINR**/**SNR**,
**RMS delay**, **Paths**)가 표시됩니다. 전체 시계열은 **Metrics dashboard**
패널에서 봅니다: 궤적 결과가 생기면 논문 스타일 차트 — *Trajectory: power vs
time*(RSS/SINR, 파생 RSRP), *RMS delay spread vs time*, *path count vs
time*, 그리고 가능한 경우 도플러·서빙 셀/핸드오버 뷰 — 가 추가되며, 각각
PNG/SVG/CSV 내보내기를 지원합니다. 궤적 샘플은 ML 데이터셋(`trajectory`
샘플링 모드, [../ml_datasets.ko.md](../ml_datasets.ko.md) 참고)과 RFData
내보내기(`trajectory.csv`)에도 들어갑니다.

---

## 관련 문서

- [simulation.ko.md](simulation.ko.md) — 이 가이드의 바탕이 되는 정적 솔브(경로, 라디오맵, 채널 분석)
- [../point_import.ko.md](../point_import.ko.md) — JSON 웨이포인트/디바이스 임포트 포맷(직교·지리 좌표)
- [../scene_format.ko.md](../scene_format.ko.md) — 씬 파일에서 수신기의 `route` 필드
- [../../TUTORIAL.ko.md](../../TUTORIAL.ko.md) — 15분 첫 세션(간단한 궤적 실행 포함)
- [datasets_export.ko.md](datasets_export.ko.md) — ML 데이터셋(trajectory 샘플링 모드)과 RFData 내보내기
- [../dynamic_scattering.ko.md](../dynamic_scattering.ko.md) — 움직이는 액터가 RF 지오메트리로 컴파일되는 방식
- [materials_and_ai.ko.md](materials_and_ai.ko.md) — RF 재질 지정(액터에도 RF 재질이 있습니다)
- [playback_dashboard.ko.md](playback_dashboard.ko.md) — 기록한 주행·비행(카메라, LiDAR, 빔 파워)을 트윈과 맞대어 재생
- [sensing.ko.md](sensing.ko.md) — 액터를 레이더 타깃으로, 시나리오 프레임에 걸친 센싱, EKF 추적
