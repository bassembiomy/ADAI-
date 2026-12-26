package com.adia.sysmlv2.api;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.function.BiPredicate;
import java.util.function.Supplier;

import com.adia.sysmlv2.Deadline;
import com.adia.sysmlv2.cm.CmException;
import com.adia.sysmlv2.json.Json;
import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;

/** Loopback HTTP listener: host check, bearer token, permitted requests, body limit, JSON errors. */
final class Listener {
	/** The token a caller must send, and which method and path it may use. */
	record Access(String token, BiPredicate<String, String> permits) {
	}

	private static final int MAX_BODY = 32 * 1024 * 1024;
	private static final long STACK_BYTES = 16L * 1024 * 1024;
	private static final long DEADLINE_MILLIS = Long.getLong("adia.deadlineMillis", 30_000);

	private final HttpServer server;
	private final ExecutorService pool;
	private final Router router;
	private final Supplier<Access> access;

	Listener(int port, Router router, Supplier<Access> access, int threads) throws IOException {
		this.router = router;
		this.access = access;
		server = HttpServer.create(new InetSocketAddress(InetAddress.getByName("127.0.0.1"), port), 0);
		pool = Executors.newFixedThreadPool(threads, task -> {
			// Recursive descent and tree walks need more than the default stack for deep but legal input.
			Thread thread = new Thread(null, task, "request", STACK_BYTES);
			thread.setDaemon(true);
			return thread;
		});
		server.setExecutor(pool);
		server.createContext("/", this::handle);
	}

	int start() {
		server.start();
		return port();
	}

	int port() {
		return server.getAddress().getPort();
	}

	void stop() {
		server.stop(0);
		pool.shutdownNow();
	}

	private void handle(HttpExchange exchange) throws IOException {
		try (exchange) {
			try {
				Object result = dispatch(exchange);
				Deadline.clear();
				if (result instanceof Reply custom) {
					custom.headers().forEach(exchange.getResponseHeaders()::set);
					reply(exchange, custom.status(), custom.body());
				} else {
					reply(exchange, 200, result);
				}
			} catch (Deadline.Expired e) {
				reply(exchange, 503, error("TIMEOUT", e.getMessage()));
			} catch (CmException e) {
				reply(exchange, e.status, error(new ApiException(e.status, e.code, e.getMessage(), e.details, Map.of())));
			} catch (ApiException e) {
				reply(exchange, e.status, error(e));
			} catch (StackOverflowError e) {
				reply(exchange, 400, error("TOO_COMPLEX", "The model is nested too deeply"));
			} catch (RuntimeException | LinkageError | AssertionError e) {
				e.printStackTrace();
				reply(exchange, 500, error("INTERNAL", "Internal kernel error"));
			}
		}
	}

	private Object dispatch(HttpExchange exchange) throws IOException {
		checkHost(exchange.getRequestHeaders().getFirst("Host"));
		Access rules = access.get();
		byte[] authorization = ("Bearer " + rules.token()).getBytes(StandardCharsets.UTF_8);
		String supplied = exchange.getRequestHeaders().getFirst("Authorization");
		if (supplied == null || !MessageDigest.isEqual(supplied.getBytes(StandardCharsets.UTF_8), authorization)) {
			throw new ApiException(401, "UNAUTHORIZED", "Missing or wrong token");
		}
		String path = exchange.getRequestURI().getRawPath();
		Router.Match match = router.find(exchange.getRequestMethod(), path);
		if (!rules.permits().test(exchange.getRequestMethod(), path)) {
			throw new ApiException(403, "READ_ONLY", "External access is read-only");
		}
		Request request = Request.of(path, match.params(), exchange.getRequestURI().getRawQuery(), body(exchange));
		// The budget is for computing the answer, not for receiving the request.
		Deadline.start(DEADLINE_MILLIS);
		return match.handler().apply(request);
	}

	private static void checkHost(String host) {
		String name = host == null ? "" : host.replaceFirst(":\\d+$", "");
		if (!name.equals("127.0.0.1") && !name.equalsIgnoreCase("localhost") && !name.equals("[::1]")) {
			throw new ApiException(403, "FORBIDDEN_HOST", "Only loopback hosts are accepted");
		}
	}

	private static String body(HttpExchange exchange) throws IOException {
		try (InputStream in = exchange.getRequestBody()) {
			byte[] bytes = in.readNBytes(MAX_BODY + 1);
			if (bytes.length > MAX_BODY) {
				// Drain a bounded remainder so the client can read the answer instead of a reset connection.
				in.skip(MAX_BODY);
				throw new ApiException(413, "TOO_LARGE", "The request body exceeds 32 MB");
			}
			return StandardCharsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(bytes)).toString();
		} catch (CharacterCodingException e) {
			throw ApiException.badRequest("The body is not valid UTF-8");
		}
	}

	private static Object error(String code, String message) {
		return ElementView.object("error", ElementView.object("code", code, "message", message));
	}

	private static Object error(ApiException e) {
		Map<String, Object> error = ElementView.object("code", e.code, "message", e.getMessage());
		error.putAll(e.details);
		Map<String, Object> out = ElementView.object("error", error);
		out.putAll(e.extra);
		return out;
	}

	private static void reply(HttpExchange exchange, int status, Object value) throws IOException {
		byte[] bytes = Json.write(value).getBytes(StandardCharsets.UTF_8);
		exchange.getResponseHeaders().set("Content-Type", "application/json; charset=utf-8");
		exchange.sendResponseHeaders(status, bytes.length);
		try (OutputStream out = exchange.getResponseBody()) {
			out.write(bytes);
		}
	}
}
