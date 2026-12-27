/** Everything the user can plan. Units are clinical: mm, cc, degrees, units (U), sessions, shots. */
export interface Param {
  id: string; label: string; unit: 'mm' | 'cc' | '°' | 'U' | '회' | '샷';
  min: number; max: number; step: number;
  usual: [number, number]; // range commonly planned; drawn on the slider
  note?: string;
  ends?: [string, string]; // what the left and right end of the slider do, where the label alone does not say it
  needs?: string; // has no effect on its own: moving it also sets this one to the low end of its usual range
  focus?: Focus; // where to look when it differs from the procedure's own focus
}
export type Focus = 'face' | 'eyes' | 'nose' | 'jaw' | 'cheek' | 'forehead';
export interface Procedure {
  id: string; group: 'surgery' | 'skin'; name: string; short: string; desc: string; focus: Focus; angle?: 'front' | 'oblique' | 'side';
  params: Param[];
}
const p = (id: string, label: string, unit: Param['unit'], min: number, max: number, step: number, usual: [number, number], more: Pick<Param, 'note' | 'ends' | 'focus' | 'needs'> = {}): Param => ({ id, label, unit, min, max, step, usual, ...more });

export const PROCEDURES: Procedure[] = [
  {
    id: 'eye', group: 'surgery', name: '눈 성형', short: '눈', desc: '쌍꺼풀 · 눈매교정 · 트임', focus: 'eyes',
    params: [
      p('lidCrease', '쌍꺼풀 라인 폭', 'mm', 0, 6, 0.1, [1.5, 3.5], { note: '눈을 떴을 때 보이는 폭' }),
      p('lidShape', '라인 시작 위치', 'mm', 0, 3, 0.1, [0, 1.5], { ends: ['인라인', '아웃라인'], needs: 'lidCrease' }),
      p('ptosis', '눈매교정', 'mm', 0, 3, 0.1, [0.5, 2], { note: '검은자가 더 보이게 올림' }),
      p('epicanthus', '앞트임', 'mm', 0, 4, 0.1, [1, 2.5], { note: '한쪽 기준' }),
      p('lateral', '뒤트임', 'mm', 0, 4, 0.1, [1, 3], { note: '한쪽 기준' }),
      p('lowerLateral', '밑트임', 'mm', 0, 3, 0.1, [0.5, 1.5], { note: '아래 눈꺼풀 바깥쪽을 내림' }),
    ],
  },
  {
    id: 'nose', group: 'surgery', name: '코 성형', short: '코', desc: '콧대 · 코끝 · 매부리 · 콧볼', focus: 'nose', angle: 'side',
    params: [
      p('dorsum', '콧대 높이', 'mm', 0, 7, 0.1, [2, 5], { note: '보형물·자가조직 두께' }),
      p('radix', '콧대 시작점', 'mm', -3, 5, 0.1, [0, 3], { note: '미간과 코가 만나는 지점', ends: ['낮게', '높게'] }),
      p('hump', '매부리 제거', 'mm', 0, 5, 0.1, [1, 3]),
      p('tipProjection', '코끝 높이', 'mm', -3, 6, 0.1, [1, 4], { ends: ['낮게', '높게'] }),
      p('tipRotation', '코끝 각도', '°', -10, 18, 0.5, [0, 10], { ends: ['내림', '들림'] }),
      p('tipWidth', '코끝 폭 축소', 'mm', 0, 6, 0.1, [1, 4], { note: '복코 교정, 양쪽 합' }),
      p('boneWidth', '콧대 폭 축소', 'mm', 0, 6, 0.1, [1, 4], { note: '절골, 양쪽 합' }),
      p('alar', '콧볼 축소', 'mm', 0, 8, 0.1, [2, 5], { note: '양쪽 합' }),
    ],
  },
  {
    id: 'contour', group: 'surgery', name: '안면윤곽', short: '윤곽', desc: '광대 · 사각턱 · 턱끝', focus: 'face',
    params: [
      p('zygoma', '앞광대 축소', 'mm', 0, 7, 0.1, [2, 5], { note: '한쪽 기준' }),
      p('arch', '옆광대 축소', 'mm', 0, 7, 0.1, [2, 5], { note: '한쪽 기준' }),
      p('angle', '사각턱 축소', 'mm', 0, 12, 0.1, [3, 8], { note: '한쪽 기준' }),
      p('chinAdvance', '턱끝 앞뒤 위치', 'mm', -6, 8, 0.1, [-2, 5], { ends: ['뒤로', '앞으로'] }),
      p('chinLength', '턱끝 길이', 'mm', -7, 6, 0.1, [-4, 3], { ends: ['짧게', '길게'] }),
      p('chinWidth', '턱끝 폭 축소', 'mm', 0, 10, 0.1, [2, 6], { note: 'T절골, 양쪽 합' }),
    ],
  },
  {
    id: 'graft', group: 'surgery', name: '지방이식', short: '지방', desc: '이마 · 관자 · 앞볼 · 팔자 · 눈밑', focus: 'face', angle: 'oblique',
    params: [
      p('fatForehead', '이마', 'cc', 0, 25, 0.5, [8, 18], { note: '전체 주입량' }),
      p('fatTemple', '관자놀이', 'cc', 0, 10, 0.5, [3, 7], { note: '한쪽 기준' }),
      p('fatCheek', '앞볼', 'cc', 0, 10, 0.5, [2, 6], { note: '한쪽 기준' }),
      p('fatNasolabial', '팔자주름', 'cc', 0, 5, 0.1, [1, 3], { note: '한쪽 기준' }),
      p('fatTear', '눈밑 꺼짐', 'cc', 0, 2.5, 0.1, [0.5, 1.5], { note: '한쪽 기준' }),
    ],
  },
  {
    id: 'lift', group: 'surgery', name: '안면거상', short: '거상', desc: '이마 · 중안면 · 턱선 · 목', focus: 'face', angle: 'oblique',
    params: [
      p('browLift', '이마·눈썹 거상', 'mm', 0, 7, 0.1, [2, 5]),
      p('midface', '중안면 거상', 'mm', 0, 8, 0.1, [2, 5]),
      p('smas', '심부볼·턱선 거상', 'mm', 0, 12, 0.1, [4, 8], { note: 'SMAS 견인 거리' }),
      p('neck', '목선·턱밑 정리', 'mm', 0, 10, 0.1, [2, 6]),
    ],
  },
  {
    id: 'botox', group: 'skin', name: '보톡스', short: '보톡스', desc: '표정주름 · 사각턱 근육', focus: 'forehead',
    params: [
      p('btxForehead', '이마', 'U', 0, 30, 1, [8, 20]),
      p('btxGlabella', '미간', 'U', 0, 30, 1, [12, 20]),
      p('btxCrow', '눈가', 'U', 0, 20, 1, [6, 12], { note: '한쪽 기준' }),
      p('btxMasseter', '사각턱 (교근)', 'U', 0, 50, 1, [20, 35], { note: '한쪽 기준, 6~8주 뒤 상태', focus: 'jaw' }),
    ],
  },
  {
    id: 'toning', group: 'skin', name: '피코토닝 · 색소', short: '색소', desc: '잡티 · 기미 · 홍조', focus: 'cheek',
    params: [
      p('picoSpot', '잡티·주근깨 (피코)', '회', 0, 10, 1, [1, 5]),
      p('picoTone', '기미·톤 (토닝)', '회', 0, 20, 1, [5, 10]),
      p('vascular', '홍조·혈관 (IPL·브이빔)', '회', 0, 10, 1, [3, 5]),
    ],
  },
  {
    id: 'booster', group: 'skin', name: '스킨부스터', short: '부스터', desc: '리쥬란 · 물광 · 눈가 재생', focus: 'cheek',
    params: [
      p('hydration', '수분광 (히알루론산)', '회', 0, 6, 1, [2, 4]),
      p('pdrn', '피부결·탄력 (PN·PDRN)', '회', 0, 8, 1, [3, 5]),
      p('eyeRenew', '눈가 잔주름·다크서클', '회', 0, 6, 1, [3, 4]),
    ],
  },
  {
    id: 'hifu', group: 'skin', name: '리프팅 레이저', short: '리프팅', desc: '울쎄라 (HIFU) · 써마지 (RF)', focus: 'jaw', angle: 'oblique',
    params: [
      p('hifuJaw', '턱선·심부볼 (HIFU)', '샷', 0, 800, 10, [200, 500]),
      p('hifuSubmental', '이중턱 (HIFU)', '샷', 0, 300, 10, [80, 200]),
      p('rfCheek', '볼 탄력 (RF)', '샷', 0, 900, 10, [300, 600]),
      p('rfEye', '눈가 탄력 (RF)', '샷', 0, 450, 25, [225, 450], { focus: 'cheek' }),
    ],
  },
  {
    id: 'fraxel', group: 'skin', name: '모공 · 흉터', short: '모공', desc: '프락셔널 레이저 · MN-RF', focus: 'cheek',
    params: [
      p('pore', '모공 (MN-RF)', '회', 0, 8, 1, [3, 5]),
      p('scar', '여드름 흉터 (프락셔널)', '회', 0, 10, 1, [3, 6]),
      p('resurface', '피부결 재생', '회', 0, 6, 1, [2, 4]),
    ],
  },
];

export const PARAMS: Record<string, Param> = Object.fromEntries(PROCEDURES.flatMap((q) => q.params.map((x) => [x.id, x])));
export type Plan = Record<string, number>;
/** Drops unknown keys, clamps to the slider range and snaps to the step, so stored or shared plans are always valid. */
export function sanitize(plan: Plan): Plan {
  const out: Plan = {};
  for (const [k, v] of Object.entries(plan)) {
    const q = PARAMS[k];
    if (!q || !Number.isFinite(v)) continue;
    const x = Math.round(Math.min(q.max, Math.max(q.min, v)) / q.step) * q.step;
    if (Math.abs(x) > 1e-9) out[k] = +x.toFixed(2);
  }
  return out;
}
