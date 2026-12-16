using System;
using System.Collections.Generic;
using System.Linq;

namespace Gvrm
{
    /// <summary>A motion for a skeleton: a .vrma (VRMC_vrm_animation 1.0), or a Mixamo .fbx. Applied as three-vrm-animation does.</summary>
    public sealed class MotionClip
    {
        public readonly double duration = 1 / 30.0; // a still has one key
        readonly List<(string bone, float[] times, float[] values, Q parent, Q inverse)> rotations = new();
        readonly (float[] times, float[] values, M4 parent, double height)? hips;

        public MotionClip(byte[] file)
        {
            if (file[0] != 'g') // not "glTF"
            {
                var mixamo = Mixamo.Read(file);
                foreach (var r in mixamo.rotations) { rotations.Add(r); duration = Math.Max(duration, r.times[^1]); }
                if (mixamo.hips is { } h) hips = (h.times, h.values, M4.Identity, h.height);
                return;
            }
            var (json, bytes, bin) = Glb.Read(file);
            var nodes = new Nodes(json); var world = nodes.World(nodes.t, nodes.r);
            var bones = json["extensions"]["VRMC_vrm_animation"]["humanoid"]["humanBones"].Fields.ToDictionary(f => f.value["node"].Int(), f => f.key);
            float[] Read(Json index)
            {
                var a = json["accessors"][index.Int()]; var v = json["bufferViews"][a["bufferView"].Int()];
                var o = new float[a["count"].Int() * a["type"].Text switch { "SCALAR" => 1, "VEC3" => 3, _ => 4 }];
                Buffer.BlockCopy(bytes, bin + v["byteOffset"].Int() + a["byteOffset"].Int(), o, 0, o.Length * 4);
                return o;
            }
            var animation = json["animations"][0];
            foreach (var channel in animation["channels"].Items)
            {
                int i = channel["target"]["node"].Int(-1);
                if (!bones.TryGetValue(i, out var bone)) continue;
                var sampler = animation["samplers"][channel["sampler"].Int()]; var times = Read(sampler["input"]); var values = Read(sampler["output"]); int p = nodes.parent[i];
                duration = Math.Max(duration, times[^1]);
                if (channel["target"]["path"].Text == "rotation") rotations.Add((bone, times, values, p < 0 ? Q.Identity : world[p].Rotation, world[i].Rotation.Inverse));
                else if (bone == "hips") hips = (times, values, p < 0 ? M4.Identity : world[p], world[i].T.y);
            }
        }

        /// <summary>set the skeleton's normalized pose to the clip at t seconds</summary>
        public void Apply(Skeleton skeleton, double t)
        {
            double f = skeleton.facesBack ? -1 : 1;
            foreach (var (bone, times, v, parent, inverse) in rotations)
            {
                var (a, b, w) = At(times, t);
                Q p = new(v[a * 4], v[a * 4 + 1], v[a * 4 + 2], v[a * 4 + 3]), q = new(v[b * 4], v[b * 4 + 1], v[b * 4 + 2], v[b * 4 + 3]);
                double c = p.x * q.x + p.y * q.y + p.z * q.z + p.w * q.w, angle = Math.Acos(Math.Min(1, Math.Abs(c))), s = Math.Sin(angle);
                double k = s > 1e-4 ? Math.Sin((1 - w) * angle) / s : 1 - w, l = (s > 1e-4 ? Math.Sin(w * angle) / s : w) * (c < 0 ? -1 : 1);
                var n = parent * new Q(p.x * k + q.x * l, p.y * k + q.y * l, p.z * k + q.z * l, p.w * k + q.w * l).Normalized * inverse;
                skeleton.SetNormalizedRotation(bone, new Q(f * n.x, n.y, f * n.z, n.w));
            }
            if (hips is { } h)
            {
                var (a, b, w) = At(h.times, t); var v = h.values;
                var p = h.parent * (new V3(v[a * 3], v[a * 3 + 1], v[a * 3 + 2]) * (1 - w) + new V3(v[b * 3], v[b * 3 + 1], v[b * 3 + 2]) * w) * (skeleton.hipsRest.y / h.height);
                skeleton.SetNormalizedHipsPosition(new V3(f * p.x, p.y, f * p.z));
            }
        }

        static (int, int, double) At(float[] times, double t)
        {
            int i = Array.BinarySearch(times, (float)t); if (i < 0) i = ~i;
            if (i == 0) return (0, 0, 0);
            if (i >= times.Length) return (times.Length - 1, times.Length - 1, 0);
            return (i - 1, i, (t - times[i - 1]) / (times[i] - times[i - 1]));
        }
    }
}
