#pragma once

#include "CoreMinimal.h"
#include "UObject/Object.h"
#include "GvrmAvatarAsset.generated.h"

class UGSplatAsset;
class UVrmAssetListObject;

USTRUCT()
struct FGvrmJoint
{
	GENERATED_BODY()
	/** a humanoid bone's VRM 1.0 name, which is the skeletal mesh's bone */
	UPROPERTY() FName Name;
	UPROPERTY() bool bHelper = false;
	UPROPERTY() FTransform InverseBind;
};

USTRUCT()
struct FGvrmSwing
{
	GENERATED_BODY()
	UPROPERTY() int32 Source = 0;
	UPROPERTY() FVector TwistAxis = FVector::ZeroVector;
	/** zero: the whole swing */
	UPROPERTY() FVector SwingAxis = FVector::ZeroVector;
	UPROPERTY() double Weight = 0;
};

/** A joint no humanoid bone moves: it turns about its pivot, riding on its parent, by the summed swings of other joints */
USTRUCT()
struct FGvrmHelper
{
	GENERATED_BODY()
	UPROPERTY() int32 Joint = 0;
	UPROPERTY() int32 Parent = 0;
	UPROPERTY() FVector Pivot = FVector::ZeroVector;
	UPROPERTY() TArray<FGvrmSwing> Swings;
};

/** The skin, in the avatar's frame as UE has it: cm, +Z up, facing +Y, the floor between the feet at the origin */
USTRUCT()
struct GVRM_API FGvrmRig
{
	GENERATED_BODY()
	UPROPERTY() TArray<FGvrmJoint> Joints;
	UPROPERTY() TArray<FGvrmHelper> Helpers;
	/** per splat four joints and four weights (bytes) */
	UPROPERTY() TArray<uint32> SkinJoints;
	UPROPERTY() TArray<uint32> SkinWeights;
	/** where the skeletal mesh and the splat asset stand in that frame */
	UPROPERTY() FTransform SkeletonPlace;
	UPROPERTY() FTransform SplatsPlace;
};

/** An imported .gvrm */
UCLASS(BlueprintType)
class GVRM_API UGvrmAvatarAsset : public UObject
{
	GENERATED_BODY()
public:
	UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "gvrm")
	TObjectPtr<UGSplatAsset> Splats;

	/** the skeleton, as VRM4U imports a VRM 1.0 */
	UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "gvrm")
	TObjectPtr<UVrmAssetListObject> Vrm;

	UPROPERTY()
	FGvrmRig Rig;
};
