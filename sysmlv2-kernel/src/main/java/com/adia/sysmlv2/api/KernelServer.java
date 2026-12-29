package com.adia.sysmlv2.api;

import java.io.IOException;
import java.nio.file.Path;
import java.security.SecureRandom;
import java.util.HexFormat;
import java.util.Map;

import com.adia.sysmlv2.cm.Repository;
import com.adia.sysmlv2.cm.Store;
import com.adia.sysmlv2.library.Library;
import com.adia.sysmlv2.resolve.WorkspaceCache;

/** The kernel API on loopback, and on request a second, restricted listener for outside tools. */
public final class KernelServer {
	private static final int MAX_BODY = 32 * 1024 * 1024;
	private static final long STACK_BYTES = 16L * 1024 * 1024;

	private final Listener internal;
	private final Listener.Access internalAccess;
	private final CmRoutes cm;
	/** The optional listener for outside tools; null while external access is off. Guarded by this. */
	private Listener external;
	private boolean externalReadOnly = true;
	private String externalToken;

	public KernelServer(int port, String token, Library library, Path data) throws IOException {
		cm = new CmRoutes(library, new Repository(new Store(data)));
		Router router = new Router();
		WorkspaceCache cache = new WorkspaceCache(library);
		new ModelRoutes(library, cache).register(router);
		new FormRoutes(cache).register(router);
		new TraceRoutes(library).register(router);
		cm.register(router);
		router.add("GET", "/adia/v1/external-access", r -> externalStatus(false));
		router.add("POST", "/adia/v1/external-access", this::externalChange);
		internalAccess = new Listener.Access(token, (method, path) -> true);
		int threads = Math.max(2, Math.min(4, Runtime.getRuntime().availableProcessors()));
		internal = new Listener(port, router, () -> internalAccess, threads);
	}

	public int start() {
		return internal.start();
	}

	public synchronized void stop() {
		closeExternal();
		internal.stop();
	}

	/* ---- external access ---- */

	private synchronized Map<String, Object> externalStatus(boolean withToken) {
		Map<String, Object> out = ElementView.object("enabled", external != null, "port",
				external == null ? null : external.port(), "readOnly", externalReadOnly);
		if (withToken) out.put("token", externalToken);
		return out;
	}

	/** Starts, changes or stops the outside listener. A new token is returned only by the call that made it. */
	private synchronized Object externalChange(Request request) {
		Map<?, ?> body = request.object();
		if (!(body.get("enabled") instanceof Boolean enabled)) throw ApiException.badRequest("'enabled' must be true or false");
		boolean readOnly = flag(body, "readOnly", true);
		boolean rotate = flag(body, "rotate", false);
		int port = external == null ? 0 : external.port();
		if (body.get("port") != null) {
			if (!(body.get("port") instanceof Number n) || n.doubleValue() != n.intValue() || n.intValue() < 0
					|| n.intValue() > 65535) {
				throw ApiException.badRequest("'port' must be a whole number from 0 to 65535");
			}
			if (n.intValue() != 0) port = n.intValue();
		}
		if (!enabled) {
			closeExternal();
			externalReadOnly = true;
			return externalStatus(false);
		}
		boolean fresh = external == null || rotate;
		if (external == null || port != external.port()) {
			// Opened before the old one is closed, so a busy port changes nothing.
			Listener next = openExternal(port);
			if (external != null) external.stop();
			external = next;
		}
		if (fresh) externalToken = newToken();
		externalReadOnly = readOnly;
		return externalStatus(fresh);
	}

	private static boolean flag(Map<?, ?> body, String key, boolean fallback) {
		Object value = body.get(key);
		if (value == null) return fallback;
		if (value instanceof Boolean b) return b;
		throw ApiException.badRequest("'" + key + "' must be true or false");
	}

	private Listener openExternal(int port) {
		Router router = new Router("/projects");
		cm.register(router);
		try {
			Listener listener = new Listener(port, router, this::externalRules, 2);
			listener.start();
			return listener;
		} catch (IOException e) {
			throw new ApiException(409, "PORT_IN_USE", "Port " + port + " cannot be opened");
		}
	}

	private synchronized Listener.Access externalRules() {
		boolean readOnly = externalReadOnly;
		// A query result is read by POST; nothing is stored by it.
		return new Listener.Access(externalToken, (method, path) -> !readOnly || method.equals("GET")
				|| method.equals("POST") && path.matches("/projects/[^/]+/query-results"));
	}

	private void closeExternal() {
		if (external != null) external.stop();
		external = null;
		externalToken = null;
	}

	private static String newToken() {
		byte[] bytes = new byte[32];
		new SecureRandom().nextBytes(bytes);
		return HexFormat.of().formatHex(bytes);
	}
}
