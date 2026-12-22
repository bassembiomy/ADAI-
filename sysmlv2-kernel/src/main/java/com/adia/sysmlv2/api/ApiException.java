package com.adia.sysmlv2.api;

import java.util.Map;

/** A request failure with its HTTP status, error code and any further reply properties. */
public final class ApiException extends RuntimeException {
	private static final long serialVersionUID = 1L;
	public final int status;
	public final String code;
	/** Properties added inside 'error'. */
	public final transient Map<String, Object> details;
	/** Properties added beside 'error'. */
	public final transient Map<String, Object> extra;

	public ApiException(int status, String code, String message) {
		this(status, code, message, Map.of(), Map.of());
	}

	public ApiException(int status, String code, String message, Map<String, Object> details,
			Map<String, Object> extra) {
		super(message);
		this.status = status;
		this.code = code;
		this.details = details;
		this.extra = extra;
	}

	public static ApiException badRequest(String message) {
		return new ApiException(400, "BAD_REQUEST", message);
	}
}
