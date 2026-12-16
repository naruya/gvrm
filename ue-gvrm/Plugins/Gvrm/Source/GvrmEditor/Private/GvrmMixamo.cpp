#include "GvrmFile.h"

#include "Algo/BinarySearch.h"
#include "Misc/Compression.h"

// A Mixamo FBX (text or binary) as a .vrma: its joints by Mixamo's names, its rest the T-pose it was exported in.
namespace
{
	struct FNode
	{
		struct FValue { double Number = 0; FString Text; TArray<double> Array; };
		FString Name; TArray<FValue> Values; TArray<TSharedPtr<FNode>> Children;

		int64 Id(int32 i) const { return Values.IsValidIndex(i) ? int64(Values[i].Number) : 0; }
		FString Text(int32 i) const { return Values.IsValidIndex(i) ? Values[i].Text : FString(); }
		const FNode* Child(const TCHAR* Wanted) const { for (const auto& C : Children) if (C->Name == Wanted) return C.Get(); return nullptr; }
		/** in a text file "Class::name" */
		FString Title() const { const FString T = Text(1); const int32 At = T.Find(TEXT("::")); return At == INDEX_NONE ? T : T.Mid(At + 2); }
		FVector Property(const TCHAR* Wanted) const
		{
			if (const FNode* All = Child(TEXT("Properties70"))) for (const auto& P : All->Children)
				if (P->Text(0) == Wanted && P->Values.Num() > 6) return FVector(P->Values[4].Number, P->Values[5].Number, P->Values[6].Number);
			return FVector::ZeroVector;
		}
	};

	/** up to a \0: a binary file's names are "name\0\1Class" */
	FString Utf8(const uint8* At, int32 Length)
	{
		const ANSICHAR* Text = reinterpret_cast<const ANSICHAR*>(At);
		return FString(FUTF8ToTCHAR(Text, FCStringAnsi::Strnlen(Text, Length)));
	}

	TSharedPtr<FNode> ParseText(const TArray<uint8>& File)
	{
		TArray<TSharedPtr<FNode>> Open = {MakeShared<FNode>()}; TSharedPtr<FNode> Last;
		const ANSICHAR* At = reinterpret_cast<const ANSICHAR*>(File.GetData()); const ANSICHAR* const End = At + File.Num();
		for (const ANSICHAR* Stop = At; At < End; At = Stop + 1)
		{
			for (Stop = At; Stop < End && *Stop != '\n'; ++Stop) {}
			const ANSICHAR* A = At; const ANSICHAR* B = Stop;
			while (A < B && FCharAnsi::IsWhitespace(*A)) ++A;
			while (B > A && FCharAnsi::IsWhitespace(B[-1])) --B;
			if (A == B || *A == ';') continue;
			if (*A == '}')
			{
				if (Open.Num() < 2) break;
				const TSharedPtr<FNode> Node = Open.Pop();
				if (Node->Children.Num() && Node->Children[0]->Name == TEXT("a")) // an array: "*3 { a: 1,2,3 }"
				{
					FNode::FValue Array; for (const auto& V : Node->Children[0]->Values) Array.Array.Add(V.Number);
					Node->Values = {Array};
				}
				continue;
			}
			const ANSICHAR* C = A; while (C < B && (FCharAnsi::IsAlnum(*C) || *C == '_')) ++C;
			const bool bNamed = C > A && C < B && *C == ':'; // without a name: more of the array above
			if (bNamed)
			{
				Last = MakeShared<FNode>(); Last->Name = Utf8(reinterpret_cast<const uint8*>(A), C - A); Open.Last()->Children.Add(Last);
				A = C + 1;
			}
			if (!Last) continue;
			while (A < B)
			{
				if (FCharAnsi::IsWhitespace(*A) || *A == ',' || *A == '{') { ++A; continue; }
				const bool bQuoted = *A == '"'; const ANSICHAR* W = A += bQuoted;
				while (W < B && (bQuoted ? *W != '"' : !FCharAnsi::IsWhitespace(*W) && *W != ',' && *W != '{')) ++W;
				FNode::FValue& V = Last->Values.AddDefaulted_GetRef();
				if (!bQuoted && (FCharAnsi::IsDigit(*A) || *A == '-')) V.Number = FCStringAnsi::Atod(A);
				else V.Text = Utf8(reinterpret_cast<const uint8*>(A), W - A);
				A = W + bQuoted;
			}
			if (bNamed && B[-1] == '{') Open.Add(Last);
		}
		return Open[0];
	}

