#pragma once

#include "CoreMinimal.h"
#include "GameFramework/Actor.h"
#include "GvrmAvatar.generated.h"

class FGaussianSplatResourceWrapper;
class UAnimSequence;
class UGaussianSplatComponent;
class UGvrmAvatarAsset;
class USkeletalMeshComponent;
class UVrmAssetListObject;

/**
 * An avatar in a level, its feet on the actor's origin: the splats follow Skeleton, which is animated as any VRM in UE.
 * The skin lives on the splat asset, so a level shows each imported avatar once.
 */
UCLASS()
class GVRM_API AGvrmAvatar : public AActor
{
	GENERATED_BODY()
public:
	AGvrmAvatar();

	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "gvrm")
	TObjectPtr<UGvrmAvatarAsset> Avatar;

	/** optional: an actor whose skeletal mesh plays a VRMA as VRM4U imports it; the avatar copies its pose */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "gvrm")
	TObjectPtr<AActor> PoseSource;

	/** that VRMA's VrmAssetList */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "gvrm")
	TObjectPtr<UVrmAssetListObject> PoseSourceVrm;

	UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "gvrm")
	TObjectPtr<UGaussianSplatComponent> Splats;

	UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "gvrm")
	TObjectPtr<USkeletalMeshComponent> Skeleton;

	/** apply Avatar and PoseSource (done on construction and at BeginPlay) */
	UFUNCTION(BlueprintCallable, Category = "gvrm")
	bool ApplyAvatar();

	/** the skeleton's pose onto the splats (done every tick) */
	UFUNCTION(BlueprintCallable, Category = "gvrm")
	void UpdatePose();

	/** for stills in the editor, which does not tick animation: PoseSource at a time of Animation, and the avatar with it */
	UFUNCTION(BlueprintCallable, Category = "gvrm")
	void PoseAt(UAnimSequence* Animation, float Seconds);

	/** per joint, its motion since the bind pose in the avatar's frame, as of the last pose */
	UFUNCTION(BlueprintCallable, Category = "gvrm")
	TMap<FName, FTransform> GetMotions() const;

	virtual void Tick(float DeltaSeconds) override;
	virtual bool ShouldTickIfViewportsOnly() const override { return true; }
	virtual void OnConstruction(const FTransform& Transform) override;
	virtual void BeginPlay() override;
	virtual void PostUnregisterAllComponents() override;
	virtual void BeginDestroy() override;

private:
	void ReleaseSkin();

	TArray<int32> Bones; // per joint, the skeletal mesh's bone
	TArray<FTransform> Motions;
	TArray<FVector4f> LastRows;
	TSharedPtr<FGaussianSplatResourceWrapper> Skinned; // the GPU resource that has the skin
};
