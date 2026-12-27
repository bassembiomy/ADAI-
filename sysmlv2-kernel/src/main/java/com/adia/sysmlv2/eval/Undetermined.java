package com.adia.sysmlv2.eval;

/** The value cannot be computed from the model; the message says why. */
public final class Undetermined extends RuntimeException {
	private static final long serialVersionUID = 1L;

	/** True when a value was asked for while it was being computed. */
	final boolean cycle;

	public Undetermined(String message) {
		this(message, false);
	}

	Undetermined(String message, boolean cycle) {
		super(message, null, false, false);
		this.cycle = cycle;
	}

	/** A limit says nothing about where it was reached; the innermost named feature does. */
	Undetermined named(String name) {
		String message = getMessage();
		boolean limit = message.endsWith("limit was reached") || message.equals("the evaluation is too long");
		return limit && name != null ? new Undetermined(message + " in '" + name + "'", cycle) : this;
	}
}
