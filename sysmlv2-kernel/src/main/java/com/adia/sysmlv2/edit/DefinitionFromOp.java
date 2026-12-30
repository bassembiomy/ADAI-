package com.adia.sysmlv2.edit;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;

import com.adia.sysmlv2.api.ApiException;
import com.adia.sysmlv2.api.Kind;
import com.adia.sysmlv2.api.KindCatalogue;
import com.adia.sysmlv2.model.Element;

/** Makes the definition of a usage that has none: the members move into it and the usage is defined by it. */
final class DefinitionFromOp {
	private final EditContext context;

	DefinitionFromOp(EditContext context) {
		this.context = context;
	}

	EditResult run(Map<?, ?> op) {
		Element e = context.target(op, "id");
		Placement.requireParsed(context.before, e);
		String name = new Fragments(e.file.path).name(Edits.requiredString(op, "name"));
		if (!e.types.isEmpty()) {
			throw cannot("It is already defined by '" + e.types.get(0).text + "'.",
					"Open that definition and change it there.");
		}
		Kind kind = e.role != null || !e.metaclass.endsWith("Usage") ? null : definitionKind(e.metaclass);
		if (kind == null) {
			throw cannot("There is no kind of definition for this element.", "Choose a part, item, action or the like.");
		}
		int head = e.typingEnd >= 0 ? e.typingEnd : e.multiplicity != null ? e.multiplicity.end : e.nameEnd;
		if (e.declaredName == null || head < 0) throw cannot("It has no name.", "Name it first.");

		Element outer = e;
		while (outer.owner.owner != null && (outer.owner.isDefinition() || outer.owner.isFeature())) outer = outer.owner;
		String wanted = Edits.requiredString(op, "name");
		if (outer.owner.index != null && outer.owner.index.containsKey(wanted)) {
			throw Placement.refused("NAME_CONFLICT", "the name is taken",
					"There is already a member named '" + wanted + "' beside it.", "Choose another name.");
		}
		String text = e.file.text;
		String definition = kind.keyword() + " " + name;
		List<Splice> splices = new ArrayList<>();
		splices.add(new Splice(e.file.path, head, head, " : " + name));
		if (e.bodyStart >= 0) {
			String indent = Layout.indentAt(text, e.start);
			definition += " " + text.substring(e.bodyStart - 1, e.bodyEnd + 1).replace("\n" + indent, "\n")
					.replace("\r\n", "\n");
			int from = e.bodyStart - 1;
			while (from > 0 && Character.isWhitespace(text.charAt(from - 1))) from--;
			splices.add(new Splice(e.file.path, from, e.bodyEnd + 1, ";"));
		} else {
			definition += ";";
		}
		String indent = Layout.indentAt(text, outer.start);
		int at = Placement.ownLines(outer) ? Layout.lineStart(text, outer.start) : outer.start;
		String lead = at == outer.start ? "" : indent;
		splices.add(new Splice(e.file.path, at, at, lead + definition.replace("\n", "\n" + indent)
				+ (at == outer.start ? " " : "\n")));

		Snapshot after = context.apply(splices);
		return retarget(e, after, wanted, kind);
	}

	private static Kind definitionKind(String usage) {
		String metaclass = usage.substring(0, usage.length() - "Usage".length()) + "Definition";
		return KindCatalogue.kinds().stream().filter(k -> k.metaclass().equals(metaclass)).findFirst().orElse(null);
	}

	private static ApiException cannot(String reason, String fix) {
		return Placement.refused("INVALID_EDIT", "a definition cannot be made from this element", reason, fix);
	}

	/** Every reference still has to resolve, to the member where it is now. */
	private EditResult retarget(Element e, Snapshot after, String name, Kind kind) {
		Element made = after.all.stream()
				.filter(x -> x.file.path.equals(e.file.path) && x.metaclass.equals(kind.metaclass())
						&& name.equals(x.declaredName))
				.findFirst().orElseThrow(() -> cannot("The definition cannot be written there.",
						"Add a definition from the model tree of a package, then choose it under 'Defined by'."));
		if (made.children.size() != e.children.size()) {
			throw cannot("The members cannot be moved into a definition unchanged.",
					"Add an empty definition from the model tree, choose it under 'Defined by', and move the members to it there.");
		}
		Snapshot current = after;
		Element definition = made;
		for (int qualification = 0; qualification <= 1; qualification++) {
			Map<Element, Element> pairs = pairs(e, current, definition);
			List<References.Broken> broken = References.broken(context.before, current, pairs,
					pairs.get(e));
			if (broken.isEmpty()) {
				Placement.requireNoNewError(context.before, current, "NAME_CONFLICT");
				return EditContext.result(current, definition.id, References.idMap(pairs, context.before));
			}
			List<Splice> splices = new ArrayList<>();
			for (References.Broken b : broken) {
				if (b.wanted() == null) break;
				List<com.adia.sysmlv2.model.Ref.Segment> step = b.step();
				splices.add(new Splice(b.writer().file.path, step.get(0).start, step.get(step.size() - 1).end,
						Targets.write(current.workspace.resolver, b.wanted(),
								com.adia.sysmlv2.resolve.Resolver.referenceScope(b.writer()), b.writer().file.path,
								qualification)));
			}
			int position = current.ordinal(definition);
			current = context.apply(current, splices);
			definition = current.all.get(position);
		}
		throw cannot("A reference to one of its members would no longer resolve.",
				"Change the referring element first.");
	}

	/** The members are those of the new definition; the usage and everything else keep their order. */
	private Map<Element, Element> pairs(Element e, Snapshot after, Element definition) {
		List<Element> olds = new ArrayList<>();
		for (Element child : e.children) olds.addAll(Placement.subtree(child));
		List<Element> news = new ArrayList<>();
		for (Element child : definition.children) news.addAll(Placement.subtree(child));
		Map<Element, Element> result = new java.util.IdentityHashMap<>();
		References.pair(olds, news, result);
		List<Element> restBefore = context.before.all.stream().filter(x -> !olds.contains(x)).toList();
		List<Element> restAfter = after.all.stream().filter(x -> !news.contains(x) && x != definition).toList();
		References.pair(restBefore, restAfter, result);
		return result;
	}
}
