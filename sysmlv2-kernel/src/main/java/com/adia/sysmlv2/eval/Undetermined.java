package com.adia.sysmlv2.eval;

/** The value cannot be computed from the model; the message says why. */
public final class Undetermined extends RuntimeException {
	private static final long serialVersionUID = 1L;

	public Undetermined(String message) {
		super(message, null, false, false);
	}
}
