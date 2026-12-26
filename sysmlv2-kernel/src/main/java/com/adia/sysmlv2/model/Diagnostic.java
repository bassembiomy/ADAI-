package com.adia.sysmlv2.model;

import java.util.List;

/**
 * A message about the model; {@code fix} is a repair specific to it, or null for the general one, and
 * {@code repairs} are the changes of the text offered for it, the best first.
 */
public record Diagnostic(String severity, String code, String message, SourceFile file, int start, int end,
		Element element, String fix, List<Repair> repairs) {
	public Diagnostic(String severity, String code, String message, SourceFile file, int start, int end,
			Element element) {
		this(severity, code, message, file, start, end, element, null, List.of());
	}

	public Diagnostic withFix(String specific) {
		return new Diagnostic(severity, code, message, file, start, end, element, specific, repairs);
	}

	public Diagnostic withRepairs(List<Repair> offered) {
		return new Diagnostic(severity, code, message, file, start, end, element, fix, offered);
	}

	public static Diagnostic error(String code, String message, SourceFile file, int start, int end, Element element) {
		return new Diagnostic("error", code, message, file, start, end, element);
	}

	public static Diagnostic warning(String code, String message, Element element) {
		return new Diagnostic("warning", code, message, element.file, element.start, element.end, element);
	}

	public static Diagnostic info(String code, String message, Element element) {
		return new Diagnostic("info", code, message, element.file, element.start, element.end, element);
	}
}
