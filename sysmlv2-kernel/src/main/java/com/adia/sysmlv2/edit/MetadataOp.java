package com.adia.sysmlv2.edit;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;

import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.model.Ref;
import com.adia.sysmlv2.model.SourceFile;
import com.adia.sysmlv2.syntax.Parsers;

/** Adds, replaces and removes the metadata usages owned by an element. */
final class MetadataOp {
	private final EditContext context;

	MetadataOp(EditContext context) {
		this.context = context;
	}

	/** The text of a metadata usage. */
	static String usage(String type, Object values, Fragments fragments) {
		return "metadata " + type + body(values, fragments);
	}

	private static String body(Object values, Fragments fragments) {
		if (values != null && !(values instanceof Map<?, ?>)) throw Edits.invalid("'values' must be an object");
		if (values == null || ((Map<?, ?>) values).isEmpty()) return ";";
		StringBuilder out = new StringBuilder(" {");
		for (Map.Entry<?, ?> entry : ((Map<?, ?>) values).entrySet()) {
			out.append(' ').append(fragments.name(String.valueOf(entry.getKey()))).append(" = ")
					.append(value(entry.getValue(), fragments)).append(';');
		}
		return out.append(" }").toString();
	}

	private static String value(Object value, Fragments fragments) {
		if (value instanceof String s) return Fragments.string(s);
		if (value instanceof Boolean || value instanceof Long || value instanceof Integer) return value.toString();
		if (value instanceof Double d && Double.isFinite(d)) return d.toString();
		if (value instanceof Map<?, ?> map && map.get("expr") instanceof String x) return fragments.expression(x);
		throw Edits.invalid("a metadata value must be a string, number, boolean or {expr}");
	}

	EditResult set(Map<?, ?> op) {
		Element e = context.element(op, "id");
		Element definition = definition(e, op);
		requireWritable(e, definition);
		if (usages(e, definition).isEmpty()) {
			List<Element> applied = appliedAbout(e, definition);
			// A usage shared with other elements is detached below and replaced by an owned one.
			if (!applied.isEmpty() && applied.get(0).otherRefs.size() == 1) return setApplied(e, applied, op);
		}
		for (int qualification = 0; qualification <= 1; qualification++) {
			Operands operands = new Operands(context, e, e.file.path, qualification);
			String type = Targets.write(context.before.workspace.resolver, definition, e, e.file.path, qualification);
			String member = usage(type, op.get("values"), new Fragments(e.file.path));
			List<Element> existing = usages(e, definition);
			List<Splice> splices = new ArrayList<>(detach(appliedAbout(e, definition), e));
			if (existing.isEmpty()) {
				splices.add(Layout.into(e, member, false).splice());
			} else {
				Element first = existing.get(0);
				splices.add(new Splice(first.file.path, first.start, first.end, member));
				existing.stream().skip(1).forEach(x -> splices.add(Layout.removal(x)));
			}
			Snapshot after = context.apply(splices);
			Element now = after.element(e.id);
			if (now == null) throw Edits.invalid("the edit would change the element itself");
			if (appliedAbout(e, definition).isEmpty()) EditContext.requireUnchanged(context.before, e, after, now);
			List<Element> written = usages(now, definition);
			if (written.size() == 1 && operands.resolvedWithin(written.get(0))) {
				return EditContext.result(after, null, null);
			}
		}
		throw Edits.refused("UNRESOLVED", "the metadata type cannot be referenced from here");
	}

	/** Rewrites the values of a usage that annotates the element from elsewhere. */
	private EditResult setApplied(Element e, List<Element> applied, Map<?, ?> op) {
		Element usage = applied.get(0);
		String body = body(op.get("values"), new Fragments(usage.file.path));
		int start = usage.bodyStart >= 0 ? usage.bodyStart - 1 : usage.end - 1;
		while (start > 0 && usage.file.text.charAt(start - 1) == ' ') start--;
		List<Splice> splices = new ArrayList<>(detach(applied.subList(1, applied.size()), e));
		splices.add(new Splice(usage.file.path, start, usage.end, body));
		return EditContext.result(context.apply(splices), null, null);
	}

	EditResult remove(Map<?, ?> op) {
		Element e = context.element(op, "id");
		Element definition = definition(e, op);
		requireWritable(e, definition);
		List<Element> owned = usages(e, definition);
		List<Element> applied = appliedAbout(e, definition);
		if (owned.isEmpty() && applied.isEmpty()) throw Edits.invalid("the element has no such metadata");
		List<Splice> splices = new ArrayList<>(owned.stream().map(Layout::removal).toList());
		splices.addAll(detach(applied, e));
		Snapshot after = context.apply(splices);
		if (applied.isEmpty()) {
			EditContext.requireUnchanged(context.before, e, after, after.element(e.id));
		}
		return EditContext.result(after, null, null);
	}

	/** Metadata of a library element can only be changed where the model itself applies it from outside. */
	private void requireWritable(Element e, Element definition) {
		if (e.inUsedLibrary() && appliedAbout(e, definition).stream().allMatch(Element::inUsedLibrary)) {
			throw EditEngine.readOnly(e.file.path);
		}
	}

	/** Usages elsewhere that name the element after 'about'. */
	private List<Element> appliedAbout(Element target, Element definition) {
		return context.before.workspace.elements.stream()
				.filter(c -> isUsageOf(c, definition) && c.otherRefs.stream().anyMatch(r -> r.target == target))
				.toList();
	}

	/** Stops the usages annotating the element: the usage goes if it annotates nothing else. */
	private static List<Splice> detach(List<Element> applied, Element target) {
		List<Splice> splices = new ArrayList<>();
		for (Element usage : applied) {
			List<Ref> about = usage.otherRefs;
			if (about.stream().allMatch(r -> r.target == target)) {
				splices.add(Layout.removal(usage));
				continue;
			}
			for (int i = 0; i < about.size(); i++) {
				if (about.get(i).target != target) continue;
				int start = i == 0 ? about.get(0).start() : about.get(i - 1).end();
				int end = i == 0 ? about.get(1).start() : about.get(i).end();
				splices.add(new Splice(usage.file.path, start, end, ""));
			}
		}
		return splices;
	}

	private Element definition(Element scope, Map<?, ?> op) {
		String type = Edits.requiredString(op, "metadataType");
		Element found = context.before.element(type);
		if (found == null) found = context.libraryById.get(type);
		if (found == null) {
			String text = new Fragments(scope.file.path).reference(type);
			Ref ref = Parsers.reference(new SourceFile(scope.file.path, text));
			found = context.before.workspace.resolver.resolve(ref, scope, null);
			if (found == null) found = context.before.workspace.resolver.find(type);
		}
		if (found == null || !found.metaclass.startsWith("Metadata") && !found.metaclass.equals("Metaclass")) {
			throw Edits.refused("UNRESOLVED", "'" + type + "' is not a metadata definition");
		}
		return found;
	}

	/** Owned usages that annotate their owner. */
	private static List<Element> usages(Element owner, Element definition) {
		return owner.children.stream().filter(c -> isUsageOf(c, definition) && c.otherRefs.isEmpty()).toList();
	}

	private static boolean isUsageOf(Element c, Element definition) {
		return c.metaclass.startsWith("Metadata") && !c.metaclass.endsWith("Definition") && !c.types.isEmpty()
				&& c.types.get(0).target != null && same(c.types.get(0).target, definition);
	}

	private static boolean same(Element a, Element b) {
		return a == b || !a.isLibrary && a.id != null && a.id.equals(b.id);
	}
}
