package com.adia.sysmlv2.api;

import java.util.List;

/**
 * One creatable element kind. {@code template} is one member in textual notation with the
 * placeholders {name}, {source} and {target}; {@code title} and {@code description} are what a menu shows.
 */
public record Kind(String kind, String keyword, String metaclass, String label, String group, String language,
		boolean isDefinition, boolean needsEnds, List<String> ownerKinds, String symbol, String template, String title,
		String description) {
}
