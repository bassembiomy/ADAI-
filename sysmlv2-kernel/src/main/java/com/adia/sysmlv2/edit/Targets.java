package com.adia.sysmlv2.edit;

import java.util.ArrayList;
import java.util.List;

import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.model.Ref;
import com.adia.sysmlv2.model.SourceFile;
import com.adia.sysmlv2.resolve.Resolver;
import com.adia.sysmlv2.syntax.Parsers;

/** Writes the shortest text that, read in a given scope, denotes a given element. */
final class Targets {
	private Targets() {
	}

	/**
	 * @param qualification 0 tries the shortest name first; 1 writes the fully qualified name
	 */
	static String write(Resolver resolver, Element target, Element scope, String file, int qualification) {
		Fragments fragments = new Fragments(file);
		List<String> segments = new ArrayList<>();
		for (Element e = target; e != null && e.owner != null; e = e.owner) {
			if (e.name == null) throw Edits.invalid("an unnamed element cannot be referenced");
			segments.add(0, fragments.name(e.name));
		}
		if (segments.isEmpty()) throw Edits.invalid("the element cannot be referenced");
		if (qualification == 0) {
			for (int from = segments.size() - 1; from > 0; from--) {
				String candidate = String.join("::", segments.subList(from, segments.size()));
				if (denotes(resolver, candidate, scope, file, target)) return candidate;
			}
		}
		return String.join("::", segments);
	}

	private static boolean denotes(Resolver resolver, String text, Element scope, String file, Element target) {
		Ref ref = Parsers.reference(new SourceFile(file.endsWith(".kerml") ? "n.kerml" : "n.sysml", text));
		return ref != null && resolver.resolve(ref, scope, null) == target;
	}
}
