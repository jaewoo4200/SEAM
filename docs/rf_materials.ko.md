# RF 재질

> [English](rf_materials.md) · **한국어**

RF 재질은 RF 투영(projection)과 레이 트레이싱 백엔드가 사용하는 전자기적
표면 정의입니다. 시각/PBR 재질과는 의도적으로 분리돼 있으며, RF 재질이 갖는
유일한 외형(cosmetic) 필드는 `preview_color` 하나뿐입니다. 이 값은
프런트엔드의 RF 오버레이 모드를 구동할 뿐 전자기적 의미는 없습니다.

## 라이브러리 파일

앱은 내장 라이브러리 `backend/seam_studio/data/default_rf_materials.yaml`를 함께
배포합니다. 프로젝트를 생성하면 이 파일이 `<project>/rf/materials.yaml`로
복사되며, 프로젝트에서 이를 편집·확장할 수 있습니다. 이후로는 해당
프로젝트에서 이 프로젝트 파일이 기준이 됩니다(파일이 없으면 내장 기본값을
사용합니다).

형식(`backend/seam_studio/schemas/materials.py`의 `RFMaterialLibrary` /
`RFMaterial`):

```yaml
materials:
  - id: itu_concrete                  # ^[a-z0-9_]+$
    display_name: ITU Concrete
    category: concrete
    model: itu_frequency_dependent    # or: constant
    itu_name: itu_concrete            # Sionna RT built-in name; null for custom
    relative_permittivity: null       # used only by model: constant
    conductivity_s_per_m: null        # used only by model: constant
    thickness_m: 0.30                 # default slab thickness; null allowed
    scattering_coefficient: 0.20      # 0..1
    xpd_coefficient: 0.10             # 0..1
    transmissive: true                # can radio waves pass through?
    preview_color: "#9e9e9e"          # frontend overlay only
    notes: Default structural concrete (ITU-R P.2040).
    builtin: true                     # false for user-defined/edited materials
```

## ITU 모델 vs constant 모델

- `model: itu_frequency_dependent` — 유전율(permittivity)과 전도율
  (conductivity)은 *시뮬레이션 주파수에서* ITU-R P.2040 파라미터화로
  유도됩니다. `itu_name`을 통해 Sionna RT의 내장 재질(예: `itu_concrete`,
  `itu_medium_dry_ground`)에 매핑되므로, YAML의 `relative_permittivity` /
  `conductivity_s_per_m`는 `null`로 둡니다.
- `model: constant` — `relative_permittivity`와 `conductivity_s_per_m`을
  모든 주파수에서 주어진 값 그대로 사용합니다. 측정값이나 문헌값
  (아스팔트, 식생, 보정된 커스텀)에는 이 모델을 쓰십시오. constant 재질은
  그 값을 얻은 주파수 범위에서만 유효합니다 — `notes`에 명시하십시오.

## 기본 라이브러리

| id | display name | category | model | itu_name | thickness_m | scat. | xpd | transmissive | preview |
|---|---|---|---|---|---|---|---|---|---|
| `itu_concrete` | ITU Concrete | concrete | itu | `itu_concrete` | 0.30 | 0.20 | 0.10 | yes | `#9e9e9e` |
| `itu_brick` | ITU Brick | brick | itu | `itu_brick` | 0.24 | 0.20 | 0.10 | yes | `#b5551d` |
| `itu_glass` | ITU Glass | glass | itu | `itu_glass` | 0.012 | 0.02 | 0.05 | yes | `#4fc3f7` |
| `itu_wood` | ITU Wood | wood | itu | `itu_wood` | 0.03 | 0.20 | 0.10 | yes | `#8d6e63` |
| `metal` | Metal | metal | itu | `itu_metal` | — | 0.05 | 0.05 | no | `#b0bec5` |
| `ground` | Ground (medium dry) | ground | itu | `itu_medium_dry_ground` | — | 0.30 | 0.15 | no | `#795548` |
| `asphalt_custom` | Asphalt (custom) | asphalt | constant (εr 5.72, σ 0.005 S/m) | — | — | 0.25 | 0.10 | no | `#37474f` |
| `vegetation_custom` | Vegetation (custom) | vegetation | constant (εr 5.0, σ 0.10 S/m) | — | 1.0 | 0.60 | 0.30 | yes | `#43a047` |
| `unknown_rf` | Unknown RF material | unknown | constant (εr 3.0, σ 0.01 S/m) | — | — | 0.20 | 0.10 | yes | `#e91e63` |