	struct FBinary
	{
		const TArray<uint8>& File; int64 At = 27; bool bWide = false, bFailed = false;

		template <class T> static T Get(const uint8* P) { T V; FMemory::Memcpy(&V, P, sizeof(T)); return V; }
		template <class T> T Read() { if (At + int64(sizeof(T)) > File.Num()) { bFailed = true; return T(0); } At += sizeof(T); return Get<T>(&File[At - sizeof(T)]); }
		int64 Size() { return bWide ? Read<int64>() : Read<uint32>(); }
		static int32 Width(TCHAR Type) { return Type == 'D' || Type == 'L' ? 8 : Type == 'F' || Type == 'I' ? 4 : Type == 'Y' ? 2 : 1; }
		static double Number(const uint8* P, TCHAR Type)
		{
			switch (Type) { case 'D': return Get<double>(P); case 'L': return double(Get<int64>(P)); case 'F': return Get<float>(P); case 'I': return Get<int32>(P); case 'Y': return Get<int16>(P); default: return *P; }
		}
		bool Has(int64 Bytes) { if (Bytes < 0 || At + Bytes > File.Num()) bFailed = true; return !bFailed; }

		FNode::FValue Value()
		{
			FNode::FValue V; const TCHAR Type = Read<uint8>();
			if (Type == 'S' || Type == 'R')
			{
				const int64 n = Read<uint32>(); if (!Has(n)) return V;
				if (Type == 'S' && n) V.Text = Utf8(&File[At], n);
				At += n;
			}
			else if (FChar::IsUpper(Type)) { if (Has(Width(Type))) { V.Number = Number(&File[At], Type); At += Width(Type); } }
			else
			{
				const int64 n = Read<uint32>(); const bool bPacked = Read<uint32>() != 0; const int64 Stored = Read<uint32>(); const TCHAR Kind = FChar::ToUpper(Type);
				if (!Has(Stored) || !n || n > MAX_int32 / 8) return V;
				TArray<uint8> Data; Data.SetNumUninitialized(n * Width(Kind));
				if (bPacked) bFailed |= !FCompression::UncompressMemory(NAME_Zlib, Data.GetData(), Data.Num(), &File[At], Stored);
				else if (Stored == Data.Num()) FMemory::Memcpy(Data.GetData(), &File[At], Stored);
				else bFailed = true;
				At += Stored;
				if (!bFailed) for (int64 i = 0; i < n; ++i) V.Array.Add(Number(&Data[i * Width(Kind)], Kind));
			}
			return V;
		}

		void Nodes(int64 End, FNode& Into)
		{
			while (At < End && !bFailed)
			{
				const int64 Stop = Size(), Count = Size(); Size(); const int32 n = Read<uint8>();
				if (!Stop || !Has(n)) break;
				TSharedPtr<FNode> Node = MakeShared<FNode>(); Node->Name = Utf8(File.GetData() + At, n); At += n;
				for (int64 i = 0; i < Count && !bFailed; ++i) Node->Values.Add(Value());
				Nodes(Stop, *Node); At = Stop; Into.Children.Add(Node);
			}
		}
	};

