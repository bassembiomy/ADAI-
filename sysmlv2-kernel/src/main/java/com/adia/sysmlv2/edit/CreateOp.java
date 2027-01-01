package com.adia.sysmlv2.edit;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.stream.Collectors;

import com.adia.sysmlv2.api.ApiException;
import com.adia.sysmlv2.api.Kind;
import com.adia.sysmlv2.api.KindCatalogue;
import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.model.SourceFile;
import com.adia.sysmlv2.model.Words;
import com.adia.sysmlv2.syntax.Parsers;

/** Writes a new member from the kind's template and puts it into its owner. */
final class CreateOp {
	/** Prefix keywords in the order the grammar demands. */
	private static final List<String> MODIFIERS = List.of("public", "private", "protected", "variant", "in", "out",
			"inout", "derived", "abstract", "variation", "constant", "ref", "end", "individual");
	private static final List<String> TEXT_KINDS = List.of("comment", "doc", "rep");

	final EditContext context;
	final Map<?, ?> op;
	final Kind kind;
	final Element owner;
	final String file;

	CreateOp(EditContext context, Map<?, ?> op) {
		this.context = context;
		this.op = op;
		String name = Edits.requiredString(op, "kind");
		this.kind = KindCatalogue.kinds().stream().filter(k -> k.kind().equals(name)).findFirst()
				.orElseThrow(() -> Edits.invalid("unknown element kind '" + name + "'"));
		this.owner = owner();
		this.file = owner != null ? owner.file.path : targetFile();
		if (kind.language().equals("kerml") && !file.endsWith(".kerml")) {
			throw new ApiException(422, "ILLEGAL_OWNER", "KerML elements can only be created in .kerml files",
					Map.of("fix", "Create it in a file ending in .kerml, or choose the matching SysML kind."), Map.of());
		}
	}

	private Element owner() {
		if (op.get("ownerId") == null) {
			if (!kind.ownerKinds().isEmpty()) throw illegalOwner();
			return null;
		}
		Element e = context.target(op, "ownerId");
		boolean annotationOrImport = e.isImport() || e.metaclass.equals("Comment")
				|| e.metaclass.equals("Documentation") || e.metaclass.equals("TextualRepresentation");
		if (annotationOrImport || !kind.ownerKinds().isEmpty() && !kind.ownerKinds().contains(e.metaclass)) {
			throw illegalOwner();
		}
		return e;
	}

	private RuntimeException illegalOwner() {
		return refusedOwner("a " + kind.label() + " cannot be owned by this element");
	}

	private ApiException refusedOwner(String message) {
		String allowed = kind.ownerKinds().isEmpty() ? "a package, definition or usage that can have members"
				: kind.ownerKinds().stream().map(Words::kind).collect(Collectors.joining(", "));
		return new ApiException(422, "ILLEGAL_OWNER", message,
				Map.of("fix", "A " + kind.label() + " can be owned by: " + allowed + ". Select one of these as the owner."),
				Map.of());
	}


	private String targetFile() {
		String path = Edits.optionalString(op, "file");
		if (path == null) {
			path = context.before.files.stream().filter(f -> !f.isUsedLibrary()).map(f -> f.path).findFirst()
					.orElse(null);
		}
		if (path == null || context.before.file(path) == null) throw Edits.invalid("no file to create in");
		if (path.startsWith(SourceFile.LIBRARIES)) throw EditEngine.readOnly(path);
		return path;
	}

	EditResult run() {
		CreateOp meant = withoutSuffix();
		if (meant != null) return new FieldsCreate(meant).run();
		if (op.get("fields") != null || FieldsCreate.wouldBeEmpty(this) || FieldsCreate.wouldStandIn(this)) {
			return new FieldsCreate(this).run();
		}
		try {
			return attempt(0);
		} catch (Unresolved e) {
			try {
				return attempt(1);
			} catch (Unresolved again) {
				throw Edits.refused("UNRESOLVED", "a chosen element cannot be referenced from here");
			}
		}
	}

	private static final class Unresolved extends RuntimeException {
		private static final long serialVersionUID = 1L;
	}

	private EditResult attempt(int qualification) {
		Element holder = holder();
		Element scope = holder != null ? holder : context.before.root(file);
		Operands operands = new Operands(context, scope, file, qualification);
		String member = member(operands);
		Layout.Insertion insertion = place(holder, member);
		Snapshot after = context.apply(List.of(insertion.splice()));
		Element created = created(after, insertion, member);
		requireOnlyAdded(after, insertion, created);
		if (!operands.resolvedWithin(created)) throw new Unresolved();
		return EditContext.result(after, created.id, null);
	}

