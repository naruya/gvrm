// Version 2 files (a zip, 2026-10 to 2026-12): SPEC.md, "Reading older files". Helper bones of the kinds version 3 has no
// words for follow their parent.
#include "GvrmFile.h"

#include "Misc/Compression.h"

using namespace GvrmJson;

static bool ReadZipEntry(const TArray<uint8>& Zip, const FString& Name, TArray<uint8>& Out)
{
	auto U16 = [&Zip](int64 o) { return uint32(Zip[o]) | uint32(Zip[o + 1]) << 8; };
	auto U32 = [&U16](int64 o) { return U16(o) | U16(o + 2) << 16; };
	int64 End = Zip.Num() - 22;
	while (End >= 0 && U32(End) != 0x06054b50) --End;
	if (End < 0) return false;
	int64 P = U32(End + 16);
	for (uint32 e = U16(End + 10); e > 0; --e)
	{
		const uint32 Method = U16(P + 10), Packed = U32(P + 20), Size = U32(P + 24), NameLength = U16(P + 28), Local = U32(P + 42);
		if (FString(FUTF8ToTCHAR(reinterpret_cast<const ANSICHAR*>(&Zip[P + 46]), NameLength)) == Name)
		{
			const uint8* Data = &Zip[Local + 30 + U16(Local + 26) + U16(Local + 28)];
			if (Method == 0) { Out = TArray<uint8>(Data, Size); return true; }
			Out.SetNumUninitialized(Size);
			return FCompression::UncompressMemory(NAME_Zlib, Out.GetData(), Size, Data, Packed, COMPRESS_NoFlags, uintptr_t(int32(-15))); // raw deflate
		}
		P += 46 + NameLength + U16(P + 30) + U16(P + 32);
	}
	return false;
}

