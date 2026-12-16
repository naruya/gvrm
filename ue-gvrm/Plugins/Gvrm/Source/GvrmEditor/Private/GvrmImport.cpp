#include "GvrmImport.h"

#include "GvrmAvatarAsset.h"
#include "GvrmFile.h"
#include "GSplatAsset.h"
#include "VrmAssetListObject.h"
#include "VrmImporterBPFunctionLibrary.h"
#include "VrmUtil.h"
#include "AssetImportTask.h"
#include "AssetToolsModule.h"
#include "AssetRegistry/AssetRegistryModule.h"
#include "EditorAssetLibrary.h"
#include "Misc/FileHelper.h"
#include "Misc/Paths.h"
#include "UObject/Package.h"
#include "UObject/StrongObjectPtr.h"

/** a .vrm or .vrma through VRM4U without its dialog, with its humanoid IK Rig */
static UVrmAssetListObject* ImportVrm(const FString& File, const FString& Folder)
{
	FImportOptionData Options; Options.bGenerateRigIK = true;
	UVrmAssetListObject* Out = UVrmImporterBPFunctionLibrary::ImportVRMFileWithOptions(File, Folder / TEXT("x"), Options);
	for (const FString& Asset : UEditorAssetLibrary::ListAssets(Folder, true)) UEditorAssetLibrary::SaveAsset(Asset, false);
	return Out;
}

static UGvrmAvatarAsset* Import(const FString& Path, UObject* Package, FName Name, FString& Error)
{
	TArray<uint8> Bytes; FGvrmFile File;
	if (!FFileHelper::LoadFileToArray(Bytes, *Path)) { Error = TEXT("cannot read the file"); return nullptr; }
	if (!File.Read(Bytes, Error)) return nullptr;
	TStrongObjectPtr<UObject> Keep(Package); // the importers below may collect garbage
	const FString Folder = FPackageName::GetLongPackagePath(Package->GetOutermost()->GetName()), Base = Name.ToString();
	const FString Work = FPaths::ConvertRelativePathToFull(FPaths::ProjectIntermediateDir() / TEXT("Gvrm") / Base), Ply = Work / Base + TEXT("_Splats.ply"), Vrm = Work / Base + TEXT(".vrm");
	TArray<float> HighOrder;
	if (!GvrmSpzToPly(File.Spz, Ply, HighOrder, Error)) return nullptr;
	if (!FFileHelper::SaveArrayToFile(File.Vrm, *Vrm)) { Error = TEXT("cannot write ") + Vrm; return nullptr; }

	UAssetImportTask* Task = NewObject<UAssetImportTask>();
	Task->Filename = Ply; Task->DestinationPath = Folder;
	Task->bAutomated = Task->bReplaceExisting = true;
	FAssetToolsModule::GetModule().Get().ImportAssetTasks({Task});
	TStrongObjectPtr<UGSplatAsset> Splats(Cast<UGSplatAsset>(UEditorAssetLibrary::LoadAsset(Folder / Base + TEXT("_Splats"))));
	if (Splats && HighOrder.Num() == int32(Splats->Splats.SplatCount) * 45)
	{
		Splats->Splats.HighOrderHarmonicsCoefficients = MoveTemp(HighOrder);
		Splats->Splats.bHasHighOrderSH = true;
		Splats->MarkPackageDirty();
	}
	UEditorAssetLibrary::SaveAsset(Folder / Base + TEXT("_Splats"), false);
	UVrmAssetListObject* Skeleton = ImportVrm(Vrm, Folder / Base + TEXT("_VRM"));
	if (!Splats || !Skeleton || !Skeleton->SkeletalMesh) { Error = Splats ? TEXT("VRM4U could not import the skeleton") : TEXT("StarLightGS could not import the splats"); return nullptr; }

	UGvrmAvatarAsset* Avatar = NewObject<UGvrmAvatarAsset>(Package, Name, RF_Public | RF_Standalone);
	Avatar->Splats = Splats.Get(); Avatar->Vrm = Skeleton; Avatar->Rig = MoveTemp(File.Rig);
	FAssetRegistryModule::AssetCreated(Avatar);
	Avatar->MarkPackageDirty();
	return Avatar;
}

UVrmAssetListObject* UGvrmEditorLibrary::ImportMotion(const FString& File, const FString& Folder)
{
	if (FPaths::GetExtension(File).ToLower() != TEXT("fbx")) return ImportVrm(File, Folder);
	const FString Vrma = FPaths::ConvertRelativePathToFull(FPaths::ProjectIntermediateDir() / TEXT("Gvrm") / FPaths::GetBaseFilename(File) + TEXT(".vrma"));
	TArray<uint8> Bytes, Out; FString Error;
	if (!FFileHelper::LoadFileToArray(Bytes, *File)) Error = TEXT("cannot read the file");
	else if (GvrmMixamoToVrma(Bytes, Out, Error) && !FFileHelper::SaveArrayToFile(Out, *Vrma)) Error = TEXT("cannot write ") + Vrma;
	if (Error.IsEmpty()) return ImportVrm(Vrma, Folder);
	UE_LOG(LogTemp, Error, TEXT("gvrm: %s: %s"), *File, *Error);
	return nullptr;
}

UGvrmAvatarAsset* UGvrmEditorLibrary::ImportGvrm(const FString& File, const FString& Folder)
{
	const FString Name = FPaths::GetBaseFilename(File); FString Error;
	UGvrmAvatarAsset* Avatar = Import(File, CreatePackage(*(Folder / Name)), FName(*Name), Error);
	if (Avatar) UEditorAssetLibrary::SaveAsset(Folder / Name, false);
	else UE_LOG(LogTemp, Error, TEXT("gvrm: %s: %s"), *File, *Error);
	return Avatar;
}

UGvrmFactory::UGvrmFactory()
{
	SupportedClass = UGvrmAvatarAsset::StaticClass();
	bEditorImport = true;
	Formats.Add(TEXT("gvrm;gvrm avatar"));
}

UObject* UGvrmFactory::FactoryCreateFile(UClass*, UObject* Parent, FName Name, EObjectFlags, const FString& File, const TCHAR*, FFeedbackContext* Warn, bool&)
{
	FString Error;
	UGvrmAvatarAsset* Avatar = Import(File, Parent, Name, Error);
	if (!Avatar) Warn->Logf(ELogVerbosity::Error, TEXT("gvrm: %s: %s"), *File, *Error);
	return Avatar;
}
