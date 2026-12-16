#include "GvrmAvatar.h"

#include "GvrmAvatarAsset.h"
#include "GaussianSplatComponent.h"
#include "GaussianSplatResource.h"
#include "GSplatAsset.h"
#include "VrmAnimInstanceCopy.h"
#include "VrmAssetListObject.h"
#include "VrmMetaObject.h"
#include "Animation/AnimSequence.h"
#include "Components/SkeletalMeshComponent.h"
#include "Engine/Engine.h"
#include "Engine/SkeletalMesh.h"
#include "RenderingThread.h"

AGvrmAvatar::AGvrmAvatar()
{
	PrimaryActorTick.bCanEverTick = true;
	PrimaryActorTick.TickGroup = TG_PostUpdateWork; // after the skeleton's animation
	SetRootComponent(CreateDefaultSubobject<USceneComponent>(TEXT("Root")));
	Splats = CreateDefaultSubobject<UGaussianSplatComponent>(TEXT("Splats"));
	Splats->SetupAttachment(RootComponent);
	Skeleton = CreateDefaultSubobject<USkeletalMeshComponent>(TEXT("Skeleton"));
	Skeleton->SetupAttachment(RootComponent);
	Skeleton->VisibilityBasedAnimTickOption = EVisibilityBasedAnimTickOption::AlwaysTickPoseAndRefreshBones;
}

/** VRM4U's pose copy knows the thumbs by their VRM 0.x names alone */
static UVrmMetaObject* WithVrm0Thumbs(UVrmMetaObject* Meta, UObject* Outer)
{
	if (!Meta || !Meta->humanoidBoneTable.Contains(TEXT("leftThumbMetacarpal"))) return Meta;
	UVrmMetaObject* Out = DuplicateObject<UVrmMetaObject>(Meta, Outer);
	Out->ClearFlags(RF_Public | RF_Standalone); // the asset's: they would keep the copy, and the level with it, alive
	Out->SetFlags(RF_Transient);
	TMap<FString, FString>& Table = Out->humanoidBoneTable;
	for (const FString Thumb : {TEXT("leftThumb"), TEXT("rightThumb")})
	{
		Table.Add(Thumb + TEXT("Intermediate"), Table.FindRef(Thumb + TEXT("Proximal")));
		Table.Add(Thumb + TEXT("Proximal"), Table.FindAndRemoveChecked(Thumb + TEXT("Metacarpal")));
	}
	return Out;
}

bool AGvrmAvatar::ApplyAvatar()
{
	Bones.Reset();
	if (!Avatar || !Avatar->Splats || !Avatar->Vrm || !Avatar->Vrm->SkeletalMesh) return false;
	if (Splats->GaussianSplatAsset != Avatar->Splats)
	{
		Splats->GaussianSplatAsset = Avatar->Splats;
		Splats->MarkRenderStateDirty();
	}
	if (Skeleton->GetSkeletalMeshAsset() != Avatar->Vrm->SkeletalMesh) Skeleton->SetSkeletalMeshAsset(Avatar->Vrm->SkeletalMesh);
	Splats->SetRelativeTransform(Avatar->Rig.SplatsPlace);
	Skeleton->SetRelativeTransform(Avatar->Rig.SkeletonPlace);
	for (const FGvrmJoint& Joint : Avatar->Rig.Joints) Bones.Add(Joint.bHelper ? INDEX_NONE : Skeleton->GetBoneIndex(Joint.Name));
	Motions.Init(FTransform::Identity, Bones.Num());
	LastRows.Reset();
	ReleaseSkin();

	if (USkeletalMeshComponent* Source = PoseSource ? PoseSource->FindComponentByClass<USkeletalMeshComponent>() : nullptr)
	{
		Source->VisibilityBasedAnimTickOption = EVisibilityBasedAnimTickOption::AlwaysTickPoseAndRefreshBones;
		Skeleton->SetAnimationMode(EAnimationMode::AnimationBlueprint);
		Skeleton->SetAnimInstanceClass(UVrmAnimInstanceCopy::StaticClass());
		if (UVrmAnimInstanceCopy* Copy = Cast<UVrmAnimInstanceCopy>(Skeleton->GetAnimInstance()))
		{
			Copy->bUseAttachedParent = false;
			Copy->SrcSkeletalMeshComponent = Source;
			Copy->SrcAsSkinnedMeshComponent = Source; // VRM4U crashes with only the first
			Copy->SrcVrmAssetList = PoseSourceVrm;
			Copy->DstVrmAssetList = Avatar->Vrm;
			Copy->SrcVrmMetaOverride = PoseSourceVrm ? WithVrm0Thumbs(PoseSourceVrm->VrmMetaObject, this) : nullptr;
			Copy->DstVrmMetaForCustomSpring = WithVrm0Thumbs(Avatar->Vrm->VrmMetaObject, this);
		}
		Skeleton->PrimaryComponentTick.AddPrerequisite(Source, Source->PrimaryComponentTick);
	}
	return true;
}

