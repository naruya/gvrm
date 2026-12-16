using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;

namespace Gvrm
{
    /// <summary>A Mixamo FBX (text or binary) as a MotionClip's tracks: its joints by Mixamo's names, its rest the T-pose it was exported in</summary>
    static class Mixamo
    {
        sealed class Node
        {
            public string name; public readonly List<object> values = new(); public List<Node> children = new(); // values: double, string, double[]
            public long Id(int i) => (long)(double)values[i];
            public string Text(int i) => i < values.Count ? values[i] as string : null;
            public Node Child(string name) => children.Find(c => c.name == name);
        }

        static List<Node> ParseText(string text)
        {
            var open = new Stack<Node>(); open.Push(new Node()); Node last = null;
            var property = new Regex(@"^(\w+):(.*)$"); var words = new Regex("\"([^\"]*)\"|[^\\s,{]+");
            foreach (string raw in text.Split('\n'))
            {
                string line = raw.Trim();
                if (line.Length == 0 || line[0] == ';') continue;
                if (line[0] == '}')
                {
                    var node = open.Pop();
                    if (node.children.Count > 0 && node.children[0].name == "a") // an array: "*3 { a: 1,2,3 }"
                    {
                        var array = node.children[0].values.Select(v => (double)v).ToArray(); node.values.Clear(); node.values.Add(array);
                    }
                    continue;
                }
                var m = property.Match(line); // without a name: more of the array above
                if (m.Success) open.Peek().children.Add(last = new Node { name = m.Groups[1].Value });
                foreach (Match w in words.Matches(m.Success ? m.Groups[2].Value : line))
                    last.values.Add(w.Groups[1].Success ? w.Groups[1].Value : double.TryParse(w.Value, NumberStyles.Float, CultureInfo.InvariantCulture, out double d) ? d : w.Value);
                if (m.Success && line[^1] == '{') open.Push(last);
            }
            return open.Peek().children;
        }

        static List<Node> ParseBinary(byte[] file)
        {
            var r = new BinaryReader(new MemoryStream(file)); var stream = r.BaseStream;
            stream.Position = 23; bool wide = r.ReadUInt32() >= 7500;
            long Size() => wide ? r.ReadInt64() : r.ReadUInt32();
            static double Number(BinaryReader r, char type) => type switch
            {
                'C' or 'B' => r.ReadByte(), 'Y' => r.ReadInt16(), 'I' => r.ReadInt32(), 'F' => r.ReadSingle(), 'D' => r.ReadDouble(), 'L' => r.ReadInt64(),
                _ => throw new Exception($"gvrm: an .fbx value of type {type}"),
            };
            object Value()
            {
                char type = (char)r.ReadByte();
                if (type is 'S' or 'R') { var b = r.ReadBytes(r.ReadInt32()); return type == 'S' ? Encoding.UTF8.GetString(b) : ""; }
                if (char.IsUpper(type)) return Number(r, type);
                int n = r.ReadInt32(); bool packed = r.ReadInt32() != 0; var raw = r.ReadBytes(r.ReadInt32());
                Stream data = packed ? new DeflateStream(new MemoryStream(raw, 2, raw.Length - 2), CompressionMode.Decompress) : new MemoryStream(raw);
                var a = new BinaryReader(new BufferedStream(data)); var o = new double[n];
                for (int i = 0; i < n; i++) o[i] = Number(a, char.ToUpperInvariant(type));
                return o;
            }
            List<Node> Nodes(long end)
            {
                var o = new List<Node>();
                while (stream.Position < end)
                {
                    long stop = Size(), count = Size(); Size(); int n = r.ReadByte();
                    if (stop == 0) break;
                    var node = new Node { name = Encoding.ASCII.GetString(r.ReadBytes(n)) };
                    for (long i = 0; i < count; i++) node.values.Add(Value());
                    node.children = Nodes(stop); stream.Position = stop; o.Add(node);
                }
                return o;
            }
            return Nodes(file.Length);
        }

        static Dictionary<string, string> Bones()
        {
            var o = new Dictionary<string, string> { ["Hips"] = "hips", ["Spine"] = "spine", ["Spine1"] = "chest", ["Spine2"] = "upperChest", ["Neck"] = "neck", ["Head"] = "head" };
            foreach (var (a, b) in new[] { ("Left", "left"), ("Right", "right") })
            {
                foreach (var (k, v) in new[] { ("Shoulder", "Shoulder"), ("Arm", "UpperArm"), ("ForeArm", "LowerArm"), ("Hand", "Hand"), ("UpLeg", "UpperLeg"), ("Leg", "LowerLeg"), ("Foot", "Foot"), ("ToeBase", "Toes") }) o[a + k] = b + v;
                foreach (var (finger, name) in new[] { ("Thumb", "Thumb"), ("Index", "Index"), ("Middle", "Middle"), ("Ring", "Ring"), ("Pinky", "Little") })
                {
                    var parts = finger == "Thumb" ? new[] { "Metacarpal", "Proximal", "Distal" } : new[] { "Proximal", "Intermediate", "Distal" };
                    for (int i = 0; i < 3; i++) o[$"{a}Hand{finger}{i + 1}"] = b + name + parts[i];
                }
            }
            return o;
        }

