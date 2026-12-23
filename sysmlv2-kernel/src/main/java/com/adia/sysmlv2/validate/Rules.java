package com.adia.sysmlv2.validate;

import com.adia.sysmlv2.model.Diagnostic;
import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.model.Ref;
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

	protected static String label(Element e) {
		return e.name != null ? "'" + e.name + "'" : e.metaclass;
	}
}
