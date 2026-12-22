package com.adia.sysmlv2.model;

import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

/**
 * Qualified names and name-based ids of the ownership path, so equal text yields equal ids.
 * An effective name already taken by an earlier or declared sibling gives no qualified name.
 */
public final class Ids {
	private Ids() {
	}

	public static void assign(Element root) {
		assignFiles(List.of(root));
	}

	/** Assigns ids over several files at once, keeping equally named roots distinct. */
	public static void assignFiles(List<Element> roots) {
		Map<String, Integer> seen = new HashMap<>();
		Set<String> taken = new HashSet<>();
		for (Element root : roots) {
			root.id = uuid(root.file.path);
			members(root, "", root.file.isKerml() ? "k" : "s", seen, taken);
		}
	}

	private static void members(Element owner, String ownerName, String ownerPath, Map<String, Integer> seen,
			Set<String> taken) {
		for (Element child : owner.children) {
			if (child.declaredName != null) taken.add(ownerPath + "/" + child.declaredName);
		}
		for (Element child : owner.children) {
			String step = child.name != null ? child.name : "@" + child.metaclass;
			String key = ownerPath + "/" + step;
			int index = seen.merge(key, 1, Integer::sum);
			boolean duplicate = index > 1;
			boolean shadowed = child.declaredName == null && taken.contains(key);
			String path = ownerPath + "/" + step + (duplicate || child.name == null ? "#" + index : "")
					+ (shadowed ? "~" : "");
			child.id = uuid(path);
			child.qualifiedName = qualified(ownerName, child, duplicate || shadowed);
			members(child, child.qualifiedName, path, seen, taken);
		}
	}

	private static String qualified(String ownerName, Element child, boolean hidden) {
		if (child.name == null || hidden && child.declaredName == null) return null;
		if (ownerName == null) return null;
		String own = quote(child.name);
		return ownerName.isEmpty() ? own : ownerName + "::" + own;
	}

	/** The name as written in source: bare if it is a basic name, quoted otherwise. */
	public static String quote(String name) {
		boolean basic = !name.isEmpty() && name.chars().allMatch(c -> c == '_' || c < 128 && Character.isLetterOrDigit(c))
				&& !Character.isDigit(name.charAt(0));
		if (basic) return name;
		StringBuilder out = new StringBuilder("'");
		for (int i = 0; i < name.length(); i++) {
			char c = name.charAt(i);
			switch (c) {
				case '\'' -> out.append("\\'");
				case '\\' -> out.append("\\\\");
				case '\n' -> out.append("\\n");
				case '\r' -> out.append("\\r");
				case '\t' -> out.append("\\t");
				default -> out.append(c);
			}
		}
		return out.append('\'').toString();
	}

	private static String uuid(String path) {
		return UUID.nameUUIDFromBytes(path.getBytes(StandardCharsets.UTF_8)).toString();
	}
}
