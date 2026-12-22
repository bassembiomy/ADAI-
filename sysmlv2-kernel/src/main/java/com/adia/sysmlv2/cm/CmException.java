package com.adia.sysmlv2.cm;

import java.util.Map;

/** A failed configuration management operation, with the HTTP status that describes it. */
public final class CmException extends RuntimeException {
	private static final long serialVersionUID = 1L;
	public final int status;
	public final String code;

	/** Further members of the error reply. */
	public final transient Map<String, Object> details;

	public CmException(int status, String code, String message) {
		this(status, code, message, Map.of());
	}

	CmException(int status, String code, String message, Map<String, Object> details) {
		super(message);
		this.details = details;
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