	/** Where the member goes: behind 'after', or else at its usual place in the owner or the file. */
	Layout.Insertion place(Element holder, String member) {
		Layout.Insertion insertion;
		Element sibling = op.get("after") == null ? null : context.target(op, "after");
		if (sibling != null) {
			Element of = holder != null ? holder : context.before.root(file);
			if (sibling.owner != of) throw Edits.invalid("'after' is not a member of the owner");
			insertion = Placement.behind(sibling, member);
		} else if (holder == null) {
			SourceFile source = context.before.file(file);
			insertion = Layout.append(file, source.text, member);
		} else {
			// A verification belongs to the objective of a case, which is made when there is none.
			boolean objective = kind.kind().equals("verify") && !"objective".equals(holder.role)
					&& holder.metaclass.contains("Case");
			Element existing = !objective ? null
					: holder.children.stream().filter(c -> "objective".equals(c.role)).findFirst().orElse(null);
			if (existing != null) insertion = Layout.into(existing, member, false);
			else if (objective) insertion = wrapped(holder, member);
			else insertion = Layout.into(holder, member, kind.kind().equals("subject"));
		}
		return insertion;
	}

	/** The element the insertion made, which has to be of the kind asked for. */
	Element created(Snapshot after, Layout.Insertion insertion, String member) {
		Element created = after.all.stream().filter(e -> e.file.path.equals(file) && e.start >= insertion.memberStart()
				&& e.start < insertion.memberStart() + member.length()).findFirst().orElse(null);
		if (created == null || !created.metaclass.equals(kind.metaclass())) {
			throw refusedOwner("a " + kind.label() + " cannot be created here");
		}
		return created;
	}

	/** Refuses a change of anything else; an 'objective' written around the new member is new with it. */
	void requireOnlyAdded(Snapshot after, Layout.Insertion insertion, Element created) {
		Splice splice = insertion.splice();
		Element added = created;
		while (added.owner != null && added.owner.file == added.file && added.owner.start >= splice.start()
				&& added.owner.end <= splice.start() + splice.text().length()) {
			added = added.owner;
		}
		EditContext.requireUnchanged(context.before, null, after, added);
	}

	/**
	 * For an import or expose whose target is written with '::*' or '::**': the operation it means, with the suffix
	 * said by the kind and by 'recursive'. Null when the target has no such suffix.
	 */
	private CreateOp withoutSuffix() {
		String wanted = kind.kind();
		boolean imports = wanted.endsWith("import");
		if (!imports && !wanted.endsWith("expose")) return null;
		Map<Object, Object> fields = new LinkedHashMap<>();
		if (op.get("fields") instanceof Map<?, ?> given) fields.putAll(given);
		Object target = fields.getOrDefault("target", op.get("target"));
		if (target instanceof List<?> list && list.size() == 1) target = list.get(0);
		if (target instanceof Map<?, ?> ref) target = ref.get("name");
		if (!(target instanceof String text) || !(text.endsWith("::*") || text.endsWith("::**"))) return null;
		if (text.endsWith("::**")) {
			fields.put("recursive", true);
			text = text.substring(0, text.length() - 4);
		}
		// '::*' brings in the members of a namespace; '::**' alone, the element with all that is in it.
		if (text.endsWith("::*")) {
			wanted = imports ? "import" : "expose";
			text = text.substring(0, text.length() - 3);
		} else {
			wanted = imports ? "membership-import" : "membership-expose";
		}
		fields.put("target", List.of(Map.of("name", text)));
		Map<Object, Object> meant = new LinkedHashMap<>(op);
		meant.put("kind", wanted);
		meant.put("fields", fields);
		return new CreateOp(context, meant);
	}

	/** Members of an if or a loop go into its first block; the other one is named as the owner itself. */
	Element holder() {
		Element e = owner;
		while (e != null && (e.metaclass.equals("IfActionUsage") || e.metaclass.equals("WhileLoopActionUsage")
				|| e.metaclass.equals("ForLoopActionUsage"))) {
			Element block = e.children.stream()
					.filter(c -> c.metaclass.equals("ActionUsage") || c.metaclass.equals("IfActionUsage")).findFirst()
					.orElse(null);
			if (block == null) break;
			e = block;
		}
		return e;
	}

