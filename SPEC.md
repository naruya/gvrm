# `.gvrm` format

**Version 3.0 (draft).** A `.gvrm` is an avatar made of Gaussian splats skinned by a humanoid skeleton. The file is a
**glTF 2.0 binary (GLB) that is also a VRM 1.0**, its splats a `KHR_gaussian_splatting` primitive. Readers also meet
[older files](#older-files); writers produce version 3 only.

## 1. Layout

```
JSON chunk
├─ extensionsUsed       KHR_gaussian_splatting, KHR_gaussian_splatting_compression_spz_2, KHR_mesh_quantization,
│                       VRMC_vrm, GVRM_avatar (+ GVRM_node_constraint, VRMC_node_constraint, GVRM_x_*)
├─ extensionsRequired   KHR_gaussian_splatting, GVRM_avatar (+ KHR_gaussian_splatting_compression_spz_2)
├─ extensions
│  ├─ VRMC_vrm          meta, humanoid (as VRM 1.0)
│  └─ GVRM_avatar       { specVersion: "3.0", splatMesh: <mesh>, floor: <metres> }
├─ nodes                root
│                       ├─ hips ─ spine ─ …    the humanoid bones, and helper bones (§6) among them
│                       └─ splats              { mesh, skin: 0 }, no transform
├─ skins[0]             joints, inverseBindMatrices
└─ meshes[splatMesh].primitives[0]   POINTS: the splats (§4), NORMAL, JOINTS_0, WEIGHTS_0
BIN chunk
```

- The extension is `.gvrm`, the media type `model/gltf-binary`. A file that begins with `PK` (a zip) is an older one.
- glTF's conventions hold throughout: metres, +Y up, right-handed, quaternions `[x, y, z, w]`.

## 2. Frame

`root` stands at the scene's origin with no transform, and **its origin is the floor between the feet, the avatar
facing +Z**. A writer turns everything into this frame, the splats and their SH included; a reader places nothing.
`GVRM_avatar.floor` (default 0) is the height of the soles above the origin.

## 3. Skeleton

- **Rest pose: the nodes.** The humanoid bones stand in VRM 1.0's T-pose, which motions and VRM tools rely on.
  `VRMC_vrm.humanoid` names them.
- **Bind pose: `inverseBindMatrices`.** The pose the splats are in (usually an A-pose): the inverses of the joints'
  world matrices in that pose, in `root`'s frame. A joint moves its splats by `M = W_now · W_bind⁻¹`.
- The body's shape is in the node translations, so the two poses differ only in rotations and in the hips' place.
- The file holds no proxy mesh.

## 4. Splats

- One primitive with `KHR_gaussian_splatting`: `kernel: "ellipse"`, `colorSpace: "srgb_rec709_display"`, SH degree 0 to 3.
- By default it is compressed with **`KHR_gaussian_splatting_compression_spz_2`** (`{ "bufferView": n }`), then also
  listed in `extensionsRequired`. The blob supplies position, rotation, scale, opacity and SH; their accessors have no
  `bufferView`. The extension is a draft (KhronosGroup/glTF #2531); what it leaves open is fixed here:
  - the blob is a whole `.spz` file in the gzip form, version 2 or 3; `flags & 1`: trained antialiased;
  - **its coordinates are SPZ's RUB**: turned half round about +Y (x and z negated, also in the rotations' vector part
    and in the SH terms odd in x or z) the splats are in `root`'s frame, in the bind pose;
  - opacity is the blob's alpha.
- Uncompressed attributes are valid too, at about ten times the size.

To look the same everywhere, splats are
- skinned by dual quaternions (linear blending thins the armpits of raised arms);
- coloured by their SH as seen in the bind pose: the view direction turned back by the splat's skinning rotation;
- blended in sRGB, not in linear light;
- when trained antialiased, drawn with the opacity compensation `sqrt(det Σ / det(Σ + 0.3 I))`, Σ the splat's
  covariance on the screen in pixels and 0.3 the blur added to it.

## 5. Skin, normals

- `JOINTS_0` (UNSIGNED_BYTE or UNSIGNED_SHORT) and `WEIGHTS_0` (normalized UNSIGNED_BYTE, summing to 1), in the order
  of the splats. A splat bound to nothing has weight 1 on joint 0.
- `NORMAL` (optional, quantized): per splat, in the bind pose and `root`'s frame, for relighting.

## 6. Helper bones

Any number of extra joints, e.g. at the armpits and the groin. A helper is a node whose parent is a bone or an earlier
helper, at its joint and without a rotation; its bind matrix is its parent's, moved to the joint. It only turns about
that joint, as a node constraint says. Without one, or in a reader that knows none, it follows its parent.

- **`VRMC_node_constraint`**, as VRM 1.0 defines it; or
- **`GVRM_node_constraint`**, which takes the **swing** of other joints, their turn without the twist:

```jsonc
"GVRM_node_constraint": {
  "specVersion": "1.0",
  "constraints": [
    { "source": 12,               // a node: a bone or an earlier helper
      "twistAxis": [0.05, -1, 0], // the source bone's direction; the twist about it is left out
      "swingAxis": [1, 0, 0],     // optional: only the swing about this axis
      "weight": 1 }               // any real number
  ]
}
```

Both axes are directions in `root`'s frame in the bind pose, of any length. In the order of `skins[0].joints`, after the
humanoid bones, a helper with parent `p`, `R(x)` the rotation of `M(x)`, moves as follows:

1. For each constraint `q = R(p)⁻¹ · R(source)`, with `d` the unit `twistAxis`:
   `s = q · normalize(d (q_xyz · d), q_w)⁻¹`, and `v` = `s` as a rotation vector (axis × angle, the angle in 0..π).
2. With a `swingAxis`, its unit vector `a`: `v ← a (v · a)`.
3. `r` = the rotation by the sum of `weight · v`. `M(helper) = M(p) · (r about the joint in the bind pose)`.

## 7. What else a file may hold

- `VRMC_vrm.meta` is filled in by whoever makes the avatar, as for any VRM.
- `lookAt`, `firstPerson`, `expressions` and `VRMC_springBone` as in VRM 1.0. Not in a file, as in VRM: motions
  (`.vrma`, Mixamo's `.fbx`), scenes, props.
- Anything else goes into `extras` or an extension `GVRM_x_<name>`, never in `extensionsRequired`: a reader must show
  and move the avatar correctly without it.

## 8. Conformance

A reader must read the humanoid, skin the splats with `JOINTS_0` / `WEIGHTS_0`, and follow the drawing rules of §4. It
should honour the constraints of §6 and light with `NORMAL`.

---

## Older files

### Version 2 (2026-10 to 2026-12)

A zip of `manifest.json`, `skeleton.vrm`, `splats.spz`, `skin.bin` and optionally `normals.bin`; `manifest.files` names
them.

- **`skeleton.vrm`**: the humanoid bones as a VRM 0.x or 1.0. In a VRM 0.x the thumbs' proximal / intermediate are VRM
  1.0's metacarpal / proximal, and the rest pose faces −Z (`vrm.quaternion` turns it).
- **`manifest.vrm`** places the skeleton in the avatar's frame by `scale`, `position` (default 0) and `quaternion`, and
  gives the bind pose by `boneOperations`: per bone a `position` added to its local position (shape: it stays in every
  pose; ignored on the hips) and a `rotation` N (Euler XYZ, degrees) of the normalized bone: local rotation =
  `P⁻¹ · N · P · rest`, P the parent's world rotation at rest.
- **`splats.spz`**: in the training's own coordinates, not RUB; `manifest.splats.transform` places them.
- **`skin.bin`**: per splat four joint bytes and four weight bytes, joints named by `manifest.skin.bones` (VRM 1.0 names
  and helpers). All weights 0: bound to joint 0. Before 2026-11-20: `rig.bin`, `manifest.files.rig`, `manifest.rig`.
- **`manifest.helpers`**: `{ name, parent, joint, driver, swing, axis, share }`, the last four as §6's `source`,
  `twistAxis`, `swingAxis`, `weight`, further terms in `more`, `second` and `third` (each with its own `axis`, `share`
  and optionally `driver`, `swing`). `joint` and the axes are in the splats' coordinates. Files up to 2026-12-09 may have
  other kinds; such a helper follows its parent.

### Version 1 (gaussian-vrm)

A zip of `model.ply`, `model.vrm` and `data.json`: each splat follows a vertex of the proxy mesh. The readers
here do not read it.
