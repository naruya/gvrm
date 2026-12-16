"""Reading a .gvrm (SPEC.md) and posing it, engine-free (numpy). The same as _core's TypeScript."""
import gzip
import io
import json
import math
import re
import struct
import zipfile
import zlib

import numpy as np

IDENTITY = np.array([0.0, 0, 0, 1])


# ---------------------------------------------------------------- (x, y, z, w) quaternions, 4x4 column-vector matrices
def qmul(a, b):
    return np.array([a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1], a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
                     a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3], a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]])


def qinv(q): return np.array([-q[0], -q[1], -q[2], q[3]])


def unit(v): return np.asarray(v, float) / (np.linalg.norm(v) or 1)


def rotation(q):
    """rotation matrices of quaternions (..., 4)"""
    x, y, z, w = np.moveaxis(np.asarray(q, float), -1, 0)
    return np.stack([np.stack([1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)], -1),
                     np.stack([2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)], -1),
                     np.stack([2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)], -1)], -2)


def compose(t=(0, 0, 0), q=IDENTITY, s=(1, 1, 1)):
    """matrices of translations, rotations and scales (..., 3 / 4 / 3)"""
    r = rotation(q) * np.asarray(s)[..., None, :]
    m = np.zeros((*r.shape[:-2], 4, 4))
    m[..., :3, :3], m[..., :3, 3], m[..., 3, 3] = r, t, 1
    return m


def rotation_of(m):
    """quaternions of matrices (..., 4, 4), whatever their scale"""
    r = m[..., :3, :3] / np.linalg.norm(m[..., :3, :3], axis=-2, keepdims=True)
    (a, b, c), (d, e, f), (g, h, i) = np.moveaxis(r, (-2, -1), (0, 1))
    # 4 q qT: the column of the largest component is that component times q
    k = np.array([[1 + a - e - i, d + b, g + c, h - f], [d + b, 1 + e - a - i, h + f, c - g], [g + c, h + f, 1 + i - a - e, d - b], [h - f, c - g, d - b, 1 + a + e + i]])
    q = np.take_along_axis(k, np.einsum("ii...->i...", k).argmax(0)[None, None], 1)[:, 0]
    return np.moveaxis(q / np.linalg.norm(q, axis=0), 0, -1)


def to_rotation_vector(q):
    s = -1 if q[3] < 0 else 1
    v = np.linalg.norm(q[:3])
    return q[:3] * (s * 2 * math.atan2(v, s * q[3]) / v if v > 1e-9 else 0)


def from_rotation_vector(v):
    a = np.linalg.norm(v)
    return np.append(v * (math.sin(a / 2) / a if a > 1e-9 else 0.5), math.cos(a / 2))


# ---------------------------------------------------------------- files
def read_glb(glb):
    if glb[:4] != b"glTF": raise ValueError("not a glb")
    end = 20 + struct.unpack_from("<I", glb, 12)[0]
    return json.loads(glb[20:end]), glb[end + 8:end + 8 + struct.unpack_from("<I", glb, end)[0]] if end + 8 <= len(glb) else b""


class Nodes:
    """a glTF's nodes; parents come before their children in `order`"""

    def __init__(self, js):
        self.names, self.t, self.r, self.s = [], [], [], []
        self.parent = [-1] * len(js["nodes"])
        for i, n in enumerate(js["nodes"]):
            m = np.reshape(n["matrix"], (4, 4)).T if "matrix" in n else None
            self.names.append(n.get("name", str(i)))
            self.t.append(np.array(n.get("translation", (0, 0, 0)) if m is None else m[:3, 3], float))
            self.r.append(np.array(n.get("rotation", IDENTITY) if m is None else rotation_of(m), float))
            self.s.append(np.array(n.get("scale", (1, 1, 1)) if m is None else np.linalg.norm(m[:3, :3], axis=0), float))
            for c in n.get("children", ()): self.parent[c] = i
        self.order = []

        def visit(i):
            self.order.append(i)
            for c in js["nodes"][i].get("children", ()): visit(c)
        for i, p in enumerate(self.parent):
            if p < 0: visit(i)

    def freeze(self):
        """the transforms as arrays, for world()"""
        self.t, self.r, self.s = (np.array(x, float) for x in (self.t, self.r, self.s))

    def world(self, t=None, r=None):
        t, r = self.t if t is None else t, self.r if r is None else r
        out = compose(np.asarray(t), np.asarray(r), np.asarray(self.s))
        for i in self.order:
            if self.parent[i] >= 0: out[i] = out[self.parent[i]] @ out[i]
        return out