void AGvrmAvatar::UpdatePose()
{
	const TArray<FTransform>& Local = Skeleton->GetBoneSpaceTransforms();
	TSharedPtr<FGaussianSplatResourceWrapper> Resource = Splats->GaussianSplatAsset ? Splats->GaussianSplatAsset->GetOrCreateResource() : nullptr;
	if (!Avatar || Bones.IsEmpty() || Local.IsEmpty() || !Resource) return;
	const FGvrmRig& Rig = Avatar->Rig;
	const FReferenceSkeleton& Reference = Skeleton->GetSkeletalMeshAsset()->GetRefSkeleton();
	TArray<FTransform> World = Local;
	for (int32 b = 0; b < World.Num(); ++b) if (const int32 Parent = Reference.GetParentIndex(b); Parent >= 0) World[b] = Local[b] * World[Parent];
	for (int32 j = 0; j < Bones.Num(); ++j) if (Bones[j] != INDEX_NONE) Motions[j] = Rig.Joints[j].InverseBind * World[Bones[j]] * Rig.SkeletonPlace;

	// SPEC.md 7
	for (const FGvrmHelper& Helper : Rig.Helpers)
	{
		const FTransform& Parent = Motions[Helper.Parent];
		FVector Turn = FVector::ZeroVector;
		for (const FGvrmSwing& S : Helper.Swings)
		{
			const FQuat Q = Parent.GetRotation().Inverse() * Motions[S.Source].GetRotation();
			const FVector Along = S.TwistAxis * (FVector(Q.X, Q.Y, Q.Z) | S.TwistAxis);
			FQuat Swing = Q * FQuat(Along.X, Along.Y, Along.Z, Q.W).GetNormalized().Inverse();
			if (Swing.W < 0) Swing = -Swing;
			const FVector V = Swing.ToRotationVector();
			Turn += S.Weight * (S.SwingAxis.IsZero() ? V : S.SwingAxis * (V | S.SwingAxis));
		}
		const FQuat R = Parent.GetRotation() * FQuat::MakeFromRotationVector(Turn);
		Motions[Helper.Joint] = FTransform(R, Parent.TransformPosition(Helper.Pivot) - R.RotateVector(Helper.Pivot));
	}

	// to the GPU, as dual quaternions in the splat asset's space
	TArray<FVector4f> Rows;
	const FTransform Back = Rig.SplatsPlace.Inverse();
	for (const FTransform& Motion : Motions)
	{
		const FTransform M = Rig.SplatsPlace * Motion * Back;
		const FQuat Q = M.GetRotation().GetNormalized(), D = FQuat(M.GetTranslation().X, M.GetTranslation().Y, M.GetTranslation().Z, 0) * Q * 0.5;
		Rows.Add(FVector4f(Q.X, Q.Y, Q.Z, Q.W));
		Rows.Add(FVector4f(D.X, D.Y, D.Z, D.W));
	}
	// the asset makes a new resource, without the skin, when the old one was dropped (PIE, Movie Render Queue)
	if (Resource != Skinned)
	{
		ReleaseSkin();
		Skinned = Resource;
		TArray<FVector4f> Weights;
		for (const uint32 W : Rig.SkinWeights) Weights.Add(FVector4f(W & 255, W >> 8 & 255, W >> 16 & 255, W >> 24) / 255);
		ENQUEUE_RENDER_COMMAND(GvrmSetSkin)([Resource, Joints = Rig.SkinJoints, Weights = MoveTemp(Weights)](FRHICommandListImmediate& RHICmdList)
		{
			if (FGaussianSplatResource* R = Resource->GetResource()) R->SetSkin(RHICmdList, Joints, Weights);
		});
	}
	if (LastRows.IsEmpty()) LastRows = Rows;
	ENQUEUE_RENDER_COMMAND(GvrmSetBones)([Resource, Rows, Last = MoveTemp(LastRows)](FRHICommandListImmediate& RHICmdList)
	{
		if (FGaussianSplatResource* R = Resource->GetResource()) R->SetBones(RHICmdList, Rows, Last);
	});
	LastRows = MoveTemp(Rows);
}

void AGvrmAvatar::Tick(float DeltaSeconds)
{
	Super::Tick(DeltaSeconds);
	// the worlds share the splat asset: while one plays in the editor, the skin is its
	if (GetWorld()->WorldType == EWorldType::Editor)
		for (const FWorldContext& Context : GEngine->GetWorldContexts()) if (Context.WorldType == EWorldType::PIE && Context.World()) return;
	UpdatePose();
}

void AGvrmAvatar::PoseAt(UAnimSequence* Animation, float Seconds)
{
	auto Evaluate = [](USkeletalMeshComponent* Mesh) { Mesh->TickAnimation(0, false); Mesh->RefreshBoneTransforms(); };
	if (USkeletalMeshComponent* Source = PoseSource ? PoseSource->FindComponentByClass<USkeletalMeshComponent>() : nullptr)
	{
		Source->PlayAnimation(Animation, false);
		Source->SetPosition(Seconds, false);
		Evaluate(Source);
	}
	Evaluate(Skeleton);
	UpdatePose();
}

TMap<FName, FTransform> AGvrmAvatar::GetMotions() const
{
	TMap<FName, FTransform> Out;
	for (int32 j = 0; j < Motions.Num(); ++j) Out.Add(Avatar->Rig.Joints[j].Name, Motions[j]);
	return Out;
}

void AGvrmAvatar::ReleaseSkin()
{
	if (!Skinned) return;
	// StarLightGS expects a resource's last reference to go on the render thread
	ENQUEUE_RENDER_COMMAND(GvrmRelease)([Last = MoveTemp(Skinned)](FRHICommandListImmediate&) mutable { Last.Reset(); });
	Skinned.Reset();
}

void AGvrmAvatar::OnConstruction(const FTransform& Transform) { Super::OnConstruction(Transform); ApplyAvatar(); }
void AGvrmAvatar::BeginPlay() { Super::BeginPlay(); ApplyAvatar(); }
void AGvrmAvatar::PostUnregisterAllComponents() { ReleaseSkin(); Super::PostUnregisterAllComponents(); }
void AGvrmAvatar::BeginDestroy() { ReleaseSkin(); Super::BeginDestroy(); }
