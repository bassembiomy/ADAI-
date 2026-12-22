package com.adia.sysmlv2.model;

import java.util.stream.Collectors;

/** The text of an element's documentation without comment markers. */
public final class Docs {
	private Docs() {
	}

	public static String of(Element e) {
		for (Element child : e.children) {
			if (child.metaclass.equals("Documentation")) return clean(child.body);
		}
		return null;
	}

	public static String clean(String comment) {
		if (comment == null) return null;
		String inner = comment.startsWith("/*") ? comment.substring(2) : comment;
		if (inner.endsWith("*/")) inner = inner.substring(0, inner.length() - 2);
		return inner.lines().map(line -> line.strip().replaceFirst("^\\*(\\s|$)", "")).collect(Collectors.joining("\n"))
				.strip();
	}
}
