#include "GvrmFile.h"

#include "Misc/Compression.h"
#include "Misc/FileHelper.h"

bool GvrmSpzToPly(const TArray<uint8>& Spz, const FString& Path, TArray<float>& HighOrder, FString& Error)
{
	TArray<uint8> D; uint32 Size;
	if (Spz.Num() < 18 || Spz[0] != 0x1f || Spz[1] != 0x8b) { Error = TEXT("spz: not the gzip form"); return false; }
	FMemory::Memcpy(&Size, &Spz[Spz.Num() - 4], 4);
	D.SetNumUninitialized(Size);
	if (Size < 16 || !FCompression::UncompressMemory(NAME_Gzip, D.GetData(), Size, Spz.GetData(), Spz.Num())) { Error = TEXT("spz: broken"); return false; }
	uint32 Header[3]; FMemory::Memcpy(Header, D.GetData(), 12);
	const int32 Version = Header[1], N = Header[2], Degree = D[12], Sh = (Degree + 1) * (Degree + 1) - 1, RotationBytes = Version == 3 ? 4 : 3;
	if (Header[0] != 0x5053474e || Version < 2 || Version > 3 || Degree > 3 || D.Num() < 16 + int64(N) * (16 + RotationBytes + Sh * 3)) { Error = FString::Printf(TEXT("spz: version %d is not supported"), Version); return false; }
	const uint8* Position = &D[16]; const uint8* Alpha = Position + N * 9; const uint8* Color = Alpha + N; const uint8* Scale = Color + N * 3; const uint8* Rotation = Scale + N * 3; const uint8* Rest = Rotation + N * RotationBytes;
	const float Unit = 1.0f / (1 << D[13]);

	FString Text = FString::Printf(TEXT("ply\nformat binary_little_endian 1.0\nelement vertex %d\n"), N);
	auto Properties = [&Text](const TCHAR* Name, int32 Count) { for (int32 k = 0; k < Count; ++k) Text += FString::Printf(TEXT("property float %s%d\n"), Name, k); };
	for (const TCHAR* Name : {TEXT("x"), TEXT("y"), TEXT("z"), TEXT("nx"), TEXT("ny"), TEXT("nz")}) Text += FString::Printf(TEXT("property float %s\n"), Name);
	Properties(TEXT("f_dc_"), 3); Text += TEXT("property float opacity\n"); Properties(TEXT("scale_"), 3); Properties(TEXT("rot_"), 4); Text += TEXT("end_header\n");
	const FTCHARToUTF8 Head(*Text);
	constexpr int32 Floats = 17;
	TArray<uint8> Out(reinterpret_cast<const uint8*>(Head.Get()), Head.Length());
	Out.AddZeroed(N * Floats * 4);
	HighOrder.SetNumZeroed(Sh ? N * 45 : 0);
	for (int32 i = 0; i < N; ++i)
	{
		float F[Floats] = {};
		for (int32 k = 0; k < 3; ++k)
		{
			const uint8* b = Position + (i * 3 + k) * 3;
			F[k] = (int32(uint32(b[0]) << 8 | uint32(b[1]) << 16 | uint32(b[2]) << 24) >> 8) * Unit;
			F[6 + k] = (Color[i * 3 + k] / 255.0f - 0.5f) / 0.15f;
			for (int32 j = 0; j < Sh; ++j) HighOrder[i * 45 + k * 15 + j] = (Rest[(i * Sh + j) * 3 + k] - 128.0f) / 128;
			F[10 + k] = Scale[i * 3 + k] / 16.0f - 10;
		}
		const float A = FMath::Clamp(Alpha[i] / 255.0f, 1e-6f, 1 - 1e-6f);
		F[9] = FMath::Loge(A / (1 - A));
		float Q[4] = {}; int32 Largest = 3;
		if (Version == 3) // all but the largest component, 9 bits and a sign each
		{
			uint32 Bits; FMemory::Memcpy(&Bits, Rotation + i * 4, 4);
			Largest = Bits >> 30;
			for (int32 k = 3; k >= 0; --k) if (k != Largest) { Q[k] = UE_INV_SQRT_2 * (Bits & 511) / 511 * (Bits & 512 ? -1 : 1); Bits >>= 10; }
		}
		else for (int32 k = 0; k < 3; ++k) Q[k] = Rotation[i * 3 + k] / 127.5f - 1;
		Q[Largest] = FMath::Sqrt(FMath::Max(0.0f, 1 - Q[0] * Q[0] - Q[1] * Q[1] - Q[2] * Q[2] - Q[3] * Q[3]));
		for (int32 k = 0; k < 4; ++k) F[13 + k] = Q[(k + 3) % 4]; // w first
		FMemory::Memcpy(&Out[Head.Length() + i * Floats * 4], F, Floats * 4);
	}
	return FFileHelper::SaveArrayToFile(Out, *Path);
}