class Skeleton:
    """The humanoid with three-vrm's normalized rig on it: raw local rotation = P^-1 N P rest, N the normalized bone's
    rotation and P its parent's rest world rotation. VRMA clips drive the N."""

    def __init__(self, nodes, humanoid, faces_back=False):
        nodes.freeze()
        self.nodes, self.humanoid, self.faces_back = nodes, humanoid, faces_back  # faces_back: a VRM 0.x
        self.t, self.r, rest = nodes.t.copy(), nodes.r.copy(), nodes.world()
        self._bones = list(humanoid.values())
        self._parent_rest = np.array([rotation_of(rest[nodes.parent[i]]) if nodes.parent[i] >= 0 else IDENTITY for i in self._bones]).T
        self._after = qmul(self._parent_rest, nodes.r[self._bones].T)
        hips = humanoid["hips"]
        self.hips_rest = rest[hips][:3, 3].copy()
        self._hips_parent_inverse = np.linalg.inv(rest[nodes.parent[hips]]) if nodes.parent[hips] >= 0 else np.eye(4)
        self.reset()

    def reset(self): self.rotations, self.hips = {}, None

    def apply(self):
        """the normalized pose onto the nodes"""
        normalized = np.array([self.rotations.get(bone, IDENTITY) for bone in self.humanoid]).T
        self.r[self._bones] = qmul(qmul(qinv(self._parent_rest), normalized), self._after).T
        self.t[self.humanoid["hips"]] = (self._hips_parent_inverse @ np.append(self.hips_rest if self.hips is None else self.hips, 1))[:3]

    def world(self): return self.nodes.world(self.t, self.r)


def decode_spz(spz):
    """Niantic's SPZ, the gzip form (versions 2 and 3), in the coordinates and the row order it is stored in"""
    d = gzip.decompress(spz)
    magic, version, n = struct.unpack_from("<III", d)
    if magic != 0x5053474E or version not in (2, 3): raise ValueError(f"spz: version {version} is not supported")
    degree, fraction, flags = d[12], d[13], d[14]
    at = 16

    def take(*shape):
        nonlocal at
        out = np.frombuffer(d, np.uint8, n * int(np.prod(shape)), at).reshape(n, *shape)
        at += out.size
        return out
    p = take(3, 3).astype(np.int32)
    positions = ((p[..., 0] << 8 | p[..., 1] << 16 | p[..., 2] << 24) >> 8) / (1 << fraction)
    alpha, dc, log_scales = take(1)[:, 0] / 255, (take(3) / 255 - 0.5) / 0.15, take(3) / 16 - 10
    q = np.zeros((n, 4))
    if version == 3:  # all but the largest component, 9 bits and a sign each
        bits = take(4).copy().view("<u4")[:, 0]
        left = bits >> 30
        for k in (3, 2, 1, 0):
            stored = left != k
            q[:, k] = np.where(stored, np.where(bits & 512, -1, 1) * math.sqrt(0.5) * (bits & 511) / 511, 0)
            bits = np.where(stored, bits >> 10, bits)
    else:
        q[:, :3], left = take(3) / 127.5 - 1, np.full(n, 3)
    q[np.arange(n), left] = np.sqrt(np.maximum(0, 1 - (q ** 2).sum(1)))
    sh = (take((degree + 1) ** 2 - 1, 3) - 128.0) / 128
    return dict(count=n, sh_degree=degree, antialiased=bool(flags & 1), positions=positions, rotations=q, log_scales=log_scales, alpha=alpha, dc=dc, sh=sh)


