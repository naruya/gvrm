// Double precision: quaternions, vectors and affine matrices in glTF's right-handed coordinates.
using System;
using static System.Math;

namespace Gvrm
{
    public readonly struct V3
    {
        public readonly double x, y, z;
        public V3(double x, double y, double z) { this.x = x; this.y = y; this.z = z; }
        public static V3 operator +(V3 a, V3 b) => new(a.x + b.x, a.y + b.y, a.z + b.z);
        public static V3 operator -(V3 a, V3 b) => new(a.x - b.x, a.y - b.y, a.z - b.z);
        public static V3 operator *(V3 a, double s) => new(a.x * s, a.y * s, a.z * s);
        public static double Dot(V3 a, V3 b) => a.x * b.x + a.y * b.y + a.z * b.z;
        public double Length => Sqrt(Dot(this, this));
        public V3 Normalized => this * (1 / Length);
        public UnityEngine.Vector3 ToUnity() => new((float)x, (float)y, (float)z);
    }

    public readonly struct Q
    {
        public readonly double x, y, z, w;
        public Q(double x, double y, double z, double w) { this.x = x; this.y = y; this.z = z; this.w = w; }
        public static readonly Q Identity = new(0, 0, 0, 1);
        public static Q operator *(Q a, Q b) => new(
            a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y, a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
            a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w, a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z);
        public static V3 operator *(Q q, V3 v)
        {
            double a = 2 * (q.y * v.z - q.z * v.y), b = 2 * (q.z * v.x - q.x * v.z), c = 2 * (q.x * v.y - q.y * v.x);
            return new V3(v.x + q.w * a + q.y * c - q.z * b, v.y + q.w * b + q.z * a - q.x * c, v.z + q.w * c + q.x * b - q.y * a);
        }
        public Q Inverse => new(-x, -y, -z, w);
        public V3 Vector => new(x, y, z);
        public Q Normalized { get { double l = 1 / Sqrt(x * x + y * y + z * z + w * w); return new Q(x * l, y * l, z * l, w * l); } }
        public static Q About(V3 unitAxis, double angle) { var v = unitAxis * Sin(angle / 2); return new Q(v.x, v.y, v.z, Cos(angle / 2)); }
        /// <summary>the turn as axis x angle, the shorter way round</summary>
        public V3 ToRotationVector() { double s = w < 0 ? -1 : 1, v = Vector.Length; return Vector * (v > 1e-9 ? s * 2 * Atan2(v, s * w) / v : 0); }
        public static Q FromRotationVector(V3 v) { double a = v.Length; return a > 1e-9 ? About(v * (1 / a), a) : Identity; }
        public UnityEngine.Quaternion ToUnity() => new((float)x, (float)y, (float)z, (float)w);
    }

    /// <summary>an affine matrix: its columns X, Y, Z and the translation T</summary>
    public readonly struct M4
    {
        public readonly V3 X, Y, Z, T;
        public M4(V3 x, V3 y, V3 z, V3 t) { X = x; Y = y; Z = z; T = t; }
        public static readonly M4 Identity = new(new V3(1, 0, 0), new V3(0, 1, 0), new V3(0, 0, 1), default);
        public static M4 Compose(V3 t, Q q, V3 s) => new(q * new V3(s.x, 0, 0), q * new V3(0, s.y, 0), q * new V3(0, 0, s.z), t);
        /// <summary>from 16 column-major numbers</summary>
        public static M4 From(Func<int, double> m) => new(new V3(m(0), m(1), m(2)), new V3(m(4), m(5), m(6)), new V3(m(8), m(9), m(10)), new V3(m(12), m(13), m(14)));
        V3 Turn(V3 v) => X * v.x + Y * v.y + Z * v.z;
        public static V3 operator *(M4 m, V3 p) => m.Turn(p) + m.T;
        public static M4 operator *(M4 a, M4 b) => new(a.Turn(b.X), a.Turn(b.Y), a.Turn(b.Z), a * b.T);
        public V3 Scale => new(X.Length, Y.Length, Z.Length);
        public M4 Inverse
        {
            get
            {
                static V3 Cross(V3 a, V3 b) => new(a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x);
                V3 a = Cross(Y, Z), b = Cross(Z, X), c = Cross(X, Y); double d = 1 / V3.Dot(X, a);
                var m = new M4(new V3(a.x, b.x, c.x) * d, new V3(a.y, b.y, c.y) * d, new V3(a.z, b.z, c.z) * d, default);
                return new M4(m.X, m.Y, m.Z, m.Turn(T) * -1);
            }
        }
        public Q Rotation
        {
            get
            {
                V3 a = X.Normalized, b = Y.Normalized, c = Z.Normalized;
                if (a.x + b.y + c.z > 0) return new Q(b.z - c.y, c.x - a.z, a.y - b.x, 1 + a.x + b.y + c.z).Normalized;
                if (a.x > b.y && a.x > c.z) return new Q(1 + a.x - b.y - c.z, b.x + a.y, c.x + a.z, b.z - c.y).Normalized;
                if (b.y > c.z) return new Q(b.x + a.y, 1 + b.y - a.x - c.z, c.y + b.z, c.x - a.z).Normalized;
                return new Q(c.x + a.z, c.y + b.z, 1 + c.z - a.x - b.y, a.y - b.x).Normalized;
            }
        }
    }
}
