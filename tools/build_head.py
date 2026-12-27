"""Offline asset build: canonical MediaPipe mesh + ICT-FaceKit (MIT) head, co-registered.

usage: python -I tools/build_head.py <canonical_face_model.obj> <generic_neutral_mesh.obj> <vertex_indices.json> <out_dir>
Produces  src/data/facemesh.json  (468 verts in mm, 898 tris)
          data/head.bin  (scalp / ears / neck shell around the face oval)
"""
import json, sys, numpy as np
from scipy.spatial import cKDTree

canon, ict, idx, out = sys.argv[1:5]

def load(p):
    V, F = [], []
    for l in open(p):
        s = l.split()
        if not s: continue
        if s[0] == 'v': V.append([float(x) for x in s[1:4]])
        elif s[0] == 'f':
            q = [int(x.split('/')[0]) - 1 for x in s[1:]]
            F += [[q[0], q[i], q[i + 1]] for i in range(1, len(q) - 1)]
    return np.array(V), np.array(F)

MV, MF = load(canon); MV = MV * 10                      # cm -> mm
IV, IF = load(ict)
IF = IF[(IF < 11248).all(1)]; IV = IV[:11248]           # face + head & neck only
lm = np.array(json.load(open(idx))['idx_to_landmark_verts'])
MP68 = np.array([162,234,93,58,172,136,149,148,152,377,378,365,397,288,323,454,389,71,63,105,66,107,336,296,334,293,301,168,197,5,4,75,97,2,326,305,33,160,158,133,153,144,362,385,387,263,373,380,61,39,37,0,267,269,291,405,314,17,84,181,78,82,13,312,308,317,14,87])

def umeyama(a, b):
    ma, mb = a.mean(0), b.mean(0); A, B = a - ma, b - mb
    U, S, Vt = np.linalg.svd(B.T @ A); D = np.diag([1, 1, np.sign(np.linalg.det(U @ Vt))])
    R = U @ D @ Vt; s = np.trace(np.diag(S) @ D) / (A ** 2).sum()
    return lambda x: s * (x - ma) @ R.T + mb

def rbf(src, dst, reg=1e-3):
    """biharmonic spline r + affine, lightly regularised"""
    n = len(src); K = np.linalg.norm(src[:, None] - src[None], axis=-1) + reg * np.eye(n) * 100
    P = np.c_[np.ones(n), src]; A = np.block([[K, P], [P.T, np.zeros((4, 4))]])
    w = np.linalg.solve(A, np.r_[dst, np.zeros((4, 3))])
    def f(x):
        o = np.empty_like(x)
        for i in range(0, len(x), 2000):
            y = x[i:i + 2000]; o[i:i + 2000] = np.linalg.norm(y[:, None] - src[None], axis=-1) @ w[:n] + np.c_[np.ones(len(y)), y] @ w[n:]
        return o
    return f

inner = np.arange(17, 68)
W = umeyama(IV[lm[inner]], MV[MP68[inner]])(IV)
W = rbf(W[lm[inner]], MV[MP68[inner]], .02)(W)

def closest(tri, p):
    a, b, c = tri[:, 0], tri[:, 1], tri[:, 2]; ab, ac, ap = b - a, c - a, p - a
    n = np.cross(ab, ac); d = (n ** 2).sum(-1) + 1e-12
    v = (np.cross(ap, ac) * n).sum(-1) / d; w = (np.cross(ab, ap) * n).sum(-1) / d
    v, w = np.clip(v, 0, 1), np.clip(w, 0, 1); s = np.maximum(v + w, 1); v, w = v / s, w / s
    return a + v[:, None] * ab + w[:, None] * ac

def nearest_on(V, F, P, k=24):
    C = V[F].mean(1); _, ids = cKDTree(C).query(P, k=k); best = np.empty_like(P); fid = np.empty(len(P), int)
    for i, p in enumerate(P):
        q = closest(V[F[ids[i]]], p); j = ((q - p) ** 2).sum(1).argmin(); best[i] = q[j]; fid[i] = ids[i][j]
    return best, fid

for reg in (.05, .02, .01):
    q, _ = nearest_on(W, IF, MV)
    print('surface residual mm  mean %.2f  max %.2f' % (np.linalg.norm(q - MV, axis=1).mean(), np.linalg.norm(q - MV, axis=1).max()))
    keep = np.ones(len(MV), bool)
    W = rbf(q[keep], MV[keep], reg)(W)

# --- drop the part covered by the textured face mesh ------------------------------------------
oval = [10,338,297,332,284,251,389,356,454,323,361,288,397,365,379,378,400,377,152,148,176,149,150,136,172,58,132,93,234,127,162,21,54,103,67,109]
q, fid = nearest_on(MV, MF, W); dist = np.linalg.norm(q - W, axis=1)
O = MV[oval]; seg = np.array([[a, b, b] for a, b in zip(O, np.roll(O, -1, 0))])
edge = np.array([np.linalg.norm(closest(seg, p) - p, axis=1).min() for p in q])
outside = np.linalg.norm(W - q, axis=1)
near_edge = np.array([np.linalg.norm(closest(seg, p) - p, axis=1).min() for p in W])
covered = ((edge > .3) & (dist < 30) & (W[:, 2] > -40)) | (near_edge < 2.5)
F = IF[~covered[IF].any(1)]
# keep only the component that contains the crown of the head (drops nostril / socket leftovers)
lab = np.arange(len(W))
while True:
    m = lab[F].min(1); new = lab.copy()
    for i in range(3): np.minimum.at(new, F[:, i], m)
    if (new == lab).all(): break
    lab = new