	TMap<FString, FString> MixamoBones()
	{
		TMap<FString, FString> Out = {{TEXT("Hips"), TEXT("hips")}, {TEXT("Spine"), TEXT("spine")}, {TEXT("Spine1"), TEXT("chest")}, {TEXT("Spine2"), TEXT("upperChest")}, {TEXT("Neck"), TEXT("neck")}, {TEXT("Head"), TEXT("head")}};
		const TCHAR* Sides[][2] = {{TEXT("Left"), TEXT("left")}, {TEXT("Right"), TEXT("right")}};
		const TCHAR* Limbs[][2] = {{TEXT("Shoulder"), TEXT("Shoulder")}, {TEXT("Arm"), TEXT("UpperArm")}, {TEXT("ForeArm"), TEXT("LowerArm")}, {TEXT("Hand"), TEXT("Hand")}, {TEXT("UpLeg"), TEXT("UpperLeg")}, {TEXT("Leg"), TEXT("LowerLeg")}, {TEXT("Foot"), TEXT("Foot")}, {TEXT("ToeBase"), TEXT("Toes")}};
		const TCHAR* Fingers[][2] = {{TEXT("Thumb"), TEXT("Thumb")}, {TEXT("Index"), TEXT("Index")}, {TEXT("Middle"), TEXT("Middle")}, {TEXT("Ring"), TEXT("Ring")}, {TEXT("Pinky"), TEXT("Little")}};
		const TCHAR* Parts[][3] = {{TEXT("Metacarpal"), TEXT("Proximal"), TEXT("Distal")}, {TEXT("Proximal"), TEXT("Intermediate"), TEXT("Distal")}};
		for (const auto& Side : Sides)
		{
			for (const auto& Limb : Limbs) Out.Add(FString(Side[0]) + Limb[0], FString(Side[1]) + Limb[1]);
			for (int32 f = 0; f < 5; ++f) for (int32 i = 0; i < 3; ++i) Out.Add(FString::Printf(TEXT("%sHand%s%d"), Side[0], Fingers[f][0], i + 1), FString(Side[1]) + Fingers[f][1] + Parts[f > 0][i]);
		}
		return Out;
	}

	/** degrees about x, then y, then z */
	FQuat Euler(const FVector& E)
	{
		const FVector R = FMath::DegreesToRadians(E);
		return FQuat(FVector::ZAxisVector, R.Z) * FQuat(FVector::YAxisVector, R.Y) * FQuat(FVector::XAxisVector, R.X);
	}
}