	/** The member inside a new objective; the insertion still points at the member. */
	private static Layout.Insertion wrapped(Element holder, String member) {
		String objective = "objective {\n\t" + member.replace("\n", "\n\t") + "\n}";
		Layout.Insertion at = Layout.into(holder, objective, false);
		int inside = at.splice().text().indexOf(member.split("\n", 2)[0], at.memberStart() - at.splice().start());
		int start = at.splice().start() + inside;
		if (holder.file.text.contains("\r\n")) {
			start += (int) at.splice().text().substring(0, inside).chars().filter(c -> c == '\n').count();
		}
		return new Layout.Insertion(at.splice(), start);
	}

	/* ---- member text ---- */

	private String member(Operands operands) {
		Fragments fragments = new Fragments(file);
		String template = kind.template();
		String name = Edits.optionalString(op, "name");
		if (kind.kind().equals("dependency") && name != null) {
			template = "dependency {name} from {source} to {target};";
		}
		template = ends(template, operands);
		template = items(template, operands);
		List<String> body = new ArrayList<>();
		String value = op.get("value") == null ? null : literalOrExpression(op.get("value"), fragments);
		String doc = Edits.optionalString(op, "doc");
		if (doc != null && !doc.isBlank()) {
			if (TEXT_KINDS.contains(kind.kind())) {
				template = template.substring(0, template.indexOf("/*")) + Fragments.comment(doc);
			} else {
				body.add("doc " + Fragments.comment(doc));
			}
		}
		String expression = Edits.optionalString(op, "expression");
		if (expression != null && !expression.isBlank()) {
			String x = fragments.expression(expression);
			if (kind.kind().equals("transition")) {
				template = template.replace(" then ", " if " + x + " then ");
			} else if (kind.kind().equals("if") || kind.kind().equals("while")) {
				template = template.replace(" true ", " " + x + " ").replace(" false ", " " + x + " ");
			} else if (template.endsWith("{ true }")) {
				template = template.substring(0, template.length() - 8) + "{ " + x + " }";
			} else if (kind.metaclass().contains("Requirement") || kind.metaclass().startsWith("Concern")
					|| kind.metaclass().startsWith("Viewpoint")) {
				body.add("require constraint { " + x + " }");
			} else if (kind.metaclass().matches(".*(Calculation|Constraint|Case|Predicate|Function|Invariant).*")) {
				body.add(x);
			} else {
				value = x;
			}
		}
		template = declaration(template, name, value, operands, fragments);
		String subject = subject(operands, fragments);
		if (subject != null) body.add(0, subject);
		template = withBody(template, body, metadata(scopeForMetadata(), fragments));
		return prefix(template);
	}

	/** 'subject heater : S::Heater;' named after its type, or null when the operation asks for none. */
	private String subject(Operands operands, Fragments fragments) {
		Object given = op.get("subject");
		if (given == null || "".equals(given)) return null;
		if (!kind.metaclass().matches("(Requirement|Concern|Viewpoint|\\w*Case)(Definition|Usage)")) {
			throw Edits.invalid("a " + kind.label() + " takes no subject");
		}
		String type = operands.text(given);
		String named = Parsers.reference(new SourceFile(file, type)).simpleName();
		String name = named.substring(0, 1).toLowerCase(java.util.Locale.ROOT) + named.substring(1);
		return "subject " + fragments.name(name) + " : " + type + ";";
	}

	/** The template with the subject of the operation in its body, for the text {@link FieldsCreate} starts from. */
	String withSubject(String template, Operands operands) {
		String subject = subject(operands, new Fragments(file));
		return subject == null ? template : withBody(template, List.of(subject), List.of());
	}

	private Element scopeForMetadata() {
		return owner != null ? owner : context.before.root(file);
	}

	private static String literalOrExpression(Object value, Fragments fragments) {
		if (value instanceof String s) return fragments.expression(s);
		if (value instanceof Boolean || value instanceof Number) return value.toString();
		throw Edits.invalid("'value' must be expression text");
	}

	private String ends(String template, Operands operands) {
		String result = template;
		for (String role : List.of("source", "target")) {
			if (!result.contains("{" + role + "}")) continue;
			if (op.get(role) == null) throw Edits.invalid("a " + kind.label() + " needs a " + role);
			result = result.replace("{" + role + "}", operands.text(op.get(role)));
		}
		return result;
	}