F = F[lab[F[:, 0]] == lab[F[np.argmax(W[F[:, 0], 1]), 0]]]
used = np.unique(F); rem = -np.ones(len(W), int); rem[used] = np.arange(len(used)); H = W[used].copy(); F = rem[F]

# --- zip the cut loop to the (twice subdivided) face oval: one watertight surface, no overlap -------
nxt = {}
E = {(a, b) for t in F for a, b in ((t[0], t[1]), (t[1], t[2]), (t[2], t[0]))}
for a, b in E:
    if (b, a) not in E: nxt[a] = b
loops = []
while nxt:
    s0 = next(iter(nxt)); L = [s0]; c = nxt.pop(s0)
    while c != s0: L.append(c); c = nxt.pop(c)
    loops.append(L)
cut = min((L for L in loops if len(L) > 40), key=lambda L: np.linalg.norm(H[L].mean(0) - O.mean(0)))
D = np.concatenate([O[i] + (np.roll(O, -1, 0)[i] - O[i]) * np.arange(4)[:, None] / 4 for i in range(36)])
C = H[cut]
area = lambda P: np.cross(P - P.mean(0), np.roll(P, -1, 0) - P.mean(0)).sum(0)[2]
if area(C) * area(D) < 0: cut = cut[::-1]; C = H[cut]
# advance both loops in step with the oval parameter of each cut vertex (monotone), not greedily
n, m_, nv = len(cut), len(D), len(H)
par = np.linalg.norm(C[:, None] - D[None], axis=-1).argmin(1).astype(float)
k0 = par.argmin(); cut = list(np.roll(cut, -k0)); par = np.roll(par, -k0)
par = np.unwrap(par * 2 * np.pi / m_) * m_ / 2 / np.pi
for _ in range(30): par = np.r_[par[:1], (par[:-2] + 2 * par[1:-1] + par[2:]) / 4, par[-1:]]
par = np.maximum.accumulate(par); j0 = int(round(par[0])); i = 0; j = j0; Z = []
while i < n or j < j0 + m_:
    pi = par[(i + 1) % n] + (m_ if i + 1 >= n else 0) if i < n else 1e9
    pj = j + 1 if j < j0 + m_ else 1e9
    if pi <= pj: Z.append([cut[i % n], cut[(i + 1) % n], nv + j % m_]); i += 1
    else: Z.append([cut[i % n], nv + (j + 1) % m_, nv + j % m_]); j += 1
Z = np.array(Z); A = np.r_[H, D]
nz = np.cross(A[Z[:, 1]] - A[Z[:, 0]], A[Z[:, 2]] - A[Z[:, 0]])
if (nz * (A[Z].mean(1) - np.array([0, 0, -60]))).sum() < 0: Z = Z[:, ::-1]
F = np.r_[F, Z]
# fair the seam: umbrella smoothing, oval fixed, weight fades out 22 mm away from it
A = np.r_[H, D]; e = np.r_[F[:, [0, 1]], F[:, [1, 2]], F[:, [2, 0]]]; e = np.r_[e, e[:, ::-1]]
deg = np.bincount(e[:, 0], minlength=len(A))[:, None] + 1e-9
fade = np.clip(1 - np.linalg.norm(A[:, None] - D[None], axis=-1).min(1) / 22, 0, 1) ** .5; fade[nv:] = 0
for _ in range(40):
    m = np.zeros_like(A); np.add.at(m, e[:, 0], A[e[:, 1]]); A += (m / deg - A) * fade[:, None] * .6
H = A[:nv]
print('cut loop', len(cut), 'zipper', len(Z), 'loops', [len(L) for L in loops])
print('head verts', len(H), 'tris', len(F), 'bounds', H.min(0).round(), H.max(0).round())
with open(f'{out}/data/head.bin', 'wb') as f:
    f.write(np.array([len(H), len(F)], '<u4').tobytes()); f.write((H * 100).round().clip(-32767, 32767).astype('<i2').tobytes()); f.write(F.astype('<u2').tobytes())
T = [l.split()[1:3] for l in open(canon) if l.startswith('vt ')]; UV = np.zeros((len(MV), 2))
for l in open(canon):
    if l.startswith('f '):
        for c in l.split()[1:]: v, t = c.split('/')[:2]; UV[int(v) - 1] = [float(x) for x in T[int(t) - 1]]
json.dump({'uv': UV.round(5).ravel().tolist(), 'v': MV.round(3).ravel().tolist(), 'f': MF.ravel().tolist()}, open(f'{out}/src/data/facemesh.json', 'w'), separators=(',', ':'))
