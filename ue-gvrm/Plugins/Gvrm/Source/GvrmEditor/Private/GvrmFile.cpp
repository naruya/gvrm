#include "GvrmFile.h"

#include "Serialization/JsonReader.h"
#include "Serialization/JsonSerializer.h"

namespace GvrmJson
{
	FObject Parse(const uint8* Text, int32 Length)
	{
		FObject Out;
		FJsonSerializer::Deserialize(TJsonReaderFactory<>::Create(FString(FUTF8ToTCHAR(reinterpret_cast<const ANSICHAR*>(Text), Length))), Out);
		return Out;
	}

	bool ParseGlb(const TArray<uint8>& Glb, FObject& Json, int32& Bin)
	{
		if (Glb.Num() < 20 || FMemory::Memcmp(Glb.GetData(), "glTF", 4) != 0) return false;
		int32 Length; FMemory::Memcpy(&Length, &Glb[12], 4);
		Json = Parse(&Glb[20], Length); Bin = 28 + Length;
		return Json.IsValid();
	}

	FVector Vector(const FObject& O, const TCHAR* Key, const FVector& Otherwise)
	{
		const TArray<TSharedPtr<FJsonValue>>* A;
		return O->TryGetArrayField(Key, A) ? FVector((*A)[0]->AsNumber(), (*A)[1]->AsNumber(), (*A)[2]->AsNumber()) : Otherwise;
	}

	FQuat Quaternion(const FObject& O, const TCHAR* Key)
	{
		const TArray<TSharedPtr<FJsonValue>>* A;
		return O->TryGetArrayField(Key, A) ? FQuat((*A)[0]->AsNumber(), (*A)[1]->AsNumber(), (*A)[2]->AsNumber(), (*A)[3]->AsNumber()).GetNormalized() : FQuat::Identity;
	}

	void Nodes(const FObject& Gltf, TArray<int32>& Parents, TArray<FTransform>& Locals)
	{
		const TArray<TSharedPtr<FJsonValue>>& List = Gltf->GetArrayField(TEXT("nodes"));
		Parents.Init(INDEX_NONE, List.Num());
		for (int32 i = 0; i < List.Num(); ++i)
		{
			const FObject Node = List[i]->AsObject(); const TArray<TSharedPtr<FJsonValue>>* Values;
			if (Node->TryGetArrayField(TEXT("children"), Values)) for (const auto& Child : *Values) Parents[int32(Child->AsNumber())] = i;
			if (Node->TryGetArrayField(TEXT("matrix"), Values))
			{
				FMatrix M; for (int32 k = 0; k < 16; ++k) M.M[k / 4][k % 4] = (*Values)[k]->AsNumber();
				Locals.Add(FTransform(M));
			}
			else Locals.Add(FTransform(Quaternion(Node, TEXT("rotation")), Vector(Node, TEXT("translation")), Vector(Node, TEXT("scale"), FVector::OneVector)));
		}
	}

	TArray<FTransform> World(const TArray<int32>& Parents, const TArray<FTransform>& Locals)
	{
		TArray<FTransform> Out = Locals;
		for (int32 i = 0; i < Out.Num(); ++i) for (int32 p = Parents[i]; p != INDEX_NONE; p = Parents[p]) Out[i] = Out[i] * Locals[p];
		return Out;
	}
}
using namespace GvrmJson;

bool FGvrmFile::Read(const TArray<uint8>& Bytes, FString& Error)
{
	FSource Source;
	if (!(Bytes.Num() > 4 && Bytes[0] == 'P' && Bytes[1] == 'K' ? ReadV2(Bytes, Source, Error) : ReadV3(Bytes, Source, Error))) return false;
	Finish(Source);
	return true;
}

