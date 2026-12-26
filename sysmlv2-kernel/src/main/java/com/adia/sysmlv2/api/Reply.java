package com.adia.sysmlv2.api;

import java.util.Map;

/** A reply that is not a plain 200: its status, body and headers. */
record Reply(int status, Object body, Map<String, String> headers) {
	static Reply created(Object body) {
		return new Reply(201, body, Map.of());
	}
}
