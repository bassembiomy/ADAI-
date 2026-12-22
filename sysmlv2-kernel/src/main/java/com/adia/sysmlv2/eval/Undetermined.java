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
}