bool FGvrmFile::ReadV3(const TArray<uint8>& Bytes, FSource& Out, FString& Error)
{
	FObject Json; int32 Bin;
	const FObject* Extensions; const FObject* Avatar; FString Version;
	if (!ParseGlb(Bytes, Json, Bin) || !Json->TryGetObjectField(TEXT("extensions"), Extensions) || !(*Extensions)->TryGetObjectField(TEXT("GVRM_avatar"), Avatar)) { Error = TEXT("not a .gvrm"); return false; }
	if (!(*Avatar)->TryGetStringField(TEXT("specVersion"), Version) || !Version.StartsWith(TEXT("3."))) { Error = TEXT("unsupported version ") + Version; return false; }
	auto At = [&Json](const TCHAR* List, int32 i) { return Json->GetArrayField(List)[i]->AsObject(); };
	auto Number = [](const FObject& O, const TCHAR* Key) { int32 N = 0; O->TryGetNumberField(Key, N); return N; };
	auto View = [&](int32 i) { const FObject V = At(TEXT("bufferViews"), i); return MakeArrayView(&Bytes[Bin + Number(V, TEXT("byteOffset"))], Number(V, TEXT("byteLength"))); };
	auto Accessor = [&](int32 i, auto& Into, int32 PerElement)
	{
		const FObject A = At(TEXT("accessors"), i);
		Into.SetNumUninitialized(Number(A, TEXT("count")) * PerElement);
		FMemory::Memcpy(Into.GetData(), View(Number(A, TEXT("bufferView"))).GetData() + Number(A, TEXT("byteOffset")), Into.Num() * Into.GetTypeSize());
	};

	const FObject Primitive = At(TEXT("meshes"), Number(*Avatar, TEXT("splatMesh")))->GetArrayField(TEXT("primitives"))[0]->AsObject();
	const FObject Attributes = Primitive->GetObjectField(TEXT("attributes")), Splat = Primitive->GetObjectField(TEXT("extensions"))->GetObjectField(TEXT("KHR_gaussian_splatting"));
	const FObject* Compressions; const FObject* Blob;
	if (!Splat->TryGetObjectField(TEXT("extensions"), Compressions) || !(*Compressions)->TryGetObjectField(TEXT("KHR_gaussian_splatting_compression_spz_2"), Blob)) { Error = TEXT("only SPZ-compressed splats are supported"); return false; }
	Spz = TArray<uint8>(View(Number(*Blob, TEXT("bufferView"))));
	Accessor(Number(Attributes, TEXT("JOINTS_0")), Rig.SkinJoints, 1);
	Accessor(Number(Attributes, TEXT("WEIGHTS_0")), Rig.SkinWeights, 1);
	Out.Place.SetRotation(FQuat(0, 1, 0, 0)); // SPZ stores RUB, glTF is LUF: half a turn about Y

	TArray<FTransform> Locals;
	Nodes(Json, Out.Parents, Locals);
	Out.Rest = World(Out.Parents, Locals);
	TMap<int32, FString> BoneOf;
	for (const auto& Bone : (*Extensions)->GetObjectField(TEXT("VRMC_vrm"))->GetObjectField(TEXT("humanoid"))->GetObjectField(TEXT("humanBones"))->Values)
	{
		const int32 Node = Number(Bone.Value->AsObject(), TEXT("node"));
		Out.Humanoid.Add(FString(*Bone.Key), Node); BoneOf.Add(Node, FString(*Bone.Key));
	}
	const FObject Skin = At(TEXT("skins"), 0);
	TArray<int32> JointNodes; TArray<FMatrix44f> Inverse;
	for (const auto& J : Skin->GetArrayField(TEXT("joints"))) JointNodes.Add(int32(J->AsNumber()));
	Accessor(Number(Skin, TEXT("inverseBindMatrices")), Inverse, 1);
	for (int32 j = 0; j < JointNodes.Num(); ++j)
	{
		const int32 Node = JointNodes[j]; const FString* Bone = BoneOf.Find(Node);
		const FTransform InverseBind{FMatrix(Inverse[j])};
		const FObject Json3 = At(TEXT("nodes"), Node);
		Out.Joints.Add({Bone ? *Bone : Json3->GetStringField(TEXT("name")), Bone ? Node : INDEX_NONE, InverseBind});
		if (Bone) continue;
		FGvrmHelper Helper;
		Helper.Joint = j; Helper.Parent = JointNodes.Find(Out.Parents[Node]); Helper.Pivot = InverseBind.Inverse().GetTranslation();
		const FObject* NodeExtensions; const FObject* Constraint;
		if (Json3->TryGetObjectField(TEXT("extensions"), NodeExtensions) && (*NodeExtensions)->TryGetObjectField(TEXT("GVRM_node_constraint"), Constraint))
			for (const auto& Value : (*Constraint)->GetArrayField(TEXT("constraints")))
			{
				const FObject C = Value->AsObject(); FGvrmSwing Swing;
				Swing.Source = JointNodes.Find(Number(C, TEXT("source"))); Swing.Weight = C->GetNumberField(TEXT("weight"));
				Swing.TwistAxis = Vector(C, TEXT("twistAxis")).GetSafeNormal(); Swing.SwingAxis = Vector(C, TEXT("swingAxis")).GetSafeNormal();
				Helper.Swings.Add(Swing);
			}
		Out.Helpers.Add(Helper);
	}
	// motions turn the hips in the avatar's upright frame: their rest rotation (how the person stood) goes to the root
	Out.Root.SetRotation(Out.Rest[Out.Humanoid[TEXT("hips")]].GetRotation());
	for (FTransform& Rest : Out.Rest) Rest = Rest * Out.Root.Inverse();
	return true;
}

