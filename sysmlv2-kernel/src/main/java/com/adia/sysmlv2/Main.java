package com.adia.sysmlv2;

import java.io.IOException;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

import com.adia.sysmlv2.api.KernelServer;
import com.adia.sysmlv2.json.Json;
import com.adia.sysmlv2.library.Library;

/** Starts the kernel; it lives until the parent process closes standard input. */
public final class Main {
	private static final String USAGE = "usage: --port <n> --library <dir> --adia-library <dir> --data <dir>";

	private Main() {
	}

	public static void main(String[] args) throws IOException {
		Map<String, String> options = new HashMap<>();
		for (int i = 0; i + 1 < args.length; i += 2) options.put(args[i], args[i + 1]);
		String token = System.getenv("ADIA_KERNEL_TOKEN");
		if (token == null || token.isBlank()) fail("ADIA_KERNEL_TOKEN is not set");
		if (!options.containsKey("--library") || !options.containsKey("--data")) fail(USAGE);
		List<Path> libraries = new ArrayList<>();
		libraries.add(Path.of(options.get("--library")));
		if (options.containsKey("--adia-library")) libraries.add(Path.of(options.get("--adia-library")));

		KernelServer server = new KernelServer(Integer.parseInt(options.getOrDefault("--port", "0")), token,
				Library.load(libraries), Path.of(options.get("--data")));
		int port = server.start();
		Map<String, Object> ready = new java.util.LinkedHashMap<>();
		ready.put("event", "ready");
		ready.put("port", port);
		ready.put("version", Version.NUMBER);
		System.out.println(Json.write(ready));
		System.out.flush();

		while (System.in.read() >= 0) {
			// Input is ignored; only its end matters.
		}
		server.stop();
		System.exit(0);
	}

	private static void fail(String message) {
		System.err.println(message);
		System.exit(2);
	}
}
