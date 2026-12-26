package com.adia.sysmlv2.cm;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.ArrayList;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.regex.Pattern;

import com.adia.sysmlv2.json.Json;
import com.adia.sysmlv2.model.SourceFile;

/**
 * JSON form of commits and project state. The SHA-256 is taken over the form rebuilt from the decoded
 * fields in a fixed order, so any change of content is detected on load.
 */
final class Codec {
	private static final Pattern UUID_TEXT = Pattern
			.compile("[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}");

	private Codec() {
	}

	/** Ids name files, so nothing but a UUID is ever accepted. */
	static boolean isId(Object value) {
		return value instanceof String s && UUID_TEXT.matcher(s).matches();
	}

	static Map<String, Object> encode(Commit commit) {
		Map<String, Object> out = body(commit);
		out.put("sha256", hash(out));
		return out;
	}

	private static Map<String, Object> body(Commit c) {
		Map<String, Object> out = new LinkedHashMap<>();
		out.put("id", c.id());
		out.put("created", c.created());
		out.put("description", c.description());
		out.put("author", c.author());
		out.put("previous", c.previous());
		out.put("files", c.files().stream().map(f -> pairs("path", f.path, "text", f.text)).toList());
		if (c.attachments() != null) out.put("attachments", c.attachments());
		return out;
	}

	static Commit decodeCommit(Object json) {
		Map<?, ?> map = object(json);
		List<String> previous = new ArrayList<>();
		for (Object id : array(map.get("previous"))) previous.add(id(id));
		List<SourceFile> files = new ArrayList<>();
		for (Object item : array(map.get("files"))) {
			Map<?, ?> file = object(item);
			files.add(new SourceFile(string(file.get("path")), string(file.get("text"))));
		}
		Commit commit = new Commit(id(map.get("id")), string(map.get("created")), string(map.get("description")),
				string(map.get("author")), List.copyOf(previous), List.copyOf(files),
				Attachments.of(map.get("attachments")));
		verify(body(commit), map.get("sha256"));
		return commit;
	}

	static Map<String, Object> encode(ProjectState state) {
		Map<String, Object> out = body(state);
		out.put("sha256", hash(out));
		return out;
	}

	private static Map<String, Object> body(ProjectState s) {
		Map<String, Object> out = new LinkedHashMap<>();
		out.put("id", s.id);
		out.put("name", s.name);
		out.put("description", s.description);
		out.put("created", s.created);
		out.put("defaultBranch", s.defaultBranch);
		out.put("branches", s.branches.values().stream()
				.map(b -> pairs("id", b.id(), "name", b.name(), "head", b.head(), "created", b.created())).toList());
		out.put("tags", s.tags.values().stream()
				.map(t -> pairs("id", t.id(), "name", t.name(), "commit", t.commit(), "created", t.created())).toList());
		out.put("queries", new ArrayList<>(s.queries.values()));
		out.put("commits", s.commits);
		return out;
	}

	static ProjectState decodeState(Object json) {
		Map<?, ?> map = object(json);
		ProjectState state = new ProjectState(id(map.get("id")), string(map.get("name")),
				string(map.get("description")), string(map.get("created")), id(map.get("defaultBranch")));
		for (Object item : array(map.get("branches"))) {
			Map<?, ?> b = object(item);
			state.branches.put(id(b.get("id")), new ProjectState.Branch(id(b.get("id")), string(b.get("name")),
					b.get("head") == null ? null : id(b.get("head")), string(b.get("created"))));
		}
		for (Object item : array(map.get("tags"))) {
			Map<?, ?> t = object(item);
			state.tags.put(id(t.get("id")), new ProjectState.Tag(id(t.get("id")), string(t.get("name")),
					id(t.get("commit")), string(t.get("created"))));
		}
		for (Object item : array(map.get("queries"))) {
			Map<String, Object> query = new LinkedHashMap<>();
			object(item).forEach((k, v) -> query.put(String.valueOf(k), v));
			state.queries.put(id(query.get("@id")), query);
		}
		for (Object commit : array(map.get("commits"))) state.commits.add(id(commit));
		verify(body(state), map.get("sha256"));
		return state;
	}

	static Map<String, Object> pairs(Object... keysAndValues) {
		Map<String, Object> out = new LinkedHashMap<>();
		for (int i = 0; i < keysAndValues.length; i += 2) out.put((String) keysAndValues[i], keysAndValues[i + 1]);
		return out;
	}

	private static String hash(Object value) {
		try {
			MessageDigest digest = MessageDigest.getInstance("SHA-256");
			return HexFormat.of().formatHex(digest.digest(Json.write(value).getBytes(StandardCharsets.UTF_8)));
		} catch (NoSuchAlgorithmException e) {
			throw new IllegalStateException("SHA-256 is not available", e);
		}
	}

	private static void verify(Object body, Object hash) {
		if (!hash(body).equals(hash)) throw CmException.invalid("the content does not match its SHA-256");
	}

	static Map<?, ?> object(Object value) {
		if (value instanceof Map<?, ?> map) return map;
		throw CmException.invalid("an object is expected");
	}

	static List<?> array(Object value) {
		if (value instanceof List<?> list) return list;
		throw CmException.invalid("an array is expected");
	}

	private static String string(Object value) {
		if (value instanceof String s) return s;
		throw CmException.invalid("a string is expected");
	}

	private static String id(Object value) {
		if (isId(value)) return (String) value;
		throw CmException.invalid("an id must be a UUID");
	}
}