// glTF's coordinates into UE's as VRM4U takes them, 100 (x, z, y): a reflection, under which a rotation's axis also flips
static FVector ToUE(const FVector& V) { return 100 * FVector(V.X, V.Z, V.Y); }
static FVector AxisToUE(const FVector& V) { return -FVector(V.X, V.Z, V.Y); }
static FTransform ToUE(const FTransform& T) { const FQuat Q = T.GetRotation(); return FTransform(FQuat(-Q.X, -Q.Z, -Q.Y, Q.W), ToUE(T.GetTranslation())); }

void FGvrmFile::Finish(const FSource& S)
{
	for (const FSource::FJoint& J : S.Joints)
	{
		FGvrmJoint Joint; Joint.Name = FName(*J.Name); Joint.bHelper = J.Node == INDEX_NONE; Joint.InverseBind = ToUE(J.InverseBind);
		Rig.Joints.Add(Joint);
	}
	Rig.Helpers = S.Helpers;
	for (FGvrmHelper& Helper : Rig.Helpers)
	{
		Helper.Pivot = ToUE(Helper.Pivot);
		for (FGvrmSwing& Swing : Helper.Swings) { Swing.TwistAxis = AxisToUE(Swing.TwistAxis); Swing.SwingAxis = AxisToUE(Swing.SwingAxis); }
	}
	Rig.SkeletonPlace = ToUE(S.Root);
	// StarLightGS imports a PLY's (x, y, z) as 100 (z, x, -y)
	auto Axis = [&S](const FVector& Stored) { return ToUE(S.Place.TransformVector(Stored)) / 100; };
	Rig.SplatsPlace = FTransform(Axis(FVector(0, 0, 1)), Axis(FVector(1, 0, 0)), Axis(FVector(0, -1, 0)), ToUE(S.Place.GetTranslation()));

	TArray<TPair<FString, int32>> Bones = S.Humanoid.Array();
	auto IndexOf = [&Bones](int32 Node) { return Bones.IndexOfByPredicate([Node](const TPair<FString, int32>& B) { return B.Value == Node; }); };
	auto ParentOf = [&](int32 Node) { int32 P = S.Parents[Node]; while (P != INDEX_NONE && IndexOf(P) == INDEX_NONE) P = S.Parents[P]; return P; };
	FString Nodes, Humanoid; int32 Hips = 0;
	for (int32 i = 0; i < Bones.Num(); ++i)
	{
		const int32 Node = Bones[i].Value, Parent = ParentOf(Node);
		const FTransform Local = Parent == INDEX_NONE ? S.Rest[Node] : S.Rest[Node].GetRelativeTransform(S.Rest[Parent]);
		const FVector T = Local.GetTranslation(); const FQuat R = Local.GetRotation();
		FString Children;
		for (int32 c = 0; c < Bones.Num(); ++c) if (ParentOf(Bones[c].Value) == Node) Children += FString::Printf(TEXT("%s%d"), Children.IsEmpty() ? TEXT("") : TEXT(","), c);
		const TCHAR* Comma = i ? TEXT(",") : TEXT("");
		Nodes += FString::Printf(TEXT("%s{\"name\":\"%s\",\"translation\":[%.9g,%.9g,%.9g],\"rotation\":[%.9g,%.9g,%.9g,%.9g]%s}"), Comma, *Bones[i].Key, T.X, T.Y, T.Z, R.X, R.Y, R.Z, R.W,
			Children.IsEmpty() ? TEXT("") : *FString::Printf(TEXT(",\"children\":[%s]"), *Children));
		Humanoid += FString::Printf(TEXT("%s\"%s\":{\"node\":%d}"), Comma, *Bones[i].Key, i);
		if (Parent == INDEX_NONE) Hips = i;
	}
	FString Json = FString::Printf(TEXT("{\"asset\":{\"version\":\"2.0\"},\"scene\":0,\"scenes\":[{\"nodes\":[%d]}],\"nodes\":[%s],\"extensionsUsed\":[\"VRMC_vrm\"],\"extensions\":{\"VRMC_vrm\":{\"specVersion\":\"1.0\","
		"\"meta\":{\"name\":\"gvrm\",\"authors\":[\"gvrm\"],\"licenseUrl\":\"https://vrm.dev/licenses/1.0/\"},\"humanoid\":{\"humanBones\":{%s}}}}}"), Hips, *Nodes, *Humanoid);
	while (Json.Len() % 4) Json += TEXT(" ");
	const FTCHARToUTF8 Text(*Json);
	const uint32 Header[] = {0x46546c67, 2, uint32(20 + Text.Length()), uint32(Text.Length()), 0x4e4f534a};
	Vrm.Append(reinterpret_cast<const uint8*>(Header), sizeof(Header));
	Vrm.Append(reinterpret_cast<const uint8*>(Text.Get()), Text.Length());
}
