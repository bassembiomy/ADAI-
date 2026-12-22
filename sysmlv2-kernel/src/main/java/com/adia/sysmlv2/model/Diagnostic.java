package com.adia.sysmlv2.model;

public record Diagnostic(String severity, String code, String message, SourceFile file, int start, int end,
		Element element) {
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
