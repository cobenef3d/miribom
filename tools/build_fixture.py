"""Ground-truth heads for the accuracy test: ICT-FaceKit (MIT) neutral + 8 identity modes, painted for detection.
usage: python -I tools/build_fixture.py <ict_dir> <out.bin>   (ict_dir: ict_neutral.obj ict_idx.json ict_id00N.obj)"""
import json, sys, numpy as np
from itertools import pairwise
from scipy.spatial import cKDTree
D, out = sys.argv[1:3]
def load(p, faces=False):
    V, F = [], []
    for l in open(p):
        if l.startswith('v '): V.append([float(x) for x in l.split()[1:4]])
        elif faces and l.startswith('f '):
            q = [int(x.split('/')[0]) - 1 for x in l.split()[1:]]; F += [[q[0], q[i], q[i + 1]] for i in range(1, len(q) - 1)]
    return np.array(V), np.array(F)
N, F = load(D + '/ict_neutral.obj', True); lm = np.array(json.load(open(D + '/ict_idx.json'))['idx_to_landmark_verts'])  # iBUG-68
keep = np.r_[0:11248, 21451:24591, 25351:26719]; rem = -np.ones(len(N), int); rem[keep] = np.arange(len(keep)); T = F[(rem[F] >= 0).all(1)]
ids = [load(f'{D}/ict_id00{i}.obj')[0] - N for i in range(8)]
# vertex colours: skin / lips / brows / iris / pupil / sclera / lashes
C = np.tile([205, 160, 135], (len(N), 1)).astype(float)
def near(pts, r, soft):
    P = np.concatenate([a + (b - a) * np.linspace(0, 1, 12)[:, None] for a, b in zip(N[lm[pts[:-1]]], N[lm[pts[1:]]])]); d = cKDTree(P).query(N)[0]; return np.clip((r - d) / soft + .5, 0, 1)[:, None]
for b in (range(17, 22), range(22, 27)): w = near(list(b), .42, .25); w[9409:] = 0; C = C * (1 - w) + np.array([52, 38, 32]) * w
lip = np.zeros(len(N)); outer, inner_ = N[lm[48:60]], N[lm[60:68]]
def inside(P, poly):
    x, y = P[:, 0], P[:, 1]; r = np.zeros(len(P), bool)
    for a, b in pairwise([*poly, poly[0]]): c = (a[1] > y) != (b[1] > y); r ^= c & (x < (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1] + 1e-9) + a[0])
    return r
L = inside(N, outer) & (np.arange(len(N)) < 9409) & (N[:, 2] > 5); C[L] = [176, 92, 88]
C[21451:24591] = [236, 232, 228]
C[25351:26719] = [28, 20, 18]
with open(out, 'wb') as f:
    f.write(np.array([len(keep), len(T), 1 + len(ids)], '<u4').tobytes())
    for M in [N, *ids]: f.write((M[keep] * 10).astype('<f4').tobytes())   # mm
    f.write(rem[T].astype('<u4').tobytes()); f.write(C[keep].astype('u1').tobytes()); f.write(b'\0' * (-(len(keep) * 3) % 4))
    f.write(rem[lm].astype('<u4').tobytes())
print('verts', len(keep), 'tris', len(T))
