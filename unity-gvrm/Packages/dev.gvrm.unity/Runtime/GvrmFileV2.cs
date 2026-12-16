// Version 2 files (a zip, 2026-10 to 2026-12): SPEC.md, "Reading older files". Helper bones of the kinds version 3 has no
// words for follow their parent.
using System;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Text;

namespace Gvrm
{
    public sealed partial class GvrmFile
    {
        static GvrmFile ReadV2(byte[] bytes)
        {
            using var zip = new ZipArchive(new MemoryStream(bytes));
            byte[] Entry(string name)
            {
                using var s = (zip.GetEntry(name) ?? throw new Exception($"gvrm: no {name} (gaussian-vrm v1 files are not supported)")).Open();
                var o = new MemoryStream(); s.CopyTo(o); return o.ToArray();
            }
            var m = Json.Parse(Encoding.UTF8.GetString(Entry("manifest.json"))); var files = m["files"]; var vrm = m["vrm"];
            var skin = m["skin"].Exists ? m["skin"] : m["rig"];
            var json = Glb.Read(Entry(files["vrm"].Text)).json; var nodes = new Nodes(json); var v1 = json["extensions"]["VRMC_vrm"];
            static string Thumb(string b) => b.EndsWith("ThumbProximal") ? b.Replace("Proximal", "Metacarpal") : b.EndsWith("ThumbIntermediate") ? b.Replace("Intermediate", "Proximal") : b;
            var humanoid = v1.Exists ? v1["humanoid"]["humanBones"].Fields.ToDictionary(f => f.key, f => f.value["node"].Int())
                : json["extensions"]["VRM"]["humanoid"]["humanBones"].Items.ToDictionary(b => Thumb(b["bone"].Text), b => b["node"].Int());

            // the shape is in the operations' offsets, the bind pose in their rotations
            static V3 Xyz(Json v) => new(v["x"].Number(), v["y"].Number(), v["z"].Number());
            var operations = vrm["boneOperations"].Items.Where(o => humanoid.ContainsKey(o["boneName"].Text)).ToList();
            foreach (var o in operations) if (o["boneName"].Text != "hips") nodes.t[humanoid[o["boneName"].Text]] += Xyz(o["position"]);
            var skeleton = new Skeleton(nodes, humanoid, !v1.Exists);
            foreach (var o in operations)
            {
                var e = Xyz(o["rotation"]) * (Math.PI / 180);
                skeleton.SetNormalizedRotation(o["boneName"].Text, Q.About(new V3(1, 0, 0), e.x) * Q.About(new V3(0, 1, 0), e.y) * Q.About(new V3(0, 0, 1), e.z));
            }
            skeleton.Apply(); var bind = skeleton.World(); skeleton.ResetNormalizedPose();
            double scale = vrm["scale"].Number(1); var root = M4.Compose(vrm["position"].V3(), vrm["quaternion"].Q(), new V3(scale, scale, scale));
            var place = m["splats"]["transform"]; Q turn = place["quaternion"].Q(); V3 move = place["position"].V3();

            var names = skin["bones"].Items.Concat(m["helpers"].Items.Select(h => h["name"])).Select(n => n.Text).Distinct().ToList();
            (int, V3, V3?, double) Term(Json t, Json h) => (names.IndexOf((t["driver"].Exists ? t : h)["driver"].Text), (turn * (t["swing"].Exists ? t : h)["swing"].V3()).Normalized, (turn * t["axis"].V3()).Normalized, t["share"].Number());
            var helpers = m["helpers"].Items.Select(h => new Helper
            {
                joint = names.IndexOf(h["name"].Text), parent = names.IndexOf(h["parent"].Text), pivot = turn * h["joint"].V3() + move,
                terms = h["swing"].Exists && !h["mean"].Exists && !h["fbMean"].Exists && !h["angleShare"].Exists
                    ? new[] { h }.Concat(h["more"].Items).Append(h["second"]).Append(h["third"]).Where(t => t.Exists).Select(t => Term(t, h)).ToArray() : Array.Empty<(int, V3, V3?, double)>(),
            }).ToArray();

            var rows = new uint[skin["numSplats"].Int() * 2];
            Buffer.BlockCopy(Entry((files["skin"].Exists ? files["skin"] : files["rig"]).Text), 0, rows, 0, rows.Length * 4);
            return new GvrmFile
            {
                skeleton = skeleton, root = root, helpers = helpers, spz = Entry(files["splats"].Text), placeRotation = turn, placePosition = move,
                joints = names.Select(n => humanoid.TryGetValue(n, out int i) ? (n, i, (root * bind[i]).Inverse) : (n, -1, M4.Identity)).ToArray(),
                skinJoints = rows.Where((_, i) => i % 2 == 0).ToArray(), skinWeights = rows.Where((_, i) => i % 2 == 1).Select(w => w == 0 ? 255 : w).ToArray(),
            };
        }
    }
}
