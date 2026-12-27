package com.adia.sysmlv2.syntax;

/** Thrown inside the parser and turned into a diagnostic at the nearest recovery point. */
final class SyntaxError extends RuntimeException {
	private static final long serialVersionUID = 1L;
	final transient Token token;

	SyntaxError(Token token, String message) {
		super(message, null, false, false);
		this.token = token;
	}
}
