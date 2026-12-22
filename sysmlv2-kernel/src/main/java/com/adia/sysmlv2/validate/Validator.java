package com.adia.sysmlv2.validate;

import com.adia.sysmlv2.resolve.Workspace;

/** Runs the semantic rules over the user files of a workspace. */
public final class Validator {
	private Validator() {
	}

	public static void validate(Workspace workspace) {
		new StructureRules(workspace).run();
		new TypeRules(workspace).run();
		new RequirementRules(workspace).run();
		new UnitRules(workspace).run();
		new ToolRules(workspace).run();
		new TemperatureRules(workspace).run();
	}
}
