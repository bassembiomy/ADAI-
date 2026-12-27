package com.adia.sysmlv2.validate;

import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.IdentityHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;

import com.adia.sysmlv2.model.Diagnostic;
import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.model.Ref;
import com.adia.sysmlv2.model.SourceFile;
import com.adia.sysmlv2.resolve.Workspace;

/**
 * Removes the remarks that a syntax error or an unresolved name can have caused: what could be missing
 * or unconnected only because a part of the text was not understood is not reported as such.
 */
final class FollowUps {
	private static final Set<String> BEHAVIOR = Set.of("STATE_NO_INITIAL", "STATE_UNREACHABLE", "STATE_DEAD_END",
			"ACTION_UNREACHABLE");

	private final Workspace workspace;
	/** For each file with a syntax error, where the elements that may be affected begin. */
	private final Map<SourceFile, Integer> broken = new HashMap<>();
	private boolean unknownType;
	private boolean unknownEnd;
	private boolean unknownTrace;
	/** Elements with an unresolved name, their owners, and behaviours whose order is incomplete. */
	private final Set<Element> touched = Collections.newSetFromMap(new IdentityHashMap<>());
	private final Set<Element> disordered = Collections.newSetFromMap(new IdentityHashMap<>());

	FollowUps(Workspace workspace) {
		this.workspace = workspace;
	}

	void run() {
		for (Diagnostic d : workspace.diagnostics) {
			if (d.code().equals("SYNTAX")) syntax(d);
			else if ((d.code().equals("UNRESOLVED") || d.code().equals("REDEFINITION")) && d.element() != null) {
				unresolved(d);
			}
		}
		Set<List<Object>> said = new HashSet<>();
		workspace.diagnostics.removeIf(d -> isRemark(d) && (follows(d)
				// The same remark about two members of one owner, as for a double name, is made once.
				|| d.element() != null && !said.add(List.of(d.code(), d.message(), d.element().owner))));
	}

	private static boolean isRemark(Diagnostic d) {
		Advice.Entry advice = Advice.of(d.code());
		return advice != null && (advice.category().equals("completeness") || advice.category().equals("method"));
	}

	private void syntax(Diagnostic d) {
		int from = 0;
		for (Element e : workspace.elements) {
			// The innermost body around the error: elements are in document order.
			if (e.file == d.file() && e.bodyStart >= 0 && e.bodyStart <= d.start() && d.start() <= e.bodyEnd) {
				from = e.start;
			}
		}
		broken.merge(d.file(), from, Math::min);
	}

	private void unresolved(Diagnostic d) {
		Element e = d.element();
		unknownType |= at(e.types, d) || e.isDefinition() && at(e.specializes, d);
		boolean connector = e.ends.stream().anyMatch(end -> end.ref != null && covers(end.ref, d));
		if (connector) {
			unknownEnd = true;
			for (Element up = e.owner; up != null && !up.isNamespaceOnly(); up = up.owner) disordered.add(up);
		}
		unknownTrace |= e.metaclass.equals("SatisfyRequirementUsage") || "verify".equals(e.role);
		for (Element up = e; up != null && !up.isNamespaceOnly(); up = up.owner) touched.add(up);
	}

	private static boolean at(List<Ref> refs, Diagnostic d) {
		return refs.stream().anyMatch(r -> covers(r, d));
	}

	private static boolean covers(Ref ref, Diagnostic d) {
		return ref.start() <= d.start() && d.end() <= ref.end();
	}

	private boolean follows(Diagnostic d) {
		Element e = d.element();
		if (!broken.isEmpty()) {
			if (e == null || Advice.of(d.code()).category().equals("method") && d.code().startsWith("METHOD_NO_")) {
				return true;
			}
			Integer from = broken.get(e.file);
			if (from != null && e.end > from) return true;
			if (d.code().equals("PORT_UNCONNECTED")) return true;
			if (d.code().equals("DEFINITION_UNUSED") && namedInBrokenText(e)) return true;
		}
		if (d.code().equals("DEFINITION_UNUSED")) return unknownType;
		if (d.code().equals("PORT_UNCONNECTED") && unknownEnd) return true;
		if (unknownTrace && (d.code().equals("REQUIREMENT_UNSATISFIED") || d.code().equals("REQUIREMENT_UNVERIFIED"))) {
			return true;
		}
		if (e == null) return false;
		if (BEHAVIOR.contains(d.code())) {
			for (Element up = e; up != null; up = up.owner) {
				if (disordered.contains(up)) return true;
			}
		}
		return touched.contains(e);
	}

	private boolean namedInBrokenText(Element definition) {
		Pattern name = Pattern.compile("\\b" + Pattern.quote(definition.name) + "\\b");
		List<Map.Entry<SourceFile, Integer>> files = new ArrayList<>(broken.entrySet());
		return files.stream().anyMatch(f -> name.matcher(f.getKey().text).find(f.getValue()));
	}
}
