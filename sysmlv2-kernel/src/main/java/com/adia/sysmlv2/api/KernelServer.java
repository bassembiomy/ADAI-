package com.adia.sysmlv2.api;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

import com.adia.sysmlv2.cm.CmException;
import com.adia.sysmlv2.cm.Repository;
import com.adia.sysmlv2.cm.Store;
import com.adia.sysmlv2.json.Json;
import com.adia.sysmlv2.library.Library;
import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;

/** Loopback HTTP server: host check, bearer token, body limit, JSON errors. */
public final class KernelServer {
	private static final int MAX_BODY = 32 * 1024 * 1024;
	private static final long STACK_BYTES = 16L * 1024 * 1024;

	private final HttpServer server;
	private final ExecutorService pool;
	private final byte[] authorization;
	private final Router router = new Router();

	public KernelServer(int port, String token, Library library, Path data) throws IOException {
		authorization = ("Bearer " + token).getBytes(StandardCharsets.UTF_8);
		new ModelRoutes(library).register(router);
		new TraceRoutes(library).register(router);
		new CmRoutes(library, new Repository(new Store(data))).register(router);
		int threads = Math.max(2, Math.min(4, Runtime.getRuntime().availableProcessors()));
		pool = Executors.newFixedThreadPool(threads, task -> {
			// Recursive descent and tree walks need more than the default stack for deep but legal input.
			Thread thread = new Thread(null, task, "request", STACK_BYTES);
			thread.setDaemon(true);
			return thread;
		});
		server = HttpServer.create(new InetSocketAddress(InetAddress.getByName("127.0.0.1"), port), 0);
		server.setExecutor(pool);
		server.createContext("/", this::handle);
	}

	public int start() {
		server.start();
		return server.getAddress().getPort();
	}

	public void stop() {
		server.stop(0);
		pool.shutdownNow();
	}

	private void handle(HttpExchange exchange) throws IOException {
		try (exchange) {
			try {
				Object result = dispatch(exchange);
				if (result instanceof Reply custom) {
					custom.headers().forEach(exchange.getResponseHeaders()::set);
					reply(exchange, custom.status(), custom.body());
				} else {
					reply(exchange, 200, result);
				}
			} catch (CmException e) {
				reply(exchange, e.status, error(new ApiException(e.status, e.code, e.getMessage())));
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
		String supplied = exchange.getRequestHeaders().getFirst("Authorization");
		if (supplied == null || !MessageDigest.isEqual(supplied.getBytes(StandardCharsets.UTF_8), authorization)) {
			throw new ApiException(401, "UNAUTHORIZED", "Missing or wrong token");
		}
		String path = exchange.getRequestURI().getRawPath();
		Router.Match match = router.find(exchange.getRequestMethod(), path);
		return match.handler().apply(
				Request.of(path, match.params(), exchange.getRequestURI().getRawQuery(), body(exchange)));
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
