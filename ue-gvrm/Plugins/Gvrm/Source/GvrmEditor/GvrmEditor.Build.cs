using UnrealBuildTool;

public class GvrmEditor : ModuleRules
{
	public GvrmEditor(ReadOnlyTargetRules Target) : base(Target)
	{
		PCHUsage = PCHUsageMode.UseExplicitOrSharedPCHs;
		PublicDependencyModuleNames.AddRange(new string[] { "Core", "CoreUObject", "Engine" });
		PrivateDependencyModuleNames.AddRange(new string[] { "UnrealEd", "AssetTools", "AssetRegistry", "EditorScriptingUtilities", "Json", "Gvrm", "Gaussians", "GaussiansRenderer", "VRM4U", "VRM4UImporter" });
	}
}
