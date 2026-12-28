"""Offline asset build: MediaPipe's canonical face (canonical_face_model.obj, Apache-2.0) as src/data/facemesh.json, 468 vertices in mm.
usage: python -I tools/build_mesh.py <canonical_face_model.obj> <out.json>"""
import json, sys
V, F = [], []
for l in open(sys.argv[1]):
    s = l.split()
    if s and s[0] == 'v': V += [round(float(x) * 10, 3) for x in s[1:4]]
    elif s and s[0] == 'f': F += [int(x.split('/')[0]) - 1 for x in s[1:4]]
json.dump({'v': V, 'f': F}, open(sys.argv[2], 'w'), separators=(',', ':'))
