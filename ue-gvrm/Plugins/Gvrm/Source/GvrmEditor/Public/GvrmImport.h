#pragma once

#include "CoreMinimal.h"
#include "Factories/Factory.h"
#include "Kismet/BlueprintFunctionLibrary.h"
#include "GvrmImport.generated.h"

class UGvrmAvatarAsset;
class UVrmAssetListObject;

/** Imports a .gvrm dropped into the Content Browser: <name>, <name>_Splats and <name>_VRM/ */
UCLASS()
class GVRMEDITOR_API UGvrmFactory : public UFactory
{
	GENERATED_BODY()
public:
	UGvrmFactory();
	virtual UObject* FactoryCreateFile(UClass* InClass, UObject* InParent, FName InName, EObjectFlags Flags, const FString& Filename, const TCHAR* Parms, FFeedbackContext* Warn, bool& bOutOperationCanceled) override;
};

UCLASS()
class GVRMEDITOR_API UGvrmEditorLibrary : public UBlueprintFunctionLibrary
{
	GENERATED_BODY()
public:
	/** the same from a script; saved */
	UFUNCTION(BlueprintCallable, Category = "gvrm")
	static UGvrmAvatarAsset* ImportGvrm(const FString& File, const FString& Folder);

	/** a motion, a .vrma or a Mixamo .fbx, through VRM4U: its skeletal mesh, its animation and an IK Rig */
	UFUNCTION(BlueprintCallable, Category = "gvrm")
	static UVrmAssetListObject* ImportMotion(const FString& File, const FString& Folder);
};
