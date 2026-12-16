using System;
using System.IO;
using GaussianSplatting.Runtime;
using UnityEngine;

namespace Gvrm
{
    /// <summary>
    /// A .gvrm avatar standing on this object's origin, facing +Z; its splats are drawn (and skinned on the GPU) by
    /// UnityGaussianSplatting with patches/0001-gvrm.patch. Plays a .vrma or a Mixamo .fbx, or pose rig.file.skeleton and call Pose().
    /// </summary>
    [ExecuteAlways]
    public sealed class GvrmAvatar : MonoBehaviour
    {
        [Tooltip("a .gvrm file: absolute, or relative to StreamingAssets")]
        public string gvrmPath;
        [Tooltip("optional: a motion to play, a .vrma or a Mixamo .fbx, likewise")]
        public string motionPath;
        public bool playClip = true;
        public float clipTime;

        public GvrmRig rig { get; private set; }
        public MotionClip clip { get; private set; }
        public GaussianSplatRenderer splats { get; private set; }

        const string Space = "gvrm space"; // glTF's right-handed coordinates: x mirrored
        GraphicsBuffer skinSlots, skinWeights, skinBones;

        static byte[] ReadFile(string path) => File.ReadAllBytes(Path.Combine(Application.streamingAssetsPath, path));

        void OnEnable() { if (!string.IsNullOrEmpty(gvrmPath)) Load(); }
        void OnDisable() => Release();

        public void Load()
        {
            Release();
            rig = new GvrmRig(ReadFile(gvrmPath));
            clip = string.IsNullOrEmpty(motionPath) ? null : new MotionClip(ReadFile(motionPath));
            var file = rig.file; int count = file.skinJoints.Length;

            var weights = new Vector4[count];
            for (int i = 0; i < count; i++)
            {
                uint w = file.skinWeights[i];
                weights[i] = new Vector4(w & 255, w >> 8 & 255, w >> 16 & 255, w >> 24) / 255;
            }
            skinSlots = new GraphicsBuffer(GraphicsBuffer.Target.Structured, count, 4); skinSlots.SetData(file.skinJoints);
            skinWeights = new GraphicsBuffer(GraphicsBuffer.Target.Structured, count, 16); skinWeights.SetData(weights);
            skinBones = new GraphicsBuffer(GraphicsBuffer.Target.Structured, rig.dualQuaternions.Length, 16);

            Transform Child(string name, Transform parent)
            {
                var t = new GameObject(name) { hideFlags = HideFlags.DontSave }.transform;
                t.SetParent(parent, false); return t;
            }
            var space = Child(Space, transform); space.localScale = new Vector3(-1, 1, 1);
            var place = Child("splats", space); place.localPosition = file.placePosition.ToUnity(); place.localRotation = file.placeRotation.ToUnity();

            // the renderer reads its splats from a file
            string spz = Path.Combine(Application.temporaryCachePath, $"{Hash128.Compute(file.spz)}.spz");
            if (!File.Exists(spz)) File.WriteAllBytes(spz, file.spz);
            splats = place.gameObject.AddComponent<GaussianSplatRenderer>();
            splats.gvrmSkinSlots = skinSlots; splats.gvrmSkinWeights = skinWeights; splats.gvrmSkinBones = skinBones;
            splats.gvrmAntialiased = file.antialiased;
            splats.m_SourcePath = spz;
            splats.Reload();
            Pose();
        }

        void Release()
        {
            // found by name: a script reload loses the reference, not the object
            for (int i = transform.childCount - 1; i >= 0; i--)
            {
                var child = transform.GetChild(i).gameObject;
                if (child.name != Space) continue;
                if (Application.isPlaying) Destroy(child); else DestroyImmediate(child);
            }
            skinSlots?.Release(); skinWeights?.Release(); skinBones?.Release();
            skinSlots = skinWeights = skinBones = null; rig = null; clip = null; splats = null;
        }

        void Update()
        {
            if (rig == null || clip == null) return;
            if (playClip && Application.isPlaying) clipTime = (float)((clipTime + Time.deltaTime) % clip.duration);
            clip.Apply(rig.file.skeleton, clipTime);
            Pose();
        }

        /// <summary>the skeleton's normalized pose onto the splats</summary>
        public void Pose()
        {
            rig.Update();
            skinBones.SetData(rig.dualQuaternions);
        }

        /// <summary>a humanoid bone's position in the world, as of the last pose</summary>
        public Vector3 BonePosition(string bone) => splats.transform.parent.TransformPoint(rig.BonePosition(bone).ToUnity());
    }
}
