package com.adia.sysmlv2.syntax;

import java.util.List;

import com.adia.sysmlv2.model.Diagnostic;
import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.model.Elements;
import com.adia.sysmlv2.model.SourceFile;

/** Entry point: parses a file with the grammar its extension selects and indexes the result. */
public final class Parsers {
	private Parsers() {
	}

	public static Element parse(SourceFile file, boolean library, List<Diagnostic> diagnostics) {
		Element root = file.isKerml() ? new KermlParser(file, diagnostics).parse()
				: new SysmlParser(file, diagnostics).parse();
		Elements.prepare(root, library);
		return root;
	}
}
