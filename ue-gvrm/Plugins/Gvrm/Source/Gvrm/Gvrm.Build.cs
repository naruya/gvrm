using UnrealBuildTool;

public class Gvrm : ModuleRules
{
	public Gvrm(ReadOnlyTargetRules Target) : base(Target)
	{
		PCHUsage = PCHUsageMode.UseExplicitOrSharedPCHs;
		PublicDependencyModuleNames.AddRange(new string[] { "Core", "CoreUObject", "Engine" });
		PrivateDependencyModuleNames.AddRange(new string[] { "RenderCore", "RHI", "Gaussians", "GaussiansRenderer", "VRM4U" });
	}
}
