package com.adia.sysmlv2.cm;

/** A failed configuration management operation, with the HTTP status that describes it. */
public final class CmException extends RuntimeException {
	private static final long serialVersionUID = 1L;
	public final int status;
	public final String code;

	public CmException(int status, String code, String message) {
		super(message);
		this.status = status;
		this.code = code;
	}

	static CmException invalid(String message) {
		return new CmException(400, "BAD_REQUEST", message);
	}

	static CmException notFound(String what) {
		return new CmException(404, "NOT_FOUND", "No such " + what);
	}
}
