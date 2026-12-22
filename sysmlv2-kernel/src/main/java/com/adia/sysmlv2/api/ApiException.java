package com.adia.sysmlv2.api;

/** A request failure with its HTTP status and error code. */
public final class ApiException extends RuntimeException {
	private static final long serialVersionUID = 1L;
	public final int status;
	public final String code;

	public ApiException(int status, String code, String message) {
		super(message);
		this.status = status;
		this.code = code;
	}

	static ApiException badRequest(String message) {
		return new ApiException(400, "BAD_REQUEST", message);
	}
}