class Gvrm:
    """A loaded avatar: pose `skeleton` (its normalized rig, or a MotionClip), then motions() and dual_quaternions()"""

    def __init__(self, data):
        # root: the skeleton's place in the avatar's frame (metres, +Y up, facing +Z, the floor between the feet at the
        # origin); place: the stored splats' (q, t) in it; joints: [(name, node or -1 for a helper, inverse bind matrix)];
        # helpers: [(joint, parent, pivot, [(source, twist axis, swing axis or None, weight)])] (SPEC 7)
        (self._read_v2 if data[:2] == b"PK" else self._read)(data)
        self.splats = decode_spz(self.spz)
        self.weights = self.weights / np.maximum(1, self.weights.sum(1, keepdims=True))

    def _read(self, data):
        js, bin_ = read_glb(data)
        avatar = js.get("extensions", {}).get("GVRM_avatar", {})
        if not str(avatar.get("specVersion")).startswith("3."): raise ValueError(f"gvrm: version {avatar.get('specVersion')} is not supported")
        prim = js["meshes"][avatar["splatMesh"]]["primitives"][0]

        def view(i):
            v = js["bufferViews"][i]; o = v.get("byteOffset", 0)
            return bin_[o:o + v["byteLength"]]

        def accessor(i, dtype, width):
            a = js["accessors"][i]
            return np.frombuffer(view(a["bufferView"]), dtype, a["count"] * width, a.get("byteOffset", 0)).reshape(-1, width)
        blob = prim["extensions"]["KHR_gaussian_splatting"].get("extensions", {}).get("KHR_gaussian_splatting_compression_spz_2")
        if blob is None: raise ValueError("gvrm: only SPZ-compressed splats are supported")
        self.spz = view(blob["bufferView"])
        self.slots = accessor(prim["attributes"]["JOINTS_0"], np.uint8, 4).astype(np.int64)
        self.weights = accessor(prim["attributes"]["WEIGHTS_0"], np.uint8, 4).astype(float)
        self.place = np.array([0.0, 1, 0, 0]), np.zeros(3)  # SPZ stores RUB, glTF is LUF: half a turn about Y

        nodes, skin = Nodes(js), js["skins"][0]
        humanoid = {bone: b["node"] for bone, b in js["extensions"]["VRMC_vrm"]["humanoid"]["humanBones"].items()}
        bone_of = {node: bone for bone, node in humanoid.items()}
        inverse = accessor(skin["inverseBindMatrices"], np.float32, 16).reshape(-1, 4, 4).transpose(0, 2, 1).astype(float)
        self.joints = [(bone_of.get(i, nodes.names[i]), i if i in bone_of else -1, m) for i, m in zip(skin["joints"], inverse)]
        index = {node: j for j, node in enumerate(skin["joints"])}
        self.helpers = []
        for j, i in enumerate(skin["joints"]):
            if i in bone_of: continue
            terms = js["nodes"][i].get("extensions", {}).get("GVRM_node_constraint", {}).get("constraints", ())
            self.helpers.append((j, index[nodes.parent[i]], np.linalg.inv(inverse[j])[:3, 3], [(index[c["source"]], unit(c["twistAxis"]), unit(c["swingAxis"]) if "swingAxis" in c else None, c["weight"]) for c in terms]))

        # motions turn the hips in the avatar's upright frame: their rest rotation (how the person stood) goes to the root
        hips, rest = humanoid["hips"], nodes.world()
        self.root = compose(q=rotation_of(rest[hips]))
        nodes.parent[hips], nodes.t[hips], nodes.r[hips] = -1, self.root[:3, :3].T @ rest[hips][:3, 3], IDENTITY
        self.skeleton = Skeleton(nodes, humanoid)

    def _read_v2(self, data):
        """Version 2 (a zip, 2026-10 to 2026-12). Helper bones of the kinds version 3 has no words for follow their parent."""
        z = zipfile.ZipFile(io.BytesIO(data))
        m = json.loads(z.read("manifest.json")); files = m["files"]
        skin = m.get("skin") or m["rig"]
        js, _ = read_glb(z.read(files["vrm"]))
        nodes, v1, thumbs = Nodes(js), js["extensions"].get("VRMC_vrm"), {"ThumbProximal": "ThumbMetacarpal", "ThumbIntermediate": "ThumbProximal"}
        if v1: humanoid = {bone: b["node"] for bone, b in v1["humanoid"]["humanBones"].items()}
        else: humanoid = {next((b["bone"].replace(a, c) for a, c in thumbs.items() if b["bone"].endswith(a)), b["bone"]): b["node"] for b in js["extensions"]["VRM"]["humanoid"]["humanBones"]}
        xyz, operations = lambda v: np.array([v["x"], v["y"], v["z"]]), [o for o in m["vrm"]["boneOperations"] if o["boneName"] in humanoid]
        for o in operations:
            if "position" in o and o["boneName"] != "hips": nodes.t[humanoid[o["boneName"]]] = nodes.t[humanoid[o["boneName"]]] + xyz(o["position"])
        self.skeleton = sk = Skeleton(nodes, humanoid, faces_back=not v1)
        for o in operations:
            if "rotation" in o:
                about = [np.append(np.eye(3)[k] * math.sin(a / 2), math.cos(a / 2)) for k, a in enumerate(np.radians(xyz(o["rotation"])))]
                sk.rotations[o["boneName"]] = qmul(qmul(about[0], about[1]), about[2])
        sk.apply(); bind = sk.world(); sk.reset()
        self.root = compose(m["vrm"].get("position", (0, 0, 0)), m["vrm"]["quaternion"], (m["vrm"]["scale"],) * 3)
        q, t = (np.array(m["splats"]["transform"][k], float) for k in ("quaternion", "position"))
        self.place = q, t
        names = list(dict.fromkeys([*skin["bones"], *(h["name"] for h in m.get("helpers", ()))]))
        self.joints = [(n, humanoid.get(n, -1), np.linalg.inv(self.root @ bind[humanoid[n]]) if n in humanoid else None) for n in names]
        turn, self.helpers = rotation(q), []
        for h in m.get("helpers", ()):
            terms = [h, *h.get("more", ()), h.get("second"), h.get("third")] if "swing" in h and not {"mean", "fbMean", "angleShare"} & h.keys() else []
            self.helpers.append((names.index(h["name"]), names.index(h["parent"]), turn @ h["joint"] + t,
                                 [(names.index(c.get("driver", h["driver"])), unit(turn @ c.get("swing", h["swing"])), unit(turn @ c["axis"]), c["share"]) for c in terms if c]))
        rows = np.frombuffer(z.read(files.get("skin") or files["rig"]), np.uint8).reshape(-1, 8)
        self.spz, self.slots, self.weights = z.read(files["splats"]), rows[:, :4].astype(np.int64), rows[:, 4:].astype(float)
        self.weights[self.weights.sum(1) == 0, 0] = 255

    def motions(self, bones=None):
        """per joint its motion since the bind pose, (q, t) in the avatar's frame: from the skeleton's pose, or from `bones`
        ({joint name: 4x4}) an engine's own skeleton gives"""
        out = [None] * len(self.joints)
        moving = [j for j, (_, node, _) in enumerate(self.joints) if node >= 0]
        if bones is None:
            self.skeleton.apply()
            world = self.skeleton.world()[[self.joints[j][1] for j in moving]]
            m = self.root @ world @ np.array([self.joints[j][2] for j in moving])
        else: m = np.array([bones[self.joints[j][0]] for j in moving])
        for j, q, t in zip(moving, rotation_of(m), m[:, :3, 3]): out[j] = q, t
        for joint, parent, pivot, terms in self.helpers:
            p, t = out[parent]
            turn = np.zeros(3)
            for source, twist, swing, weight in terms:
                q = qmul(qinv(p), out[source][0])
                v = to_rotation_vector(qmul(q, qinv(unit(np.append(twist * (q[:3] @ twist), q[3])))))
                turn += weight * (v if swing is None else swing * (v @ swing))
            q = qmul(p, from_rotation_vector(turn))
            out[joint] = q, rotation(p) @ pivot + t - rotation(q) @ pivot
        return out

    def dual_quaternions(self, motions):
        """the motions in the stored splats' frame, (joints, 8): real, dual"""
        (pq, pt), (q, t) = self.place, map(np.array, zip(*motions))
        back = qinv(pq)
        r, d = qmul(qmul(back, q.T), pq), (rotation(q) @ pt + t - pt) @ rotation(back).T
        return np.concatenate([r, qmul(np.vstack([d.T / 2, np.zeros(len(d))]), r)]).T

    def skin(self, dual_quaternions, rows=slice(None)):
        """per splat its blended rotation and its moved centre, in the stored splats' frame"""
        dq, joints = dual_quaternions.astype(np.float32), self.slots[rows]
        real = dq[joints, :4]
        w = self.weights[rows].astype(np.float32) * np.where(np.einsum("nki,ni->nk", real, real[:, 0]) < 0, -1, 1).astype(np.float32)
        b = np.einsum("nk,nkc->cn", w, dq[joints])
        b /= np.sqrt((b[:4] ** 2).sum(0))
        cross = lambda a, b: np.stack([a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]])
        r, d, p = b[:3], b[4:7], self.splats["positions"][rows].T.astype(np.float32)
        return b[:4].T, (p + 2 * (cross(r, cross(r, p) + b[3] * p + d) + b[3] * d - b[7] * r)).T