bool FGvrmFile::ReadV2(const TArray<uint8>& Bytes, FSource& Out, FString& Error)
{
	TArray<uint8> Entry, Glb, Rows; FObject Manifest, Json; int32 Bin;
	if (ReadZipEntry(Bytes, TEXT("manifest.json"), Entry)) Manifest = Parse(Entry.GetData(), Entry.Num());
	if (!Manifest || !ReadZipEntry(Bytes, TEXT("skeleton.vrm"), Glb) || !ParseGlb(Glb, Json, Bin) || !ReadZipEntry(Bytes, TEXT("splats.spz"), Spz)
		|| !(ReadZipEntry(Bytes, TEXT("skin.bin"), Rows) || ReadZipEntry(Bytes, TEXT("rig.bin"), Rows))) { Error = TEXT("not a .gvrm of version 2 or 3"); return false; }
	for (int32 i = 0; i + 8 <= Rows.Num(); i += 8)
	{
		uint32 Row[2]; FMemory::Memcpy(Row, &Rows[i], 8);
		Rig.SkinJoints.Add(Row[0]); Rig.SkinWeights.Add(Row[1] ? Row[1] : 255);
	}

	TArray<FTransform> Locals;
	Nodes(Json, Out.Parents, Locals);
	const FObject Extensions = Json->GetObjectField(TEXT("extensions")); const FObject* V1;
	const bool bVrm1 = Extensions->TryGetObjectField(TEXT("VRMC_vrm"), V1);
	if (bVrm1) for (const auto& Bone : (*V1)->GetObjectField(TEXT("humanoid"))->GetObjectField(TEXT("humanBones"))->Values) Out.Humanoid.Add(FString(*Bone.Key), Bone.Value->AsObject()->GetIntegerField(TEXT("node")));
	else for (const auto& Value : Extensions->GetObjectField(TEXT("VRM"))->GetObjectField(TEXT("humanoid"))->GetArrayField(TEXT("humanBones")))
	{
		FString Name = Value->AsObject()->GetStringField(TEXT("bone"));
		if (!Name.ReplaceInline(TEXT("ThumbProximal"), TEXT("ThumbMetacarpal"))) Name.ReplaceInline(TEXT("ThumbIntermediate"), TEXT("ThumbProximal"));
		Out.Humanoid.Add(Name, Value->AsObject()->GetIntegerField(TEXT("node")));
	}

	// the shape is in the operations' offsets, the bind pose in their rotations (of three-vrm's normalized bones)
	const FObject Vrm2 = Manifest->GetObjectField(TEXT("vrm"));
	auto Xyz = [](const FObject& O) { return FVector(O->GetNumberField(TEXT("x")), O->GetNumberField(TEXT("y")), O->GetNumberField(TEXT("z"))); };
	const TArray<FTransform> Upright = World(Out.Parents, Locals);
	TArray<FTransform> BindLocals = Locals;
	for (const auto& Value : Vrm2->GetArrayField(TEXT("boneOperations")))
	{
		const FObject Operation = Value->AsObject(), *Field; const FString Name = Operation->GetStringField(TEXT("boneName")); const int32* Node = Out.Humanoid.Find(Name);
		if (!Node) continue;
		if (Name != TEXT("hips") && Operation->TryGetObjectField(TEXT("position"), Field)) { Locals[*Node].AddToTranslation(Xyz(*Field)); BindLocals[*Node].AddToTranslation(Xyz(*Field)); }
		if (!Operation->TryGetObjectField(TEXT("rotation"), Field)) continue;
		const FVector E = Xyz(*Field) * (UE_DOUBLE_PI / 180);
		const FQuat N = FQuat(FVector(1, 0, 0), E.X) * FQuat(FVector(0, 1, 0), E.Y) * FQuat(FVector(0, 0, 1), E.Z);
		const FQuat P = Out.Parents[*Node] == INDEX_NONE ? FQuat::Identity : Upright[Out.Parents[*Node]].GetRotation();
		BindLocals[*Node].SetRotation(P.Inverse() * N * P * Locals[*Node].GetRotation());
	}
	// the skeleton's frame made VRM 1.0's, in metres: a VRM 0.x faces -Z; the scene has a scale
	const double Scale = Vrm2->GetNumberField(TEXT("scale"));
	const FTransform Scene(Quaternion(Vrm2, TEXT("quaternion")), Vector(Vrm2, TEXT("position")), FVector(Scale)), Frame(bVrm1 ? FQuat::Identity : FQuat(0, 1, 0, 0), FVector::ZeroVector, FVector(Scale));
	Out.Rest = World(Out.Parents, Locals);
	for (FTransform& Rest : Out.Rest) Rest = Frame.Inverse() * Rest * Frame;
	Out.Root = Frame.Inverse() * Scene;
	const FObject Place = Manifest->GetObjectField(TEXT("splats"))->GetObjectField(TEXT("transform"));
	Out.Place = FTransform(Quaternion(Place, TEXT("quaternion")), Vector(Place, TEXT("position")));

	const TArray<FTransform> Bind = World(Out.Parents, BindLocals);
	TArray<FString> Names;
	const FObject* Skin; if (!Manifest->TryGetObjectField(TEXT("skin"), Skin)) Skin = &Manifest->GetObjectField(TEXT("rig"));
	for (const auto& Name : (*Skin)->GetArrayField(TEXT("bones"))) Names.Add(Name->AsString());
	const TArray<TSharedPtr<FJsonValue>>* Helpers; const bool bHelpers = Manifest->TryGetArrayField(TEXT("helpers"), Helpers);
	if (bHelpers) for (const auto& Helper : *Helpers) Names.AddUnique(Helper->AsObject()->GetStringField(TEXT("name")));
	for (const FString& Name : Names)
	{
		const int32* Node = Out.Humanoid.Find(Name);
		Out.Joints.Add({Name, Node ? *Node : INDEX_NONE, Node ? (Bind[*Node] * Scene).Inverse() * Frame : FTransform::Identity});
	}
	if (bHelpers) for (const auto& Value : *Helpers)
	{
		const FObject H = Value->AsObject(), *Other; FGvrmHelper Helper;
		Helper.Joint = Names.Find(H->GetStringField(TEXT("name"))); Helper.Parent = Names.Find(H->GetStringField(TEXT("parent")));
		Helper.Pivot = Out.Place.TransformPosition(Vector(H, TEXT("joint")));
		TArray<FObject> Terms; const TArray<TSharedPtr<FJsonValue>>* More;
		if (H->HasField(TEXT("swing")) && !H->HasField(TEXT("mean")) && !H->HasField(TEXT("fbMean")) && !H->HasField(TEXT("angleShare")))
		{
			Terms.Add(H);
			if (H->TryGetArrayField(TEXT("more"), More)) for (const auto& Term : *More) Terms.Add(Term->AsObject());
			for (const TCHAR* Key : {TEXT("second"), TEXT("third")}) if (H->TryGetObjectField(Key, Other)) Terms.Add(*Other);
		}
		for (const FObject& Term : Terms)
		{
			FGvrmSwing Swing;
			Swing.Source = Names.Find((Term->HasField(TEXT("driver")) ? Term : H)->GetStringField(TEXT("driver"))); Swing.Weight = Term->GetNumberField(TEXT("share"));
			Swing.TwistAxis = Out.Place.TransformVector(Vector(Term->HasField(TEXT("swing")) ? Term : H, TEXT("swing"))).GetSafeNormal();
			Swing.SwingAxis = Out.Place.TransformVector(Vector(Term, TEXT("axis"))).GetSafeNormal();
			Helper.Swings.Add(Swing);
		}
		Out.Helpers.Add(Helper);
	}
	return true;
}
