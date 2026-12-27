package com.adia.sysmlv2.validate;

import java.util.List;

import com.adia.sysmlv2.model.Diagnostic;
import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.model.Ref;
import com.adia.sysmlv2.model.Words;
import com.adia.sysmlv2.resolve.Workspace;

abstract class Rules {
	protected final Workspace workspace;

	Rules(Workspace workspace) {
		this.workspace = workspace;
	}

	protected void error(String code, String message, Element element) {
		int start = element.nameStart >= 0 ? element.nameStart : element.start;
		int end = element.nameStart >= 0 ? element.nameEnd : element.end;
		workspace.diagnostics.add(Diagnostic.error(code, message, element.file, start, end, element));
	}

	protected void error(String code, String message, Element element, Ref at) {
		workspace.diagnostics.add(Diagnostic.error(code, message, element.file, at.start(), at.end(), element));
	}

	protected void warning(String code, String message, Element element) {
		int start = element.nameStart >= 0 ? element.nameStart : element.start;
		int end = element.nameStart >= 0 ? element.nameEnd : element.end;
		workspace.diagnostics.add(new Diagnostic("warning", code, message, element.file, start, end, element));
	}

	protected void warning(String code, String message, Element element, Ref at) {
		workspace.diagnostics.add(new Diagnostic("warning", code, message, element.file, at.start(), at.end(), element));
	}

	/** A warning or information at the element's name, with a repair specific to it. */
	protected void report(String severity, String code, String message, Element element, String fix) {
		int start = element.nameStart >= 0 ? element.nameStart : element.start;
		int end = element.nameStart >= 0 ? element.nameEnd : element.end;
		workspace.diagnostics.add(new Diagnostic(severity, code, message, element.file, start, end, element, fix, List.of()));
	}

	protected static String label(Element e) {
		return e.name != null ? "'" + e.name + "'" : Words.kind(e.metaclass);
	}
}