def _fbx_text(data):
    stack, last = [["", [], []]], None  # nodes: name, values, children
    for line in map(str.strip, data.decode("utf-8", "replace").split("\n")):
        if not line or line[0] == ";": continue
        if line[0] == "}":
            node = stack.pop()
            if node[2] and node[2][0][0] == "a": node[1] = [node[2][0][1]]  # an array: "*3 { a: 1,2,3 }"
            continue
        m = re.match(r"(\w+):(.*)$", line)
        if m: last = [m[1], [], []]; stack[-1][2].append(last)
        for word, quoted in re.findall(r'([^\s,{"]+)|"([^"]*)"', m[2] if m else line):  # without a name: more of the array above
            try: last[1].append(float(word) if "." in word or "e" in word else int(word)) if word else last[1].append(quoted)
            except ValueError: last[1].append(word)
        if m and line[-1] == "{": stack.append(last)
    return stack[0][2]


def _fbx_binary(data):
    at, head = 27, struct.Struct("<QQQB" if struct.unpack_from("<I", data, 23)[0] >= 7500 else "<IIIB")
    kinds = dict(C="?", B="?", Y="<i2", I="<i4", F="<f4", D="<f8", L="<i8")

    def value():
        nonlocal at
        kind = chr(data[at]); at += 1
        if kind in kinds:
            v = np.frombuffer(data, kinds[kind], 1, at)[0]; at += v.itemsize
            return v.item()
        if kind in "SR":
            n, = struct.unpack_from("<I", data, at); at += 4 + n
            return data[at - n:at].decode("utf-8", "replace") if kind == "S" else ""
        _, packed, size = struct.unpack_from("<III", data, at); at += 12 + size
        raw = data[at - size:at]
        return np.frombuffer(zlib.decompress(raw) if packed else raw, kinds[kind.upper()])

    def nodes(end):
        nonlocal at
        out = []
        while at < end:
            stop, count, _, n = head.unpack_from(data, at); at += head.size
            if not stop: break
            at += n
            out.append([data[at - n:at].decode(), [value() for _ in range(count)], nodes(stop)]); at = stop
        return out
    return nodes(len(data))


