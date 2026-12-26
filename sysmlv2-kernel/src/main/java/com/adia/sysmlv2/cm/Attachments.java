package com.adia.sysmlv2.cm;

import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;

import com.adia.sysmlv2.json.Json;

/** Data the client keeps with a version (charts, layouts). The kernel stores it and never reads it. */
final class Attachments {
	private static final int MAX_BYTES = 16 * 1024 * 1024;

	private Attachments() {
	}

	/** Null stays null: a commit without attachments is stored and hashed as before they existed. */
	static Map<String, Object> of(Object value) {
		if (value == null) return null;
		if (!(value instanceof Map<?, ?> map)) throw CmException.invalid("'attachments' must be an object");
		Map<String, Object> out = new LinkedHashMap<>();
		map.forEach((k, v) -> out.put(String.valueOf(k), v));
		if (Json.write(out).getBytes(StandardCharsets.UTF_8).length > MAX_BYTES) {
			throw new CmException(413, "TOO_LARGE", "The attachments exceed 16 MB");
		}
		return Collections.unmodifiableMap(out);
	}

	/** Three-way merge key by key; a key both sides changed differently is added to the conflicts. */
	static Map<String, Object> merge(Map<String, Object> base, Map<String, Object> ours, Map<String, Object> theirs,
			List<Merge.Conflict> conflicts) {
		if (ours == null && theirs == null) return null;
		Map<String, Object> old = base == null ? Map.of() : base;
		Map<String, Object> mine = ours == null ? Map.of() : ours;
		Map<String, Object> other = theirs == null ? Map.of() : theirs;
		Set<String> keys = new LinkedHashSet<>(mine.keySet());
		keys.addAll(other.keySet());
		Map<String, Object> result = new LinkedHashMap<>();
		for (String key : keys) {
			boolean useMine = same(mine, other, key) || same(other, old, key);
			if (!useMine && !same(mine, old, key)) {
				conflicts.add(new Merge.Conflict("", key, "the attachment was changed differently on both sides"));
				continue;
			}
			Map<String, Object> from = useMine ? mine : other;
			if (from.containsKey(key)) result.put(key, from.get(key));
		}
		return result.isEmpty() ? null : Collections.unmodifiableMap(result);
	}

	private static boolean same(Map<String, Object> a, Map<String, Object> b, String key) {
		return a.containsKey(key) == b.containsKey(key) && Objects.equals(a.get(key), b.get(key));
	}
}