        /// <summary>degrees about x, then y, then z</summary>
        static Q Euler(double[] e) => Q.About(new V3(0, 0, 1), e[2] * Math.PI / 180) * Q.About(new V3(0, 1, 0), e[1] * Math.PI / 180) * Q.About(new V3(1, 0, 0), e[0] * Math.PI / 180);

        public static (List<(string bone, float[] times, float[] values, Q parent, Q inverse)> rotations, (float[] times, float[] values, double height)? hips) Read(byte[] file)
        {
            string start = Encoding.ASCII.GetString(file, 0, Math.Min(file.Length, 11));
            if (start != "Kaydara FBX" && !start.StartsWith("; FBX")) throw new Exception("gvrm: neither a .vrma nor an .fbx");
            var top = start[0] == ';' ? ParseText(Encoding.UTF8.GetString(file)) : ParseBinary(file);
            var objects = new Dictionary<long, Node>(); foreach (var n in top.Find(n => n.name == "Objects").children) objects[n.Id(0)] = n;
            var links = top.Find(n => n.name == "Connections").children.Select(n => (from: n.Id(1), to: n.Id(2), what: n.Text(3))).ToList();
            static string Title(Node n) => Regex.Replace(n.Text(1).Split('\0')[0], @"^\w+::", ""); // "name\0\1Class", in text "Class::name"
            static double[] Property(Node n, string name)
            {
                var p = n.Child("Properties70")?.children.Find(c => c.Text(0) == name);
                return p == null ? new double[3] : new[] { (double)p.values[4], (double)p.values[5], (double)p.values[6] };
            }

            var stacks = objects.Where(o => o.Value.name == "AnimationStack").ToList();
            if (stacks.Count == 0) throw new Exception("gvrm: the .fbx has no animation");
            long stack = stacks.Where(o => Title(o.Value) == "mixamo.com").Concat(stacks).First().Key;
            var layers = links.Where(l => l.to == stack).Select(l => l.from).ToHashSet(); var moving = links.Where(l => layers.Contains(l.to)).Select(l => l.from).ToHashSet();

            var joints = objects.Where(o => o.Value.name == "Model" && o.Value.Text(2) == "LimbNode").ToDictionary(o => o.Key, o => o.Value);
            var parents = new Dictionary<long, long>(); foreach (var l in links) if (l.what == null && joints.ContainsKey(l.from) && joints.ContainsKey(l.to)) parents[l.from] = l.to;
            Q Before(long id) => Euler(Property(joints[id], "PreRotation"));
            Q Rest(long id) => Above(id) * Before(id) * Euler(Property(joints[id], "Lcl Rotation"));
            Q Above(long id) => parents.TryGetValue(id, out long p) ? Rest(p) : Q.Identity;

            // a joint's property over time: its three curves at the times of the longest
            (float[] times, double[][] keys)? Curves(long id, string what)
            {
                long node = links.Where(l => l.to == id && l.what == what && moving.Contains(l.from)).Select(l => l.from).FirstOrDefault();
                if (node == 0) return null;
                var still = Property(joints[id], what); var axes = new (double[] times, double[] values)?[3];
                foreach (var l in links) if (l.to == node && objects.TryGetValue(l.from, out var c)) axes[l.what[^1] - 'X'] = ((double[])c.Child("KeyTime").values[0], (double[])c.Child("KeyValueFloat").values[0]);
                var times = axes.Where(a => a != null).Select(a => a.Value.times).OrderByDescending(t => t.Length).FirstOrDefault();
                if (times == null) return null;
                double At(int k, double t)
                {
                    if (axes[k] is not { } c) return still[k];
                    int i = Array.BinarySearch(c.times, t); if (i >= 0) return c.values[i];
                    i = ~i; if (i == 0 || i == c.times.Length) return c.values[Math.Min(i, c.times.Length - 1)];
                    return c.values[i - 1] + (c.values[i] - c.values[i - 1]) * (t - c.times[i - 1]) / (c.times[i] - c.times[i - 1]);
                }
                return (times.Select(t => (float)(t / 46186158000)).ToArray(), times.Select(t => new[] { At(0, t), At(1, t), At(2, t) }).ToArray());
            }

            var bones = Bones(); var rotations = new List<(string, float[], float[], Q, Q)>(); (float[], float[], double)? hips = null;
            foreach (var (id, n) in joints)
            {
                if (!bones.TryGetValue(Regex.Replace(Title(n), @"^mixamorig\d*:?", ""), out string bone)) continue;
                Q before = Before(id);
                if (Curves(id, "Lcl Rotation") is { } turns)
                    rotations.Add((bone, turns.times, turns.keys.SelectMany(e => { Q q = before * Euler(e); return new[] { (float)q.x, (float)q.y, (float)q.z, (float)q.w }; }).ToArray(), Above(id), Rest(id).Inverse));
                if (bone == "hips" && Curves(id, "Lcl Translation") is { } moves) hips = (moves.times, moves.keys.SelectMany(p => p.Select(v => (float)v)).ToArray(), Property(n, "Lcl Translation")[1]);
            }
            if (rotations.Count == 0) throw new Exception("gvrm: the .fbx has no joints by Mixamo's names");
            return (rotations, hips);
        }
    }
}
