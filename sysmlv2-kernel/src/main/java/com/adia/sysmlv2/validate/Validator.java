package com.adia.sysmlv2.validate;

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
	}
}
