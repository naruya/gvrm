using System;
using System.Collections.Generic;
using System.Linq;

namespace Gvrm
{
    /// <summary>What a .gvrm holds (SPEC.md), as the rig needs it</summary>
    public sealed partial class GvrmFile
    {
        public Skeleton skeleton;
        /// <summary>the skeleton's place in the avatar's frame (metres, +Y up, facing +Z, the floor between the feet at the origin)</summary>
        public M4 root;
        /// <summary>per joint of the skin: its node (-1: a helper) and the inverse of its bind matrix in the avatar's frame</summary>
        public (string name, int node, M4 inverseBind)[] joints;
        /// <summary>helper bones: each turns about its pivot, riding on its parent, by the summed swings of other joints (SPEC 7)</summary>
        public Helper[] helpers;
        public byte[] spz;
        /// <summary>the splats were trained with gsplat's antialiased mode (a flag of the SPZ header)</summary>
        public bool antialiased
        {
            get
            {
                using var zip = new System.IO.Compression.GZipStream(new System.IO.MemoryStream(spz), System.IO.Compression.CompressionMode.Decompress);
                var header = new byte[16]; for (int n = 0; n < 16;) n += zip.Read(header, n, 16 - n);
                return (header[14] & 1) != 0;
            }
        }
        /// <summary>the stored splats' frame in the avatar's</summary>
        public Q placeRotation;
        public V3 placePosition;
        /// <summary>per splat four joints and four weights (bytes)</summary>
        public uint[] skinJoints, skinWeights;

        public sealed class Helper { public int joint, parent; public V3 pivot; public (int source, V3 twistAxis, V3? swingAxis, double weight)[] terms; }

        const string Splat = "KHR_gaussian_splatting", Spz = "KHR_gaussian_splatting_compression_spz_2";

        public static GvrmFile Read(byte[] bytes)
        {
            if (bytes[0] == 'P' && bytes[1] == 'K') return ReadV2(bytes);
            var (json, _, bin) = Glb.Read(bytes); var extensions = json["extensions"]; var avatar = extensions["GVRM_avatar"];
            if (avatar["specVersion"].Text?.StartsWith("3.") != true) throw new Exception($"gvrm: version {avatar["specVersion"].Text} is not supported");
            var primitive = json["meshes"][avatar["splatMesh"].Int()]["primitives"][0]; var blob = primitive["extensions"][Splat]["extensions"][Spz];
            if (!blob.Exists) throw new Exception("gvrm: only SPZ-compressed splats are supported");
            (int at, int length) View(Json i) { var v = json["bufferViews"][i.Int()]; return (bin + v["byteOffset"].Int(), v["byteLength"].Int()); }
            T[] Accessor<T>(Json index, int bytesEach, int perElement)
            {
                var a = json["accessors"][index.Int()]; var o = new T[a["count"].Int() * perElement];
                Buffer.BlockCopy(bytes, View(a["bufferView"]).at + a["byteOffset"].Int(), o, 0, o.Length * bytesEach);
                return o;
            }
            var (spzAt, spzLength) = View(blob["bufferView"]);

            var nodes = new Nodes(json); var skin = json["skins"][0];
            var humanoid = extensions["VRMC_vrm"]["humanoid"]["humanBones"].Fields.ToDictionary(f => f.key, f => f.value["node"].Int());
            var boneOf = humanoid.ToDictionary(p => p.Value, p => p.Key);
            var jointNodes = skin["joints"].Items.Select(j => j.Int()).ToList(); var inverse = Accessor<float>(skin["inverseBindMatrices"], 4, 16);
            var joints = jointNodes.Select((node, j) => (boneOf.TryGetValue(node, out var bone) ? bone : nodes.names[node], bone != null ? node : -1, M4.From(k => inverse[j * 16 + k]))).ToArray();
            var helpers = new List<Helper>();
            for (int j = 0; j < joints.Length; j++)
            {
                if (joints[j].Item2 >= 0) continue;
                var constraints = json["nodes"][jointNodes[j]]["extensions"]["GVRM_node_constraint"]["constraints"];
                helpers.Add(new Helper
                {
                    joint = j, parent = jointNodes.IndexOf(nodes.parent[jointNodes[j]]), pivot = joints[j].Item3.Inverse.T,
                    terms = constraints.Items.Select(c => (jointNodes.IndexOf(c["source"].Int()), c["twistAxis"].V3().Normalized, c["swingAxis"].Exists ? c["swingAxis"].V3().Normalized : (V3?)null, c["weight"].Number())).ToArray(),
                });
            }

            // motions turn the hips in the avatar's upright frame: their rest rotation (how the person stood) goes to the root
            int hips = humanoid["hips"]; var rest = nodes.World(nodes.t, nodes.r)[hips]; var stand = rest.Rotation;
            nodes.parent[hips] = -1; nodes.t[hips] = stand.Inverse * rest.T; nodes.r[hips] = Q.Identity;
            return new GvrmFile
            {
                skeleton = new Skeleton(nodes, humanoid), root = M4.Compose(default, stand, new V3(1, 1, 1)), joints = joints, helpers = helpers.ToArray(),
                spz = bytes.AsSpan(spzAt, spzLength).ToArray(), placeRotation = new Q(0, 1, 0, 0), // SPZ stores RUB, glTF is LUF: half a turn about Y
                skinJoints = Accessor<uint>(primitive["attributes"]["JOINTS_0"], 4, 1), skinWeights = Accessor<uint>(primitive["attributes"]["WEIGHTS_0"], 4, 1),
            };
        }
    }

