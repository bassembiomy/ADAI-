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
		if (values != null && !(values instanceof Map<?, ?>)) throw Edits.invalid("'values' must be an object");
		StringBuilder out = new StringBuilder("metadata ").append(type);
		if (values == null || ((Map<?, ?>) values).isEmpty()) return out.append(';').toString();
		out.append(" {");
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
		Element e = context.target(op, "id");
		Element definition = definition(e, op);
		for (int qualification = 0; qualification <= 1; qualification++) {
			Operands operands = new Operands(context, e, e.file.path, qualification);
			String type = Targets.write(context.before.workspace.resolver, definition, e, e.file.path, qualification);
			String member = usage(type, op.get("values"), new Fragments(e.file.path));
			List<Element> existing = usages(e, definition);
			List<Splice> splices = new ArrayList<>();
			if (existing.isEmpty()) {
				splices.add(Layout.into(e, member, false).splice());
			} else {
				Element first = existing.get(0);
				splices.add(new Splice(first.file.path, first.start, first.end, member));
				existing.stream().skip(1).forEach(x -> splices.add(Layout.removal(x)));
			}
			Snapshot after = context.apply(splices);
			Element now = after.all.get(context.before.ordinal(e));
			EditContext.requireUnchanged(context.before, e, after, now);
			List<Element> written = usages(now, definition);
			if (written.size() == 1 && operands.resolvedWithin(written.get(0))) {
				return EditContext.result(after, null, null);
			}
		}
		throw Edits.refused("UNRESOLVED", "the metadata type cannot be referenced from here");
	}

	EditResult remove(Map<?, ?> op) {
		Element e = context.target(op, "id");
		List<Element> existing = usages(e, definition(e, op));
		if (existing.isEmpty()) throw Edits.invalid("the element has no such metadata");
		Snapshot after = context.apply(existing.stream().map(Layout::removal).toList());
		EditContext.requireUnchanged(context.before, e, after, after.all.get(context.before.ordinal(e)));
		return EditContext.result(after, null, null);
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

	private static List<Element> usages(Element owner, Element definition) {
		return owner.children.stream()
				.filter(c -> c.metaclass.startsWith("Metadata") && c.otherRefs.isEmpty() && !c.types.isEmpty()
						&& c.types.get(0).target != null && same(c.types.get(0).target, definition))
				.toList();
	}

	private static boolean same(Element a, Element b) {
		return a == b || !a.isLibrary && a.id != null && a.id.equals(b.id);
	}
}