def _mixamo_bones():
    """Mixamo's joint -> VRM's humanoid bone"""
    bones = dict(Hips="hips", Spine="spine", Spine1="chest", Spine2="upperChest", Neck="neck", Head="head")
    for a, b in (("Left", "left"), ("Right", "right")):
        bones |= {a + k: b + v for k, v in dict(Shoulder="Shoulder", Arm="UpperArm", ForeArm="LowerArm", Hand="Hand", UpLeg="UpperLeg", Leg="LowerLeg", Foot="Foot", ToeBase="Toes").items()}
        for finger, name in dict(Thumb="Thumb", Index="Index", Middle="Middle", Ring="Ring", Pinky="Little").items():
            bones |= {f"{a}Hand{finger}{i + 1}": b + name + part for i, part in enumerate(("Metacarpal", "Proximal", "Distal") if finger == "Thumb" else ("Proximal", "Intermediate", "Distal"))}
    return bones


def read_mixamo(data):
    """a Mixamo FBX (text or binary) as a MotionClip's tracks: its joints by Mixamo's names, its rest the T-pose it was exported in"""
    if not data.startswith((b"; FBX", b"Kaydara FBX")): raise ValueError("gvrm: neither a .vrma nor an .fbx")
    top = {name: children for name, _, children in (_fbx_text if data[:1] == b";" else _fbx_binary)(data)}
    objects, links = {n[1][0]: n for n in top["Objects"]}, [(v[1], v[2], v[3] if len(v) > 3 else None) for _, v, _ in top["Connections"]]
    title = lambda n: n[1][1].split("\0")[0].split("::", 1)[-1]  # "name\0\1Class", in text "Class::name"

    def prop(n, name):
        found = [p[1][4:7] for c in n[2] if c[0] == "Properties70" for p in c[2] if p[1][0] == name]
        return np.array(found[0] if found else (0, 0, 0), float)

    def euler(e):
        """degrees about x, then y, then z"""
        x, y, z = (np.array([np.sin(a) * (k == i) for k in range(3)] + [np.cos(a)]) for i, a in enumerate(np.radians(e) / 2))
        return qmul(z, qmul(y, x))

    stacks = [i for i, n in objects.items() if n[0] == "AnimationStack"]
    if not stacks: raise ValueError("gvrm: the .fbx has no animation")
    stack = next((i for i in stacks if title(objects[i]) == "mixamo.com"), stacks[0])
    layers = {a for a, b, _ in links if b == stack}; moving = {a for a, b, _ in links if b in layers}
    joints = {i: n for i, n in objects.items() if n[0] == "Model" and n[1][2] == "LimbNode"}
    parents = {a: b for a, b, what in links if what is None and a in joints and b in joints}
    before = {i: euler(prop(n, "PreRotation")) for i, n in joints.items()}
    rest = lambda i: qmul(rest(parents.get(i)), qmul(before[i], euler(prop(joints[i], "Lcl Rotation")))) if i else IDENTITY

    def curves(i, what):
        """a joint's property over time: its three curves at the times of the longest"""
        node = next((a for a, b, w in links if b == i and w == what and a in moving), None)
        if node is None: return None
        axes = {w: {c[0]: np.asarray(c[1][0], float) for c in objects[a][2] if c[0] in ("KeyTime", "KeyValueFloat")} for a, b, w in links if b == node and a in objects}
        if not axes: return None
        times = max((c["KeyTime"] for c in axes.values()), key=len)
        return times / 46186158000, np.stack([np.interp(times, axes[w]["KeyTime"], axes[w]["KeyValueFloat"]) if w in axes else np.full(len(times), still) for w, still in zip(("d|X", "d|Y", "d|Z"), prop(joints[i], what))], 1)

    rotations, hips, names = [], None, _mixamo_bones()
    for i, n in joints.items():
        bone = names.get(re.sub(r"^mixamorig\d*:?", "", title(n)))
        if not bone: continue
        if turns := curves(i, "Lcl Rotation"): rotations.append((bone, turns[0], np.array([qmul(before[i], euler(e)) for e in turns[1]]), rest(parents.get(i)), qinv(rest(i))))
        if bone == "hips" and (moves := curves(i, "Lcl Translation")): hips = *moves, np.eye(4), prop(n, "Lcl Translation")[1]
    if not rotations: raise ValueError("gvrm: the .fbx has no joints by Mixamo's names")
    return rotations, hips