    /// <summary>A loaded avatar: pose its skeleton (the normalized rig, or a MotionClip), then Update()</summary>
    public sealed class GvrmRig
    {
        public readonly GvrmFile file;
        /// <summary>per joint, its motion since the bind pose in the avatar's frame</summary>
        public readonly (Q q, V3 t)[] motions;
        /// <summary>the same in the stored splats' frame as dual quaternions (real, dual)</summary>
        public readonly UnityEngine.Vector4[] dualQuaternions;

        public GvrmRig(byte[] bytes)
        {
            file = GvrmFile.Read(bytes);
            motions = new (Q, V3)[file.joints.Length]; dualQuaternions = new UnityEngine.Vector4[motions.Length * 2];
        }

        public void Update()
        {
            file.skeleton.Apply();
            var world = file.skeleton.World();
            for (int j = 0; j < motions.Length; j++)
            {
                if (file.joints[j].node < 0) continue;
                var m = file.root * world[file.joints[j].node] * file.joints[j].inverseBind;
                motions[j] = (m.Rotation, m.T);
            }
            foreach (var h in file.helpers)
            {
                var (p, t) = motions[h.parent]; V3 turn = default;
                foreach (var (source, d, swing, weight) in h.terms)
                {
                    var q = p.Inverse * motions[source].q; var along = d * V3.Dot(q.Vector, d);
                    var v = (q * new Q(along.x, along.y, along.z, q.w).Normalized.Inverse).ToRotationVector();
                    turn += (swing is { } a ? a * V3.Dot(v, a) : v) * weight;
                }
                var r = p * Q.FromRotationVector(turn);
                motions[h.joint] = (r, p * h.pivot + t - r * h.pivot);
            }
            Q place = file.placeRotation, back = place.Inverse;
            for (int j = 0; j < motions.Length; j++)
            {
                var (q, t) = motions[j];
                var r = back * q * place; var d = back * (q * file.placePosition + t - file.placePosition) * 0.5; var dual = new Q(d.x, d.y, d.z, 0) * r;
                dualQuaternions[2 * j] = new((float)r.x, (float)r.y, (float)r.z, (float)r.w);
                dualQuaternions[2 * j + 1] = new((float)dual.x, (float)dual.y, (float)dual.z, (float)dual.w);
            }
        }

        /// <summary>a humanoid bone's position in the avatar's frame, as of the last Update()</summary>
        public V3 BonePosition(string bone) => file.root * file.skeleton.World()[file.skeleton.humanoid[bone]].T;
    }
}
