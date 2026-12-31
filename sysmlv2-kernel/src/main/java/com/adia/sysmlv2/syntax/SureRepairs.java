package com.adia.sysmlv2.syntax;

import com.adia.sysmlv2.model.Repair;

/**
 * Repairs of a syntax error that are known to be right and not only guessed. They are worth keeping even when names that
 * could not be looked up before now show up as mistakes of their own.
 */
public final class SureRepairs {
	static final String INTO_BRACES = "Put the condition into the braces";
	static final String THIS_BRACE = "Remove this '}'";
	static final String EARLIER_BRACE = "Remove the '}' on line ";

	private SureRepairs() {
	}

	public static boolean contains(Repair repair) {
		String label = repair.label();
		return label.equals(INTO_BRACES) || label.equals(THIS_BRACE) || label.startsWith(EARLIER_BRACE);
	}
}
