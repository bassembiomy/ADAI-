package com.adia.sysmlv2.trace;

import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;

import com.adia.sysmlv2.eval.ModelEvaluator;
import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.model.Ref;
import com.adia.sysmlv2.resolve.Workspace;

/** The traceability relationships a model states between its elements. */
final class Model {
	/** A relationship in its reading direction, e.g. satisfier 'satisfies' requirement. */
	record Link(Element source, Element target) {
	}

	final Workspace workspace;

	Model(Workspace workspace) {
		this.workspace = workspace;
	}

	/** The element's user generals, itself first. */
	Set<Element> closure(Element element) {
		List<Element> pending = new ArrayList<>(List.of(element));
		Set<Element> result = new LinkedHashSet<>();
		for (int i = 0; i < pending.size(); i++) {
			Element next = pending.get(i);
			if (next.isLibrary || !result.add(next)) continue;
			pending.addAll(workspace.resolver.generals(next));
		}
		return result;
	}

	private static Element first(List<Ref> refs) {
		return refs.isEmpty() ? null : refs.get(0).target;
	}

	/** The requirement a 'verify' or 'satisfy' usage is about: the referenced one, or itself. */
	static Element subjectRequirement(Element usage) {
		Element referenced = first(usage.references);
		return referenced != null ? referenced : usage;
	}

	/** Satisfier to requirement, for every asserted, not negated 'satisfy'. */
	List<Link> satisfactions() {
		List<Link> result = new ArrayList<>();
		for (Element e : workspace.elements) {
			if (!e.metaclass.equals("SatisfyRequirementUsage") || e.isNegated) continue;
			Element by = null;
			for (Element.End end : e.ends) {
				if (end.role.equals("by") && end.ref.target != null) by = end.ref.target;
			}
			if (by == null && e.owner != null && !e.owner.isNamespaceOnly()) by = e.owner;
			if (by == null) continue;
			for (Element requirement : ModelEvaluator.satisfied(e)) result.add(new Link(by, requirement));
		}
		return result;
	}

	/** Source end to target end of allocations. */
	List<Link> allocations() {
		return links("AllocationUsage");
	}

	private List<Link> links(String metaclass) {
		List<Link> result = new ArrayList<>();
		for (Element e : workspace.elements) {
			if (e.metaclass.equals(metaclass)) result.addAll(ends(e));
		}
		return result;
	}

	/** Every source and target pair of a relationship's ends; 'end' roles follow their order. */
	static List<Link> ends(Element e) {
		List<Element> sources = new ArrayList<>();
		List<Element> targets = new ArrayList<>();
		for (Element.End end : e.ends) {
			Element target = end.ref != null ? end.ref.target : end.element;
			if (target == null) continue;
			if (end.role.equals("source")) sources.add(target);
			else if (end.role.equals("target")) targets.add(target);
			else if (end.role.equals("end")) (sources.isEmpty() ? sources : targets).add(target);
		}
		List<Link> result = new ArrayList<>();
		for (Element source : sources) {
			for (Element target : targets) result.add(new Link(source, target));
		}
		return result;
	}

	private boolean annotatedWith(Element e, String... names) {
		for (Element child : e.children) {
			if (!child.metaclass.startsWith("Metadata") || child.types.isEmpty()) continue;
			Element type = child.types.get(0).target;
			if (type != null && type.isLibrary && List.of(names).contains(type.name)) return true;
		}
		return false;
	}

	/** Refining element to refined element. */
	List<Link> refinements() {
		List<Link> result = new ArrayList<>();
		for (Element e : workspace.elements) {
			if (e.metaclass.equals("Dependency") && annotatedWith(e, "Refinement")) result.addAll(ends(e));
		}
		return result;
	}

	boolean isRefinement(Element dependency) {
		return annotatedWith(dependency, "Refinement");
	}

	boolean isDerivation(Element e) {
		if (!e.metaclass.equals("ConnectionUsage")) return false;
		if (annotatedWith(e, "DerivationMetadata", "derivation")) return true;
		Element derivation = workspace.resolver.find("DerivationConnections::Derivation");
		return derivation != null && workspace.resolver.conforms(e, derivation);
	}

	/** Derived requirement to original requirement. */
	List<Link> derivations() {
		List<Link> result = new ArrayList<>();
		for (Element e : workspace.elements) {
			if (!isDerivation(e)) continue;
			List<Element> originals = new ArrayList<>();
			List<Element> derived = new ArrayList<>();
			for (Element end : e.children) {
				Element target = first(end.references);
				if (target == null) continue;
				if (annotatedWith(end, "OriginalRequirementMetadata", "original")) originals.add(target);
				else if (annotatedWith(end, "DerivedRequirementMetadata", "derive")) derived.add(target);
			}
			if (originals.isEmpty() && derived.isEmpty()) {
				// 'connect original to derived' states the roles by position.
				for (Link link : ends(e)) result.add(new Link(link.target(), link.source()));
			}
			for (Element d : derived) {
				for (Element o : originals) result.add(new Link(d, o));
			}
		}
		return result;
	}
}
