# 10분 sensing

> [English](sensing_quickstart.md) · **한국어**

**수준: Advanced.** Sample Demo에서 monostatic sensing을 한 번 실행하고, 이어서 드론을
탐지하고 추적하는 시나리오를 돌립니다. sensing에는 **Advanced** 수준이 필요합니다.
Basic은 sensing 동작과 **Sensing** 탭을 숨깁니다. 단계마다 더 깊이 다루는
[sensing 레퍼런스](sensing.ko.md)의 절을 링크했습니다. mock 백엔드로 모든 단계가
돌아가므로 GPU가 필요 없습니다.

---

## 1. Sample Demo 열기

1. 툴바에서 **Advanced** 를 누릅니다.
2. 프로젝트 셀렉트에서 **Sample Demo** 를 고릅니다.

Sample Demo는 바로 sensing을 해 볼 수 있습니다. 40 m 높이에서 L자로 나는 드론
`uav_001`, 옥상 송신기 `tx_001` 위치의 sensing 수신기 `tx_001_rx`, 가로등 마스트 위의
sensing 사이트 두 개(`tx_002` 와 `tx_002_rx`, `tx_003` 와 `tx_003_rx`), 그리고 sensing용
저장 구성 **Sensing demo (3.5 GHz)** 가 들어 있습니다.

v0.1.15 이전에 만든 Sample Demo에는 사이트가 하나뿐이고 sensing 구성이 없습니다.
새로 만드는 방법은 [레퍼런스 도입부](sensing.ko.md)에 있습니다.

## 2. 타깃 살펴보기

1. **Visual** 을 누릅니다. 씬 트리에서 드론 `uav_001` 을 클릭합니다.
2. 인스펙터를 **Sensing target** 까지 아래로 스크롤합니다.

드론은 이미 레이더 타깃으로 바인딩되어 있습니다. 레이더 단면적(RCS)은 타깃이 전력을
얼마나 되돌려 보내는지를 나타냅니다. 레퍼런스에서 [RCS란](sensing.ko.md#1-rcs란)과
[바인딩 필드 전부](sensing.ko.md#2-액터-바인딩)를 설명합니다.

## 3. sensing 솔브 한 번

1. **Results** 를 누릅니다.
2. **Actions ▾ → Sensing solve** 를 고릅니다.
3. 결과는 **Sensing** 탭에 나옵니다. **All** 에 있다면(Advanced는 All에서 시작합니다)
   거기에 나옵니다.
4. **Results** 카드의 **Show:** 줄에서 **Sensing** 을 체크합니다.

이제 송신기마다 드론을 거쳐 수신기로 돌아오는 에코 경로가 그려집니다. 색은 도플러
편이입니다: 빨강은 다가옴, 회색은 정지, 파랑은 멀어짐. sensing 카드에 타깃과 가장 센
에코가 나옵니다. `tx_001` 과 `tx_001_rx` 는 monostatic 쌍(수신기가 송신기 위치에
있음)이고, 나머지 쌍은 모두 bistatic입니다. 자세한 내용은
[센싱 솔브 실행](sensing.ko.md#3-센싱-솔브-실행)과
[도플러 읽기](sensing.ko.md#4-도플러-읽기)에 있습니다.

## 4. 시간에 따라 드론을 탐지하고 추적하기

1. **Simulation** 카드에서 **Preset** 을 열고 저장 구성 **Sensing demo (3.5 GHz)** 를
   고릅니다. 기본 28 GHz에서는 드론 에코가 탐지 임계값에 못 미칩니다.
2. **Motion** 탭을 누릅니다. **Scenario playback** 카드 헤더의 **▸** 를 눌러 엽니다.
3. **Num frames** 를 `19`, **dt** 를 `0.5` 로 둡니다. 드론의 9초 비행을 덮습니다.
4. **dt** 아래의 **Sensing (ISAC)** 를 체크합니다.
5. **Integrated pulses** 는 `4096` 그대로 둡니다. **Measurement noise** 와
   **Tracking (EKF)** 를 체크합니다.
6. **Simulate scenario** 를 누릅니다.

이제 프레임마다 9개 TX × sensing RX 링크에서 드론의 에코를 풀고, 탐지된 링크를 융합해
위치를 구하고, EKF 트랙을 이어 갑니다. Sample Demo에서는 19프레임 중 18프레임에서
드론을 탐지하고 19프레임 모두 추적하며, 트랙 오차 중앙값은 약 0.4 m입니다. 각 필드는
레퍼런스의 [시간에 따른 센싱](sensing.ko.md#6-시간에-따른-센싱-탐지와-다중-스태틱-융합)에
설명되어 있습니다.

## 5. 다음으로

**Sensing** 탭에는 섹션이 세 개 더 있습니다. 각각 레퍼런스에 장이 있습니다:

- **ISAC trade-off**: 통신과 sensing 사이의 빔과 슬롯 공유
  ([7절](sensing.ko.md#7-isac-트레이드오프-빔과-슬롯-공유)).
- **Sensing coverage**: 타깃이 어디서 탐지되는지
  ([8절](sensing.ko.md#8-센싱-커버리지-맵)).
- **Detector (Pd curve)**: 오경보 대비 탐지 확률
  ([9절](sensing.ko.md#9-탐지기-모델과-pdpfa-몬테카를로)).

**Actions ▾ → Sensing dataset (.npz)** 는 머신러닝용 라벨 sensing 데이터를 내보냅니다
([10절](sensing.ko.md#10-센싱-데이터셋-내보내기)).

---

## 관련 문서

- [sensing.md](sensing.ko.md): sensing 레퍼런스 전체
- [trajectory_uav.md](trajectory_uav.ko.md): UAV 액터, 궤적, 시나리오 시계
- [getting_started.md](getting_started.ko.md): Basic에서 처음 10분
