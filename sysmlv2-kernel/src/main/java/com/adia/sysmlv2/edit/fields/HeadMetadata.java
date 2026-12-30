package com.adia.sysmlv2.edit.fields;

import java.util.HashSet;
import java.util.List;
import java.util.Set;

import com.adia.sysmlv2.edit.FieldEdit;
import com.adia.sysmlv2.edit.FieldWriter;
import com.adia.sysmlv2.edit.Layout;
import com.adia.sysmlv2.edit.Splice;
import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.model.Expr;
import com.adia.sysmlv2.model.Ref;

/** Writes metadata values, risk, verification method and result expression. */
final class HeadMetadata implements FieldWriter {
	@Override
	public Set<String> fields() {
		return Set.of("feature:", "risk", "verificationMethod", "expression");
	}

	@Override
	public List<Splice> write(FieldEdit edit) {
		Element e = edit.element;
		return switch (edit.field) {
			case "risk" -> level(edit, e, "Risk", "totalRisk", "RiskMetadata::Risk", "RiskMetadata::RiskLevelEnum");
			case "verificationMethod" -> level(edit, e, "VerificationMethod", "kind",
					"VerificationCases::VerificationMethod", "VerificationCases::VerificationMethodKind");
			case "expression" -> expression(edit, e);
			default -> feature(edit, e, edit.field.substring(edit.field.indexOf(':') + 1));
		};
	}

	private static Element stated(Element owner, String name) {
		return owner.children.stream().filter(c -> name.equals(c.name) && c.value != null).findFirst().orElse(null);
	}

	private static Splice over(FieldEdit edit, Element member, String written) {
		return edit.replace(member.value.expr.start, member.value.expr.end, written);
	}

	/** One value in the metadata of a library type, which is added and taken away with it. */
	private static List<Splice> level(FieldEdit edit, Element e, String type, String feature, String definition,
			String literals) {
		Element metadata = e.children.stream().filter(c -> c.metaclass.startsWith("Metadata") && !c.types.isEmpty()
				&& c.types.get(0).simpleName().equals(type) && c.about.isEmpty() && c.mark("keyword") != null)
				.findFirst().orElse(null);
		String value = edit.string();
		Element member = metadata == null ? null : stated(metadata, feature);
		if (value.isEmpty()) {
			if (member == null) return List.of();
			return List.of(edit.removeMember(metadata.children.size() == 1 ? metadata : member));
		}
		String written = literals + "::" + value;
		if (member != null) return List.of(over(edit, member, written));
		String added = feature + " = " + written + ";";
		if (metadata != null) return List.of(edit.addMember(metadata, added, false));
		String whole = "metadata " + definition + " { " + added + " }";
		// The risk stands before the verification method, the order they are usually written in.
		Element method = e.children.stream().filter(c -> c.metaclass.startsWith("Metadata") && !c.types.isEmpty()
				&& c.types.get(0).simpleName().equals("VerificationMethod")).findFirst().orElse(null);
		if (type.equals("Risk") && method != null) {
			String indent = Layout.indentAt(edit.text(), method.start);
			return List.of(edit.replace(method.start, method.start, whole + "\n" + indent));
		}
		return List.of(edit.addMember(e, whole, false));
	}

	private static List<Splice> expression(FieldEdit edit, Element e) {
		String value = edit.string();
		Element holder = e.expression != null ? e
				: e.children.stream().filter(c -> "require".equals(c.role) && c.expression != null).findFirst()
						.orElse(null);
		if (!value.isEmpty()) {
			Splice splice = edit.place(value);
			if (splice == null) throw edit.refuse("This element has no place for an expression");
			return List.of(splice);
		}
		if (holder == null) return List.of();
		if (holder != e) return List.of(edit.removeMember(holder));
		String text = edit.text();
		if (text.substring(e.bodyStart, e.expression.start).isBlank()
				&& text.substring(e.expression.end, e.bodyEnd).isBlank()) {
			boolean opened = text.substring(e.bodyStart, e.bodyEnd).indexOf('\n') >= 0;
			if (opened) {
				int from = e.bodyStart - 1;
				while (text.charAt(from - 1) == ' ') from--;
				return List.of(edit.replace(from, e.bodyEnd + 1, ";"));
			}
		}
		return List.of(edit.erase(e.expression.start, e.expression.end));
	}

	private static List<Splice> feature(FieldEdit edit, Element usage, String name) {
		Element member = stated(usage, name);
		String written = literal(edit, usage, name, member);
		if (member != null) {
			return List.of(written.isEmpty() ? edit.removeMember(member) : over(edit, member, written));
		}
		if (written.isEmpty() || written.equals("false")) return List.of();
		String added = edit.name(name) + " = " + written + ";";
		Element next = following(usage, name);
		if (next == null) return List.of(edit.addMember(usage, added, false));
		String indent = Layout.indentAt(edit.text(), next.start);
		boolean line = edit.text().substring(usage.bodyStart, next.start).indexOf('\n') >= 0;
		return List.of(edit.replace(next.start, next.start, added + (line ? "\n" + indent : " ")));
	}

	/** The first stated value that the definition declares after this one, which it is written in front of. */
	private static Element following(Element usage, String name) {
		if (usage.types.isEmpty() || usage.types.get(0).target == null) return null;
		List<String> order = usage.types.get(0).target.children.stream().map(c -> c.name).toList();
		int at = order.indexOf(name);
		if (at < 0) return null;
		return usage.children.stream().filter(c -> c.value != null && order.indexOf(c.name) > at).findFirst()
				.orElse(null);
	}

	/** The value as notation: true or false, the literal of an enumeration, a string or an expression. */
	private static String literal(FieldEdit edit, Element usage, String name, Element member) {
		if (edit.value instanceof Boolean yes) return yes.toString();
		String value = edit.string();
		if (value.isEmpty()) return "";
		Element feature = usage.types.isEmpty() ? null : declared(usage.types.get(0).target, name, new HashSet<>());
		Element type = feature == null ? null : typeOf(feature);
		if (type != null && type.metaclass.equals("EnumerationDefinition")) {
			// The way the value is written stays; only the literal changes.
			if (member != null && member.value.expr.kind == Expr.Kind.NAME) {
				Ref ref = member.value.expr.ref;
				String old = member.file.text.substring(member.value.expr.start, member.value.expr.end);
				if (old.endsWith(ref.simpleName())) {
					return old.substring(0, old.length() - ref.simpleName().length()) + edit.name(value);
				}
			}
			return edit.name(type.name) + "::" + edit.name(value);
		}
		boolean string = type != null && "String".equals(type.name)
				&& (member == null || member.value.expr.value instanceof String);
		return string ? edit.quoted(value) : edit.expression(value);
	}

	/** The feature of a metadata definition or of one it specializes. */
	private static Element declared(Element definition, String name, Set<Element> visited) {
		if (definition == null || visited.size() > 40 || !visited.add(definition)) return null;
		for (Element child : definition.children) {
			if (name.equals(child.name) && child.isFeature()) return child;
		}
		for (Ref general : definition.specializes) {
			Element found = declared(general.target, name, visited);
			if (found != null) return found;
		}
		return null;
	}

	private static Element typeOf(Element feature) {
		for (Ref type : feature.types) {
			if (type.target != null) return type.target;
		}
		for (Ref redefined : feature.redefines) {
			if (redefined.target != null && redefined.target != feature) return typeOf(redefined.target);
		}
		return null;
	}
}
