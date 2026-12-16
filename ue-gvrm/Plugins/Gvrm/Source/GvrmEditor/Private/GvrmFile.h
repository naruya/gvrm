#pragma once

#include "CoreMinimal.h"
#include "GvrmAvatarAsset.h"
#include "Dom/JsonObject.h"

/** A .gvrm read for the importer: the rig in UE's coordinates, the splats and the skeleton as files other importers take */
struct FGvrmFile
{
	FGvrmRig Rig;
	TArray<uint8> Spz;
	/** the humanoid alone, as a VRM 1.0 whose nodes have the VRM bones' names */
	TArray<uint8> Vrm;

	bool Read(const TArray<uint8>& Bytes, FString& Error);

private:
	/** what a file says, in glTF's coordinates (metres, +Y up, facing +Z) */
	struct FSource
	{
		TMap<FString, int32> Humanoid;  // VRM 1.0 bone name -> node
		TArray<int32> Parents;
		TArray<FTransform> Rest;        // the nodes at rest, in the skeleton's own frame
		FTransform Root, Place;         // the skeleton's frame and the stored splats' in the avatar's (rigid)
		struct FJoint { FString Name; int32 Node; FTransform InverseBind; };
		TArray<FJoint> Joints;
		TArray<FGvrmHelper> Helpers;
	};
	bool ReadV3(const TArray<uint8>& Bytes, FSource& Out, FString& Error);
	bool ReadV2(const TArray<uint8>& Bytes, FSource& Out, FString& Error);
	void Finish(const FSource& Source);
};

namespace GvrmJson
{
	using FObject = TSharedPtr<FJsonObject>;
	FObject Parse(const uint8* Text, int32 Length);
	bool ParseGlb(const TArray<uint8>& Glb, FObject& Json, int32& Bin);
	FVector Vector(const FObject& O, const TCHAR* Key, const FVector& Otherwise = FVector::ZeroVector);
	FQuat Quaternion(const FObject& O, const TCHAR* Key);
	void Nodes(const FObject& Gltf, TArray<int32>& Parents, TArray<FTransform>& Locals);
	TArray<FTransform> World(const TArray<int32>& Parents, const TArray<FTransform>& Locals);
}

/**
 * Niantic's SPZ (the gzip form, versions 2 and 3) as a 3DGS PLY, in the coordinates it is stored in. Its SH of degree 1 and up,
 * which StarLightGS does not import, go to HighOrder: per splat a PLY's f_rest_0 .. 44.
 */
bool GvrmSpzToPly(const TArray<uint8>& Spz, const FString& Path, TArray<float>& HighOrder, FString& Error);

/** A Mixamo FBX as a .vrma, which VRM4U takes */
bool GvrmMixamoToVrma(const TArray<uint8>& Fbx, TArray<uint8>& Vrma, FString& Error);