	private String items(String template, Operands operands) {
		Object item = op.get("item");
		if (item == null) return template;
		String text = operands.text(item);
		return switch (kind.kind()) {
			case "accept" -> template.replace("$::Base::Anything", text);
			case "send" -> template.replace("send null", "send " + text);
			case "flow", "succession-flow", "kerml-flow" -> template.replace(" from ", " of " + text + " from ");
			default -> throw Edits.invalid("a " + kind.label() + " carries no item");
		};
	}

	private String declaration(String template, String name, String value, Operands operands, Fragments fragments) {
		List<String> parts = new ArrayList<>();
		String shortName = Edits.optionalString(op, "shortName");
		if (shortName != null && !shortName.isEmpty()) parts.add("<" + fragments.name(shortName) + ">");
		if (name != null && !name.isEmpty()) parts.add(fragments.name(name));
		if (kind.kind().equals("alias") && parts.isEmpty()) throw Edits.invalid("an alias needs a name");
		String multiplicity = Edits.optionalString(op, "multiplicity");
		if (multiplicity != null && !multiplicity.isBlank()) {
			parts.add("[" + Fragments.multiplicity(multiplicity) + "]");
		}
		String result = template;
		if (op.get("typedBy") != null) {
			result = result.replace(" : ModelingMetadata::StatusInfo", "");
			parts.add(": " + operands.list(op.get("typedBy")));
		}
		if (op.get("specializes") != null) parts.add(":> " + operands.list(op.get("specializes")));
		if (op.get("redefines") != null) parts.add(":>> " + operands.list(op.get("redefines")));
		if (value != null) parts.add("= " + value);
		String declaration = String.join(" ", parts);
		if (!result.contains(" {name}")) {
			if (!declaration.isEmpty()) throw Edits.invalid("a " + kind.label() + " takes no declaration");
			return result;
		}
		return result.replace(" {name}", declaration.isEmpty() ? "" : " " + declaration);
	}

	private List<String> metadata(Element scope, Fragments fragments) {
		Object given = op.get("metadata");
		if (given == null) return List.of();
		List<?> entries = given instanceof List<?> list ? list : List.of(given);
		List<String> result = new ArrayList<>();
		for (Object entry : entries) {
			if (!(entry instanceof Map<?, ?> map)) throw Edits.invalid("'metadata' must be an object");
			Object type = map.get("type") != null ? map.get("type") : map.get("metadataType");
			Operands operands = new Operands(context, scope, file, 0);
			result.add(MetadataOp.usage(operands.text(type), map.get("values"), fragments));
		}
		return result;
	}

	private static String withBody(String template, List<String> body, List<String> metadata) {
		List<String> members = new ArrayList<>(body);
		members.addAll(body.size() > 1 ? body.size() - 1 : 0, metadata);
		if (members.isEmpty()) return template;
		String inside = "{\n\t" + String.join("\n", members).replace("\n", "\n\t") + "\n}";
		if (template.endsWith(";")) return template.substring(0, template.length() - 1) + " " + inside;
		if (template.endsWith("{ }")) return template.substring(0, template.length() - 3) + inside;
		if (template.endsWith(" }")) {
			// The constraint expression already written stays the last member.
			int open = template.lastIndexOf("{ ");
			String result = template.substring(open + 2, template.length() - 2);
			return template.substring(0, open) + inside.substring(0, inside.length() - 2) + "\n\t" + result + "\n}";
		}
		throw Edits.invalid("this kind cannot have a body");
	}

	private String prefix(String template) {
		List<String> words = new ArrayList<>();
		String direction = Edits.optionalString(op, "direction");
		if (direction != null && !direction.isEmpty()) words.add(direction);
		if (op.get("modifiers") instanceof List<?> list) list.forEach(m -> words.add(String.valueOf(m)));
		else if (op.get("modifiers") != null) throw Edits.invalid("'modifiers' must be a list");
		if (words.isEmpty()) return template;
		for (String word : words) {
			if (!MODIFIERS.contains(word)) throw Edits.invalid("unknown modifier '" + word + "'");
		}
		words.sort((a, b) -> Integer.compare(MODIFIERS.indexOf(a), MODIFIERS.indexOf(b)));
		boolean visibility = MODIFIERS.indexOf(words.get(0)) < 3;
		String rest = visibility && template.startsWith("private ") ? template.substring(8) : template;
		return String.join(" ", words) + " " + rest;
	}
}
