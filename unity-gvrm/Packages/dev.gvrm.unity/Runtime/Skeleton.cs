// The humanoid as a node tree with three-vrm's normalized rig on it: a bone's raw local rotation = P^-1 N P rest, N the
// normalized bone's rotation (identity at rest) and P its parent's rest world rotation. VRMA clips drive the N.
using System;
using System.Collections.Generic;
using System.Linq;
using System.Text;

namespace Gvrm
{
    public static class Glb
    {
        public static (Json json, byte[] bytes, int bin) Read(byte[] glb)
        {
            if (BitConverter.ToUInt32(glb, 0) != 0x46546c67) throw new Exception("not a glb");
            int length = BitConverter.ToInt32(glb, 12);
            return (Json.Parse(Encoding.UTF8.GetString(glb, 20, length)), glb, 28 + length);
        }
    }

    /// <summary>a glTF's nodes; parents come before their children in order</summary>
    public sealed class Nodes
    {
        public readonly string[] names;
        public readonly int[] parent;
        public readonly V3[] t, s;
        public readonly Q[] r;
        public readonly List<int> order = new();

        public Nodes(Json gltf)
        {
            var nodes = gltf["nodes"].Items.ToArray(); int n = nodes.Length;
            names = new string[n]; parent = Enumerable.Repeat(-1, n).ToArray(); t = new V3[n]; s = new V3[n]; r = new Q[n];
            for (int i = 0; i < n; i++)
            {
                var node = nodes[i]; var m = node["matrix"].Exists ? M4.From(k => node["matrix"][k].Number()) : M4.Identity;
                names[i] = node["name"].Text ?? i.ToString();
                t[i] = node["translation"].V3(m.T); s[i] = node["scale"].V3(m.Scale); r[i] = node["rotation"].Exists ? node["rotation"].Q() : m.Rotation;
                foreach (var c in node["children"].Items) parent[c.Int()] = i;
            }
            void Visit(int i) { order.Add(i); foreach (var c in nodes[i]["children"].Items) Visit(c.Int()); }
            for (int i = 0; i < n; i++) if (parent[i] < 0) Visit(i);
        }

        public M4[] World(V3[] t, Q[] r)
        {
            var world = new M4[parent.Length];
            foreach (int i in order) { var local = M4.Compose(t[i], r[i], s[i]); world[i] = parent[i] < 0 ? local : world[parent[i]] * local; }
            return world;
        }
    }

    public sealed class Skeleton
    {
        /// <summary>VRM 1.0 bone name -> node</summary>
        public readonly Dictionary<string, int> humanoid;
        public readonly V3 hipsRest;
        /// <summary>a VRM 0.x: its rest pose faces -Z (VRM 1.0's +Z)</summary>
        public readonly bool facesBack;
        readonly Nodes nodes;
        readonly V3[] t;
        readonly Q[] r, parentRest;
        readonly M4 hipsParentInverse = M4.Identity;
        readonly Dictionary<string, Q> rotations = new();
        V3? hips;

        public Skeleton(Nodes nodes, Dictionary<string, int> humanoid, bool facesBack = false)
        {
            this.nodes = nodes; this.humanoid = humanoid; this.facesBack = facesBack;
            t = (V3[])nodes.t.Clone(); r = (Q[])nodes.r.Clone();
            var rest = World();
            parentRest = nodes.parent.Select(p => p < 0 ? Q.Identity : rest[p].Rotation).ToArray();
            int h = humanoid["hips"];
            hipsRest = rest[h].T;
            if (nodes.parent[h] >= 0) hipsParentInverse = rest[nodes.parent[h]].Inverse;
        }

        public void SetNormalizedRotation(string bone, Q q) => rotations[bone] = q;
        public void SetNormalizedHipsPosition(V3? p) => hips = p;
        public void ResetNormalizedPose() { rotations.Clear(); hips = null; }

        /// <summary>the normalized pose onto the nodes</summary>
        public void Apply()
        {
            foreach (var (bone, i) in humanoid) r[i] = parentRest[i].Inverse * (rotations.TryGetValue(bone, out var n) ? n : Q.Identity) * parentRest[i] * nodes.r[i];
            t[humanoid["hips"]] = hipsParentInverse * (hips ?? hipsRest);
        }

        public M4[] World() => nodes.World(t, r);
    }
}
