package com.adia.sysmlv2.syntax;

import java.util.ArrayList;
import java.util.List;

import com.adia.sysmlv2.model.Diagnostic;
import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.model.Elements;
import com.adia.sysmlv2.model.Expr;
import com.adia.sysmlv2.model.Ref;
import com.adia.sysmlv2.model.SourceFile;

/** Entry point: parses a file with the grammar its extension selects and indexes the result. */
public final class Parsers {
	private Parsers() {
	}

	/**
	 * Parses text that must be exactly one expression.
	 *
	 * @return the expression, or null when the text is anything else
	 */
	public static Expr expression(SourceFile fragment) {
		List<Diagnostic> problems = new ArrayList<>();
		NamespaceParser parser = fragment.isKerml() ? new KermlParser(fragment, problems)
				: new SysmlParser(fragment, problems);
		Expr result = parser.wholeExpression();
		return problems.isEmpty() ? result : null;
	}

	/**
	 * Parses text that must be exactly one name, qualified name or feature chain, optionally
	 * conjugated.
	 *
	 * @return the reference, or null when the text is anything else
	 */
	public static Ref reference(SourceFile fragment) {
		List<Diagnostic> problems = new ArrayList<>();
		NamespaceParser parser = fragment.isKerml() ? new KermlParser(fragment, problems)
				: new SysmlParser(fragment, problems);
		Ref result = parser.wholeReference();
		return problems.isEmpty() ? result : null;
	}

	public static Element parse(SourceFile file, boolean library, List<Diagnostic> diagnostics) {
		Element root = file.isKerml() ? new KermlParser(file, diagnostics).parse()
				: new SysmlParser(file, diagnostics).parse();
		Elements.prepare(root, library);
		return root;
	}
}