class MotionClip:
    """A motion for a skeleton: a .vrma (VRMC_vrm_animation 1.0), or a Mixamo .fbx. Applied as three-vrm-animation does."""

    def __init__(self, data):
        self.rotations, self.hips = read_mixamo(data) if data[:4] != b"glTF" else self._read_vrma(data)
        self.duration = max(1 / 30, *(float(r[1][-1]) for r in self.rotations))  # a still has one key
        self._parent, self._inverse = (np.array([r[k] for r in self.rotations]).T for k in (3, 4))

    @staticmethod
    def _read_vrma(data):
        js, bin_ = read_glb(data)
        nodes = Nodes(js); world = nodes.world()
        bone_of = {b["node"]: bone for bone, b in js["extensions"]["VRMC_vrm_animation"]["humanoid"]["humanBones"].items()}

        def read(i):
            a = js["accessors"][i]; v = js["bufferViews"][a["bufferView"]]; w = {"SCALAR": 1, "VEC3": 3, "VEC4": 4}[a["type"]]
            return np.frombuffer(bin_, np.float32, a["count"] * w, v.get("byteOffset", 0) + a.get("byteOffset", 0)).reshape(-1, w).astype(float)
        rotations, hips = [], None
        animation = js["animations"][0]
        for c in animation["channels"]:
            i = c["target"]["node"]
            if i not in bone_of: continue
            s, p = animation["samplers"][c["sampler"]], nodes.parent[i]
            times, values = read(s["input"])[:, 0], read(s["output"])
            if c["target"]["path"] == "rotation": rotations.append((bone_of[i], times, values, rotation_of(world[p]) if p >= 0 else IDENTITY, qinv(rotation_of(world[i]))))
            elif bone_of[i] == "hips": hips = times, values, world[p] if p >= 0 else np.eye(4), world[i][1, 3]
        return rotations, hips

    @staticmethod
    def _at(times, t):
        b = min(int(np.searchsorted(times, t, side="right")), len(times) - 1); a = max(b - 1, 0)
        return a, b, min(max((t - times[a]) / ((times[b] - times[a]) or 1), 0), 1)

    def apply(self, skeleton, t):
        """set the skeleton's normalized pose to the clip at t seconds"""
        f = np.array([-1, 1, -1, 1.0]) if skeleton.faces_back else np.ones(4)
        keys = [(v, self._at(times, t)) for _, times, v, *_ in self.rotations]
        p, q, w = np.array([v[a] for v, (a, _, _) in keys]), np.array([v[b] for v, (_, b, _) in keys]), np.array([w for *_, (_, _, w) in keys])
        c = (p * q).sum(1); angle = np.arccos(np.minimum(1, abs(c))); s = np.sin(angle)
        with np.errstate(divide="ignore", invalid="ignore"):
            k, l = (np.where(s > 1e-4, np.sin(x * angle) / s, x) for x in (1 - w, w))
        q = p * k[:, None] + q * (l * np.where(c < 0, -1, 1))[:, None]
        q /= np.linalg.norm(q, axis=1, keepdims=True)
        n = qmul(qmul(self._parent, q.T), self._inverse).T * f
        skeleton.rotations |= zip((bone for bone, *_ in self.rotations), n)
        if self.hips:
            times, v, parent, height = self.hips
            a, b, w = self._at(times, t)
            skeleton.hips = f[:3] * (parent @ np.append(v[a] * (1 - w) + v[b] * w, 1))[:3] * (skeleton.hips_rest[1] / height)
