package com.adia.sysmlv2.validate;

import java.util.List;

import com.adia.sysmlv2.model.Repair;
import com.adia.sysmlv2.model.SourceFile;
import com.adia.sysmlv2.resolve.Workspace;

/** Runs the semantic rules over the user files of a workspace. */
public final class Validator {
	private Validator() {
	}

	public static void validate(Workspace workspace) {
		validate(workspace, false);
	}

	/** {@code method} adds the checks of the modelling method, which are only information. */
	public static void validate(Workspace workspace, boolean method) {
		new StructureRules(workspace).run();
		new TypeRules(workspace).run();
		new RequirementRules(workspace).run();
		new UnitRules(workspace).run();
		new LibraryQuantityRules(workspace).run();
		new NumberTypeRules(workspace).run();
		new ConditionRules(workspace).run();
		new ToolRules(workspace).run();
		new TemperatureRules(workspace).run();
		ModelFacts facts = new ModelFacts(workspace);
		new ConnectionRules(facts).run();
		new CompletenessRules(facts).run();
		new BehaviorRules(facts).run();
		new CaseRules(facts).run();
		if (method) new MethodRules(facts).run();
		new NameSuggestions(workspace).run();
		new FollowUps(workspace).run();
		new DesignRules(workspace).run();
		spareUsedLibraries(workspace);
	}

	/** In the files of a used library only errors are reported, and no repair changes them. */
	private static void spareUsedLibraries(Workspace workspace) {
		workspace.diagnostics.removeIf(d -> d.file().isUsedLibrary() && !d.severity().equals("error"));
		workspace.diagnostics.replaceAll(d -> {
			List<Repair> kept = d.repairs().stream()
					.filter(r -> r.edits().stream().noneMatch(e -> e.file().startsWith(SourceFile.LIBRARIES))).toList();
			return kept.size() == d.repairs().size() ? d : d.withRepairs(kept);
		});
	}
}
