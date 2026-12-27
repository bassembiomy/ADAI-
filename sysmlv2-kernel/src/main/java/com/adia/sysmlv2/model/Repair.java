package com.adia.sysmlv2.model;

import java.util.List;

/** A change of the text that removes a message, offered for one click. Offsets are those of a range. */
public record Repair(String label, List<Edit> edits) {
	public record Edit(String file, int start, int end, String text) {
	}

	/** One replacement of a span, in the line-end style of the file. */
	public static Repair replace(String label, SourceFile file, int start, int end, String text) {
		return new Repair(label, List.of(new Edit(file.path, start, end, LineEnds.like(file.text, text))));
	}
}
