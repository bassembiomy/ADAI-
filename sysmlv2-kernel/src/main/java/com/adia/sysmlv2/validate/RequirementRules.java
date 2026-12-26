package com.adia.sysmlv2.validate;

import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;

import com.adia.sysmlv2.model.Diagnostic;
import com.adia.sysmlv2.model.Docs;
import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.model.Ids;
import com.adia.sysmlv2.model.Ref;
import com.adia.sysmlv2.model.Repair;
import com.adia.sysmlv2.resolve.Workspace;

/** Requirement identifiers, "shall" statements and traceability. */
final class RequirementRules extends Rules {
	private static final Pattern SHALL = Pattern.compile("\\bshall\\b", Pattern.CASE_INSENSITIVE);

	private final Set<String> ids = new HashSet<>();
	private final Set<Element> satisfied = new HashSet<>();
	private final Set<Element> verified = new HashSet<>();
	/** Requirements without an id, by the place of their message. */
	private final Map<Integer, Element> unnumbered = new LinkedHashMap<>();

	RequirementRules(Workspace workspace) {
		super(workspace);
	}

	void run() {
		for (Element e : workspace.elements) {
			if (e.metaclass.equals("SatisfyRequirementUsage")) collect(e, satisfied);
			else if ("verify".equals(e.role)) collect(e, verified);
		}
		// Ids of used libraries are taken first, so that a clash is reported where it can be repaired.
		for (boolean library : new boolean[] { true, false }) {
			for (Element e : workspace.elements) {
				if (e.inUsedLibrary() == library && isRequirement(e)) check(e);
			}
		}
		offerIds();
	}

	/** Offers each requirement without an id the next one of the pattern in use. */
	private void offerIds() {
		if (unnumbered.isEmpty()) return;
		List<Element> requirements = workspace.elements.stream()
				.filter(e -> e.metaclass.startsWith("Requirement") && !e.inUsedLibrary()).toList();
		RequirementIds numbering = new RequirementIds(requirements);
		Set<String> taken = new HashSet<>();
		for (Element e : workspace.elements) {
			if (e.declaredShortName != null) taken.add(e.declaredShortName);
		}
		unnumbered.forEach((at, e) -> {
			if (e.nameStart < 0) return;
			String id = numbering.next(e, taken);
			Diagnostic d = workspace.diagnostics.get(at);
			workspace.diagnostics.set(at, d.withRepairs(List.of(Repair.replace("Give " + label(e) + " the id '" + id + "'",
					e.file, e.nameStart, e.nameStart, "<" + quoted(id) + "> "))));
		});
	}

	/** A short name between quotes, as ids are written. */
	private static String quoted(String id) {
		String written = Ids.quote(id);
		return written.startsWith("'") ? written : "'" + written + "'";
	}

	private static void collect(Element usage, Set<Element> into) {
		for (Ref ref : usage.references) into.add(ref.target);
		if (usage.references.isEmpty()) into.add(usage);
	}

	/** A declared requirement, as opposed to an objective, a reference to one or a redefinition. */
	private static boolean isRequirement(Element e) {
		boolean kind = e.metaclass.equals("RequirementUsage") || e.metaclass.equals("RequirementDefinition");
		return kind && e.role == null && e.declaredName != null && e.references.isEmpty() && e.redefines.isEmpty();
	}

	private void check(Element e) {
		if (e.declaredShortName == null) {
			if (!e.inUsedLibrary()) unnumbered.put(workspace.diagnostics.size(), e);
			warn("REQUIREMENT_ID_MISSING", label(e) + " has no requirement id", e);
		} else if (!ids.add(e.declaredShortName)) {
			error("REQUIREMENT_ID_DUPLICATE", "requirement id '" + e.declaredShortName + "' is already used", e);
		}
		String text = statement(e, new HashSet<>());
		if (text == null || text.isBlank()) {
			warn("REQUIREMENT_TEXT_MISSING", label(e) + " has no requirement text", e);
		} else if (!SHALL.matcher(text).find()) {
			warn("REQUIREMENT_SHALL", "the text of " + label(e) + " has no \"shall\" statement", e);
		}
		if (e.metaclass.equals("RequirementUsage")) traceability(e);
	}

	private void traceability(Element e) {
		if (!satisfied.contains(e)) info("REQUIREMENT_UNSATISFIED", label(e) + " is not satisfied by any element", e);
		if (!verified.contains(e)) info("REQUIREMENT_UNVERIFIED", label(e) + " is not verified by any case", e);
	}

	private String statement(Element e, Set<Element> seen) {
		String own = Docs.of(e);
		if (own != null || !seen.add(e)) return own;
		for (Element general : workspace.resolver.generals(e)) {
			if (general.isLibrary) continue;
			String inherited = statement(general, seen);
			if (inherited != null) return inherited;
		}
		return null;
	}

	private void warn(String code, String message, Element e) {
		workspace.diagnostics.add(Diagnostic.warning(code, message, e));
	}

	private void info(String code, String message, Element e) {
		workspace.diagnostics.add(Diagnostic.info(code, message, e));
	}
}