bool GvrmMixamoToVrma(const TArray<uint8>& Fbx, TArray<uint8>& Vrma, FString& Error)
{
	const bool bText = Fbx.Num() > 27 && FMemory::Memcmp(Fbx.GetData(), "; FBX", 5) == 0;
	if (!bText && (Fbx.Num() < 28 || FMemory::Memcmp(Fbx.GetData(), "Kaydara FBX", 11) != 0)) { Error = TEXT("neither a .vrma nor an .fbx"); return false; }
	TSharedPtr<FNode> Top = MakeShared<FNode>();
	if (bText) Top = ParseText(Fbx);
	else { FBinary Binary{Fbx}; Binary.bWide = FBinary::Get<uint32>(&Fbx[23]) >= 7500; Binary.Nodes(Fbx.Num(), *Top); }
	const FNode* Objects = Top->Child(TEXT("Objects")); const FNode* Connections = Top->Child(TEXT("Connections"));
	if (!Objects || !Connections) { Error = TEXT("the .fbx cannot be read"); return false; }

	struct FLink { int64 From, To; FString What; };
	TMap<int64, const FNode*> ById; TArray<FLink> Links; int64 Stack = 0; bool bMixamo = false;
	for (const auto& N : Objects->Children)
	{
		ById.Add(N->Id(0), N.Get());
		if (N->Name == TEXT("AnimationStack") && (!Stack || (!bMixamo && N->Title() == TEXT("mixamo.com")))) { Stack = N->Id(0); bMixamo = N->Title() == TEXT("mixamo.com"); }
	}
	if (!Stack) { Error = TEXT("the .fbx has no animation"); return false; }
	for (const auto& N : Connections->Children) Links.Add({N->Id(1), N->Id(2), N->Text(3)});
	TSet<int64> Layers, Moving; TMap<int64, int64> Parents;
	for (const FLink& L : Links) if (L.To == Stack) Layers.Add(L.From);
	const auto IsJoint = [&](int64 Id) { const FNode* const* N = ById.Find(Id); return N && (*N)->Name == TEXT("Model") && (*N)->Text(2) == TEXT("LimbNode"); };
	for (const FLink& L : Links)
	{
		if (Layers.Contains(L.To)) Moving.Add(L.From);
		if (L.What.IsEmpty() && IsJoint(L.From) && IsJoint(L.To)) Parents.Add(L.From, L.To);
	}
	const auto Local = [&](int64 Id) { const FNode* N = ById[Id]; return FTransform(Euler(N->Property(TEXT("PreRotation"))) * Euler(N->Property(TEXT("Lcl Rotation"))), N->Property(TEXT("Lcl Translation"))); };
	const auto Rest = [&](int64 Id) { FTransform T = FTransform::Identity; for (; Id; Id = Parents.FindRef(Id)) T = T * Local(Id); return T; };

	// a joint's property over time: its three curves at the times of the longest
	const auto Curves = [&](int64 Id, const TCHAR* What, TArray<float>& Times, TArray<FVector>& Keys)
	{
		const FLink* Link = Links.FindByPredicate([&](const FLink& L) { return L.To == Id && L.What == What && Moving.Contains(L.From); });
		if (!Link) return false;
		const FVector Still = ById[Id]->Property(What); const TArray<double>* T[3] = {}; const TArray<double>* V[3] = {}; const TArray<double>* Longest = nullptr;
		for (const FLink& L : Links) if (L.To == Link->From && L.What.StartsWith(TEXT("d|")) && ById.Contains(L.From))
		{
			const int32 k = L.What[2] - 'X'; const FNode* Time = ById[L.From]->Child(TEXT("KeyTime")); const FNode* Value = ById[L.From]->Child(TEXT("KeyValueFloat"));
			if (k < 0 || k > 2 || !Time || !Value || !Time->Values.Num() || !Value->Values.Num() || !Time->Values[0].Array.Num() || Time->Values[0].Array.Num() != Value->Values[0].Array.Num()) continue;
			T[k] = &Time->Values[0].Array; V[k] = &Value->Values[0].Array;
			if (!Longest || T[k]->Num() > Longest->Num()) Longest = T[k];
		}
		if (!Longest) return false;
		for (const double At : *Longest)
		{
			FVector Key = Still;
			for (int32 k = 0; k < 3; ++k) if (T[k])
			{
				const int32 i = Algo::LowerBound(*T[k], At), Last = T[k]->Num() - 1;
				Key[k] = i == 0 || i > Last ? (*V[k])[FMath::Min(i, Last)] : FMath::Lerp((*V[k])[i - 1], (*V[k])[i], (At - (*T[k])[i - 1]) / ((*T[k])[i] - (*T[k])[i - 1]));
			}
			Times.Add(At / 46186158000.0); Keys.Add(Key);
		}
		return true;
	};

	// the humanoid's nodes, without rotations at rest: the tracks are three-vrm's normalized ones
	const TMap<FString, FString> Names = MixamoBones();
	TArray<int64> Bones; TArray<FString> BoneNames;
	for (const auto& N : Objects->Children) if (IsJoint(N->Id(0)))
	{
		FString Name = N->Title();
		if (Name.RemoveFromStart(TEXT("mixamorig"))) { while (Name.Len() && FChar::IsDigit(Name[0])) Name.RightChopInline(1); Name.RemoveFromStart(TEXT(":")); }
		if (const FString* Bone = Names.Find(Name)) { Bones.Add(N->Id(0)); BoneNames.Add(*Bone); }
	}
	const auto Parent = [&](int32 i) { int64 p = Parents.FindRef(Bones[i]); while (p && !Bones.Contains(p)) p = Parents.FindRef(p); return p ? Bones.Find(p) : INDEX_NONE; };
	TArray<uint8> Bin; TArray<FString> Nodes, Humans, Views, Accessors, Channels, Samplers;
	const auto Accessor = [&](const TArray<float>& Data, int32 Width)
	{
		const FString Range = Width == 1 ? FString::Printf(TEXT(",\"min\":[%f],\"max\":[%f]"), Data[0], Data.Last()) : FString();
		Views.Add(FString::Printf(TEXT("{\"buffer\":0,\"byteOffset\":%d,\"byteLength\":%d}"), Bin.Num(), Data.Num() * 4));
		Accessors.Add(FString::Printf(TEXT("{\"bufferView\":%d,\"componentType\":5126,\"count\":%d,\"type\":\"%s\"%s}"), Views.Num() - 1, Data.Num() / Width, Width == 1 ? TEXT("SCALAR") : Width == 3 ? TEXT("VEC3") : TEXT("VEC4"), *Range));
		Bin.Append(reinterpret_cast<const uint8*>(Data.GetData()), Data.Num() * 4);
	};
	const auto Track = [&](int32 Node, const TCHAR* Path, const TArray<float>& Times, const TArray<float>& Data, int32 Width)
	{
		Accessor(Times, 1); Accessor(Data, Width);
		Channels.Add(FString::Printf(TEXT("{\"sampler\":%d,\"target\":{\"node\":%d,\"path\":\"%s\"}}"), Samplers.Num(), Node, Path));
		Samplers.Add(FString::Printf(TEXT("{\"input\":%d,\"output\":%d}"), Accessors.Num() - 2, Accessors.Num() - 1));
	};
	int32 Hips = INDEX_NONE;
	for (int32 i = 0; i < Bones.Num(); ++i)
	{
		const FTransform Own = Rest(Bones[i]), Above = Rest(Parents.FindRef(Bones[i])); const int32 p = Parent(i);
		const FVector Offset = (Own.GetTranslation() - (p == INDEX_NONE ? FVector::ZeroVector : Rest(Bones[p]).GetTranslation())) / 100;
		FString Kids; for (int32 c = 0; c < Bones.Num(); ++c) if (Parent(c) == i) Kids += FString::Printf(TEXT("%s%d"), Kids.IsEmpty() ? TEXT("") : TEXT(","), c);
		Nodes.Add(FString::Printf(TEXT("{\"name\":\"%s\",\"translation\":[%f,%f,%f]%s}"), *BoneNames[i], Offset.X, Offset.Y, Offset.Z, Kids.IsEmpty() ? TEXT("") : *FString::Printf(TEXT(",\"children\":[%s]"), *Kids)));
		Humans.Add(FString::Printf(TEXT("\"%s\":{\"node\":%d}"), *BoneNames[i], i));
		TArray<float> Times, Data; TArray<FVector> Keys; const FQuat Before = Euler(ById[Bones[i]]->Property(TEXT("PreRotation")));
		if (Curves(Bones[i], TEXT("Lcl Rotation"), Times, Keys))
		{
			for (const FVector& Key : Keys) { const FQuat Q = Above.GetRotation() * Before * Euler(Key) * Own.GetRotation().Inverse(); Data.Append({float(Q.X), float(Q.Y), float(Q.Z), float(Q.W)}); }
			Track(i, TEXT("rotation"), Times, Data, 4);
		}
		if (BoneNames[i] != TEXT("hips")) continue;
		Hips = i; Times.Reset(); Keys.Reset(); Data.Reset();
		if (Curves(Bones[i], TEXT("Lcl Translation"), Times, Keys))
		{
			for (const FVector& Key : Keys) Data.Append({float(Key.X / 100), float(Key.Y / 100), float(Key.Z / 100)});
			Track(i, TEXT("translation"), Times, Data, 3);
		}
	}
	if (Hips == INDEX_NONE || !Channels.Num()) { Error = TEXT("the .fbx has no joints by Mixamo's names"); return false; }

	const auto Join = [](const TArray<FString>& A) { return FString::Join(A, TEXT(",")); };
	FString Json = FString::Printf(TEXT("{\"asset\":{\"version\":\"2.0\"},\"scene\":0,\"scenes\":[{\"nodes\":[%d]}],\"nodes\":[%s],\"accessors\":[%s],\"bufferViews\":[%s],\"buffers\":[{\"byteLength\":%d}],"), Hips, *Join(Nodes), *Join(Accessors), *Join(Views), Bin.Num());
	Json += FString::Printf(TEXT("\"animations\":[{\"channels\":[%s],\"samplers\":[%s]}],\"extensionsUsed\":[\"VRMC_vrm_animation\"],\"extensions\":{\"VRMC_vrm_animation\":{\"specVersion\":\"1.0\",\"humanoid\":{\"humanBones\":{%s}}}}}"), *Join(Channels), *Join(Samplers), *Join(Humans));
	while (Json.Len() % 4) Json += TEXT(" ");
	const FTCHARToUTF8 Text(*Json); const uint32 Head[] = {0x46546C67, 2, uint32(28 + Text.Length() + Bin.Num()), uint32(Text.Length()), 0x4E4F534A}, Next[] = {uint32(Bin.Num()), 0x004E4942};
	Vrma.Reset(); Vrma.Append(reinterpret_cast<const uint8*>(Head), sizeof(Head)); Vrma.Append(reinterpret_cast<const uint8*>(Text.Get()), Text.Length());
	Vrma.Append(reinterpret_cast<const uint8*>(Next), sizeof(Next)); Vrma.Append(Bin);
	return true;
}
