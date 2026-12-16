using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Text;

namespace Gvrm
{
    /// <summary>A parsed JSON value, read by key or index; a missing one is null-like (Exists is false)</summary>
    public readonly struct Json
    {
        readonly object value; // Dictionary<string, object>, List<object>, string, double, bool or null
        Json(object v) { value = v; }
        public bool Exists => value != null;
        public Json this[string key] => new(value is Dictionary<string, object> d && d.TryGetValue(key, out var v) ? v : null);
        public Json this[int i] => new(value is List<object> l && i < l.Count ? l[i] : null);
        public IEnumerable<Json> Items => value is List<object> l ? l.Select(v => new Json(v)) : Enumerable.Empty<Json>();
        public IEnumerable<(string key, Json value)> Fields => value is Dictionary<string, object> d ? d.Select(p => (p.Key, new Json(p.Value))) : Enumerable.Empty<(string, Json)>();
        public string Text => value as string;
        public double Number(double otherwise = 0) => value is double d ? d : otherwise;
        public int Int(int otherwise = 0) => value is double d ? (int)d : otherwise;
        public V3 V3(V3 otherwise = default) { var t = this; return Exists ? new V3(t[0].Number(), t[1].Number(), t[2].Number()) : otherwise; }
        public Q Q() { var t = this; return Exists ? new Q(t[0].Number(), t[1].Number(), t[2].Number(), t[3].Number()) : Gvrm.Q.Identity; }

        public static Json Parse(string s) { int i = 0; return new Json(Read(s, ref i)); }

        static char Next(string s, ref int i) { while (char.IsWhiteSpace(s[i])) i++; return s[i]; }

        static object Read(string s, ref int i)
        {
            switch (Next(s, ref i))
            {
                case '{':
                    var d = new Dictionary<string, object>(); i++;
                    while (Next(s, ref i) != '}') { if (s[i] == ',') { i++; Next(s, ref i); } var k = ReadText(s, ref i); Next(s, ref i); i++; d[k] = Read(s, ref i); }
                    i++; return d;
                case '[':
                    var l = new List<object>(); i++;
                    while (Next(s, ref i) != ']') { if (s[i] == ',') i++; l.Add(Read(s, ref i)); }
                    i++; return l;
                case '"': return ReadText(s, ref i);
                case 't': i += 4; return true;
                case 'f': i += 5; return false;
                case 'n': i += 4; return null;
                default:
                    int from = i; while (i < s.Length && "+-.0123456789eE".IndexOf(s[i]) >= 0) i++;
                    return double.Parse(s.Substring(from, i - from), CultureInfo.InvariantCulture);
            }
        }

        static string ReadText(string s, ref int i)
        {
            var b = new StringBuilder();
            while (s[++i] != '"')
            {
                if (s[i] != '\\') { b.Append(s[i]); continue; }
                char c = s[++i];
                if (c == 'u') { b.Append((char)Convert.ToInt32(s.Substring(i + 1, 4), 16)); i += 4; }
                else b.Append(c switch { 'n' => '\n', 't' => '\t', 'r' => '\r', 'b' => '\b', 'f' => '\f', _ => c });
            }
            i++; return b.ToString();
        }
    }
}