`unknown_rf`는 의도적으로 둔 자리표시자(placeholder)입니다. 표면을 아직
분류할 수 없을 때 이 재질을 할당하면, 조용히 기본값으로 처리되지 않고 눈에
띄게 추적됩니다.

## ITU 재질의 유효 주파수 대역

ITU-R P.2040은 ITU 재질마다 정해진 대역에서만 값을 정의하고, Sionna RT는
그 밖에서 재질을 평가하지 않습니다("Properties of ITU material '…' are not
defined for this frequency"). SEAM은 모든 ITU 재질을 표 하나,
`backend/seam_studio/services/itu_bands.py`로 검사합니다. 이 표는 Sionna RT
2.2의 표를 그대로 옮긴 것이고, sionna-rt가 설치돼 있으면 테스트가 둘을
비교합니다:

| ITU 재질 | 정의된 대역 |
|---|---|
| `itu_concrete` | 1-100 GHz, 110-330 GHz |
| `itu_brick` | 1-40 GHz, 110-330 GHz |
| `itu_plasterboard` | 1-400 GHz |
| `itu_plywood` | 1-40 GHz, 100-400 GHz |
| `itu_marble` | 1-60 GHz, 100-400 GHz |
| `itu_wood` | 0.001-400 GHz |
| `itu_glass` | 0.1-450 GHz |
| `itu_ceiling_board` | 1-450 GHz |
| `itu_chipboard` | 1-200 GHz |
| `itu_floorboard` | 50-450 GHz, **Sionna 백엔드에서는 사용 불가** (아래 참고) |
| `itu_metal` (`metal`) | 1-100 GHz |
| ground 계열 (`ground`, `itu_very_dry_ground`, `itu_wet_ground`) | 1-10 GHz |

대역의 양 끝은 대역 안으로 칩니다. 검사는 Sionna처럼 반송파를 float32로
반올림하므로, 정확히 40 GHz(또는 40.000001 GHz)의 brick은 풀립니다.

재질이 Sionna 솔브를 깨는 경우는 두 가지입니다:

- **반송파가 대역 밖**인 경우(28 GHz의 ITU ground, 60 GHz의 brick). 다른
  재질(ground라면 constant 재질 `ground_28ghz`)을 고르거나, 솔브 설정의
  주파수를 대역 안으로 옮기세요.
- **재질이 3.5 GHz에서 정의되지 않은** 경우. Sionna RT는 씬을 불러올 때,
  SEAM이 솔브 반송파를 설정하기 전에, 모든 ITU 재질을 기본값 3.5 GHz에서
  평가합니다. 그래서 이런 씬은 반송파와 무관하게 불러와지지 않습니다. 기본
  라이브러리에서는 `itu_floorboard`(50 GHz부터)가 여기에 해당하니 constant
  모델 재질을 대신 지정하세요. 기본 라이브러리에는 28 GHz에서 concrete와
  wood 사이에 쓸 수 있는 바닥 재질이 없습니다.

constant 모델 재질은 값 자체가 맞는 한 모든 주파수에서 유효합니다. SEAM이
알려 주는 곳:

- **임포트**(Mitsuba XML): 10 GHz 위의 ITU ground는 경고와 함께
  `ground_28ghz`로 재매핑됩니다. 그 밖의 대역 밖 ITU 재질은 바인딩을 유지하고,
  임포트 경고가 재질, 대역, 프로젝트 반송파(기본 28 GHz), 해결책을
  알려 줍니다. 경고는 재질마다 하나이고, 그 재질을 쓰는 셰이프를 나열합니다.
- **RF 지정**(`POST /rf/assign`, `/rf/batch-assign`): 솔브 설정이 쓸 수
  없는 재질을 지정하면 응답의 `warnings`가 그 재질을 알려 줍니다.
- **검증**: 재질과 반송파마다 `MATERIAL_OUT_OF_BAND` 경고 하나. 첫 설정뿐
  아니라 모든 솔브 설정을, 프림뿐 아니라 액터도 검사합니다. Sionna가 불러올
  수 없는 재질은 설정 수와 상관없이 한 번만 알립니다. 제안 조치는 이유를
  따릅니다. Sionna가 불러올 수 없는 재질에는 "constant 모델 재질 지정"만,
  ground 재질에는 `ground_28ghz`로 바꾸기를, 그 밖의 재질에는 재질 바꾸기나
  반송파 옮기기를 제안합니다.
- 솔브 설정이 하나도 없는 씬(`POST /projects`로 만든 빈 프로젝트)은 모든
  솔브 라우트가 기본으로 쓰는 28 GHz에서 검사하고, 메시지에 기본값이라고
  적습니다.
- **단일 솔브**(paths, radio map, sensing, ISAC, beamforming)는 지금처럼
  200, 경로 0개, 그리고 재질·대역·해결책을 담은 경고로 답합니다.
- **다중 프레임 / 다중 실행 Sionna 라우트**(scenario, trajectory, playback
  빌드, radio-map sweep, dataset 생성)는 모든 프레임을 풀고 전부 실패한 채
  200으로 답하는 대신, 첫 솔브 전에 **422**로 답합니다. background
  ensemble은 이미 realization 0에서 **400**("background solve failed")으로
  멈췄고, 이제는 솔브 전에 대역 메시지와 함께 **422**로 답합니다. sensing coverage는 씬을 불러오기만 하고 반송파는 설정하지 않으므로,
  Sionna가 불러올 수 없는 재질일 때만 멈춥니다. mock 백엔드는 ITU 모델을
  평가하지 않으므로 이런 씬도 예전처럼 풉니다. 별도 엔진 venv
  (`config.engine`)는 검사하지 않습니다.

## prim별 오버라이드

prim의 `rf` 바인딩에서는 재질을 포크(fork)하지 않고도 재질 기본값을
오버라이드할 수 있습니다:

```json
"rf": {
  "material_id": "itu_glass",
  "thickness_m": 0.008,
  "scattering_coefficient": null,
  "xpd_coefficient": null,
  "assignment_status": "user_confirmed",
  "assignment_sources": ["user"],
  "confidence": 1.0
}
```

오버라이드는 할당 API(`AssignRequest.overrides`, 필드 `thickness_m`,
`scattering_coefficient`, `xpd_coefficient`)를 통해 설정합니다. `null`
오버라이드는 "0"이 아니라 "상속"을 뜻합니다. 오버라이드는 prim에 저장되고
인스펙터에 표시되지만, **MVP의 Mode 2 그룹 컴파일은 이를 표현하지
못합니다**. 내보낸 RF 투영은 라이브러리 재질의 파라미터를 사용하고,
컴파일러는 오버라이드된 prim마다 경고를 냅니다. 컴파일 시점 오버라이드
(설정돼 있으면 prim 오버라이드, 없으면 재질 기본값)는 그룹을 파라미터
집합별로 분할할 수 있게 되면 적용될, 본래 의도된 동작입니다.

## 두께(thickness) 의미

`thickness_m`은 Sionna 단일 층 슬래브(slab) 모델(ITU-R P.2040-4 식 43–44)의
슬래브 두께 `d`입니다. 표면을 **투과**할 때의 손실뿐 아니라 **반사 계수**도
정합니다. 슬래브 내부 다중 반사가 앞면 Fresnel 항에 더해지므로, 0.30 m와
0.10 m 콘크리트 슬래브는 반사도 다릅니다(3.5 GHz 수직 입사에서 |R|²
−8.09 dB 대 −7.49 dB).

- **컴파일된 모든 재질은 두께를 지닌 채 솔버에 들어갑니다**(v0.1.17, #33).
  상수 재질은 `radio-material` bsdf에, 액터와 prim별 ITU 변형은
  `itu-radio-material` bsdf에 두께를 싣습니다. 라이브러리 두께가 있는 정적 ITU
  그룹도 `itu-radio-material` bsdf로 씁니다(id `mat-itu_<type>`, `type` 문자열,
  `thickness` float, `color`). 두께가 `null`인 그룹은 v0.1.16의 일반 `diffuse`
  bsdf 그대로입니다. Sionna는 두 형식을 똑같이 로드하고, 정지 렌더
  (`POST /api/projects/{id}/render`)도 둘 다 로드합니다. 정지 렌더는 이런 정적
  `mat-itu_<type>` bsdf를 v0.1.16이 `diffuse` 형식을 그리던 것처럼 미리보기
  `color`로 그리고, 액터(`mat-actor-*`)와 prim별 오버라이드 변형 bsdf는 v0.1.16처럼
  중립 회색으로 둡니다. 컴파일 매니페스트에도
  같은 값이 들어가고(`itu_solver_params.thickness_m`, 액터는
  `actors[].thickness_m`), 백엔드는 솔브 때 로드된 재질에 이를 다시 설정합니다.
  v0.1.17 이전에는 라이브러리 값과 상관없이 모든 정적 ITU 표면이 Sionna 기본
  0.1 m 슬래브로 풀렸습니다. 컴파일러 스탬프(`rf/compile_manifest.json`의
  `compiler_version` 2) 덕분에 그런 투영은 한 번 재컴파일되고, 그때 경고
  `rf projection was written by an older SEAM compiler (v0.1.17 adds the ITU
  slab thickness); recompiled once, scene unchanged`가 나옵니다. 이 경고는 재질
  바인딩과 시각 파일이 둘 다 투영과 그대로 맞을 때만 나옵니다. 어느 한쪽도
  바뀌었으면 재컴파일은 그 원인에 대한 v0.1.16 메시지를 냅니다.
- **두께가 `null`인 재질**(기본 라이브러리의 금속, 지면, 아스팔트와 다른
  지면 계열)은 Sionna 기본 슬래브 `DEFAULT_THICKNESS` = 0.1 m를 씁니다.
  반공간(half-space)이 아닙니다. Sionna 실행(paths, 센싱, ISAC, comm 경로 유무와
  상관없이 시나리오, 플레이백, 대체 엔진 모두)은 경고
  `rf: material <ids> has no thickness; solver default 0.1 m used`를 하나만 내고,
  여기에 그 실행의 어느 솔브에서든 해당된 정적 그룹과 액터 재질(예: 기본 car나
  UAV의 `metal`)을 모두, 곧 솔브들의 합집합을 적습니다. 센싱 타깃의 메시를 숨기는
  솔브(RCS 모델이 메시를 대신하는 에코, 배경, comm-with-targets 솔브)는 그 타깃만
  쓰는 재질을 빼므로, 같은 장면에서 센싱 실행이 paths 실행보다 적은 재질을 적을 수
  있습니다. 보이는 액터나 정적 그룹이 아직 쓰는 재질은 적힙니다. 슬래브를
  정하려면 재질(또는 prim별 오버라이드)에 두께를 넣으세요.
- **ITU 내장 재질 하나를 공유하는 재질**(`itu_name`이 같은 라이브러리 재질
  둘): XML과 솔버 모두 컴파일된 그룹 순서(그룹 id 순)에서 (prim별 두께
  오버라이드가 없는) 첫 정적 그룹의 두께를 쓰고, 정적 그룹들의 두께가 다르면
  실행 경고가 두 값을 밝힙니다. 액터 재질은 내장 재질을 공유하는 재질 목록에는
  나오지만 두께를 정하지도, 두께 비교에 들어가지도 않습니다. 산란과 XPD는
  v0.1.16의 규칙과 경고 그대로입니다.
- **투과성(transmissive) 재질**(유리, 벽돌, 콘크리트, 목재, 식생)은 재질
  기본값이든 prim별 오버라이드든 *어딘가에는* 두께가 있어야 합니다. 투과성
  재질에 끝내 두께가 어디에도 없으면 검증이 `MISSING_THICKNESS` 경고를
  냅니다(오류가 아니라 경고입니다: 컴파일은 그대로 진행되고 솔브는 위의
  0.1 m 기본값을 씁니다).
- 식생은 거친 유효 매질(effective-medium)입니다. 1.0 m 기본 두께는 단단한
  벽이 아니라 잎이 우거진 부피를 통과하는 전파를 대신 나타낸 값입니다.
- paths, 센싱, 시나리오, ISAC, 센싱 커버리지, H0 앙상블 실행이 실제로 쓴 값은
  결과에 남습니다. `metadata.solver_inputs.radio_materials`에 로드된 모든 재질의
  εr, σ, 산란·XPD 계수, 두께가 솔브 주파수에서 적용된 그대로 들어갑니다
  ([센싱 가이드](guides/sensing.ko.md#솔버-결정론-rcs-seed-solver-inputs-v0117) 참고).
  무선 맵(커버리지), 메시 무선 맵, 궤적, 채널, 플레이백, 재추적 결과에는 이
  블록이 없고, 대체 엔진의 paths 실행은 `radio_materials: null`을 기록합니다
  (워커가 자기 환경에서 재질을 적용하고 되돌려 보고하지 않습니다).

## 재질 편집

`PUT /api/projects/{id}/rf/materials/{material_id}`는 프로젝트 라이브러리에
재질을 업서트(upsert)합니다(변경은 `rf/materials.yaml`에 저장됩니다).
편집했거나 새로 만든 재질은 `builtin: false`가 됩니다. prim이 아직 참조
중인 재질을 삭제해도 쓰기 시점에는 막지 않으며, 이렇게 끊어진(dangling)
참조는 `UNKNOWN_RF_MATERIAL` 검증 이슈로 드러납니다.
