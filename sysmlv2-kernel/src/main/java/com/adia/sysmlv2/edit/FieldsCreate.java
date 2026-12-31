package com.adia.sysmlv2.edit;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.function.Supplier;
import java.util.stream.Stream;

import com.adia.sysmlv2.api.ApiException;
import com.adia.sysmlv2.form.Forms;
import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.model.SourceFile;
import com.adia.sysmlv2.resolve.Workspace;

/**
 * Creates an element from the values of its form. What the notation cannot be written without goes into a first short
 * text; every other value is then set the way {@code set} sets it. Nothing is changed unless all of it can be.
 */
final class FieldsCreate {
	/** Kinds that may stand for an existing element, with the word that says so. */
	private static final Map<String, String> REFERRING = Map.ofEntries(Map.entry("perform", "perform"), Map.entry("exhibit-state", "exhibit"), Map.entry("include-use-case", "include"),
			Map.entry("event-occurrence", "event"), Map.entry("assert-constraint", "assert"), Map.entry("assume-constraint", "assume"),
			Map.entry("require-constraint", "require"), Map.entry("frame", "frame"), Map.entry("render", "render"),
			Map.entry("verify", "verify"), Map.entry("satisfy", "satisfy"));
	private static final String ANYTHING = "$::Base::Anything";

	private final CreateOp create;
	private final EditContext context;
	/** The values not written yet, by field. */
	private final Map<String, Object> pending = new LinkedHashMap<>();
	private final Map<String, Map<?, ?>> draft = new LinkedHashMap<>();
	private Element holder;
	private Operands operands;
	/** For an 'else' branch: the last member of the decision it belongs to. */
	private Element behind;

	/** True when nothing but what it stands for could be said, and the operation says it as a target or not at all. */
	static boolean wouldBeEmpty(CreateOp create) {
		Map<?, ?> op = create.op;
		return REFERRING.containsKey(create.kind.kind()) && !create.kind.kind().endsWith("-constraint")
				&& (!create.kind.kind().equals("satisfy") || op.get("target") == null)
				&& Stream.of("name", "shortName", "typedBy", "source", "expression")
						.allMatch(key -> op.get(key) == null || "".equals(op.get(key)));
	}

	/** True for a step of which only the name is said: its template holds a value nobody meant. */
	static boolean wouldStandIn(CreateOp create) {
		return (List.of("send", "while", "accept").contains(create.kind.kind()) || create.kind.template().contains("{ true }"))
				&& List.of("type", "kind", "ownerId", "file", "after", "name", "shortName").containsAll(create.op.keySet());
	}

	FieldsCreate(CreateOp create) {
		this.create = create;
		this.context = create.context;
		Object given = create.op.get("fields");
		if (given != null && !(given instanceof Map<?, ?>)) throw Edits.invalid("'fields' must be an object");
		if (given instanceof Map<?, ?> fields) fields.forEach((name, value) -> pending.put(String.valueOf(name), value));
		for (String key : List.of("name", "shortName")) {
			if (!pending.containsKey(key) && create.op.get(key) != null) pending.put(key, create.op.get(key));
		}
		String target = REFERRING.containsKey(create.kind.kind()) ? "references" : "target";
		if (empty(pending.get(target)) && create.op.get("target") != null) pending.put(target, create.op.get("target"));
	}

	EditResult run() {
		holder = create.holder();
		readDraft();
		requireWhatIsNeeded();
		Snapshot after = null;
		Element made = null;
		for (int qualification = 0; qualification <= 1 && made == null; qualification++) {
			Map<String, Object> all = new LinkedHashMap<>(pending);
			Element scope = holder != null ? holder : context.before.root(create.file);
			operands = new Operands(context, scope, create.file, qualification);
			behind = null;
			String member = skeleton();
			Layout.Insertion insertion = behind != null ? Placement.behind(behind, member) : create.place(holder, member);
			after = context.apply(List.of(insertion.splice()));
			Element created = create.created(after, insertion, member);
			create.requireOnlyAdded(after, insertion, created);
			if (operands.resolvedWithin(created)) {
				made = created;
			} else {
				pending.clear();
				pending.putAll(all);
			}
		}
		if (made == null) throw Edits.refused("UNRESOLVED", "a chosen element cannot be referenced from here");
		return completed(after, made.id);
	}

	/** Sets the remaining values, in the order of the form, and checks the whole. */
	private EditResult completed(Snapshot first, String id) {
		List<SourceFile> files = first.files;
		Workspace workspace = first.workspace;
		List<String> order = new ArrayList<>(draft.keySet());
		pending.keySet().stream().filter(name -> !order.contains(name)).forEach(order::add);
		for (String name : order) {
			if (!pending.containsKey(name)) continue;
			Object value = pending.remove(name);
			Map<?, ?> shown = fields(Forms.of(workspace, id)).get(name);
			Object current = shown != null ? shown.get("value") : draft.containsKey(name) ? draft.get(name).get("value") : null;
			if (empty(value) && empty(current)) continue;
			Map<String, Object> set = new LinkedHashMap<>();
			set.put("type", "set");
			set.put("id", id);
			set.put("field", name);
			set.put("value", value);
			int unknown = name.equals("multiplicity") ? unknownNames(workspace) : 0;
			EditResult result = new SetOp(new EditContext(context.library, context.libraryById, files)).run(set);
			// How many there are is a number or something that is there; a word that means nothing is a mistake.
			if (name.equals("multiplicity") && unknownNames(result.workspace()) > unknown) {
				throw of(name, Edits.invalid("'" + value + "' is not a number, a range such as 1..*, or a known name"));
			}
			files = result.files();
			workspace = result.workspace();
			if (result.elementId() != null) id = result.elementId();
		}
		return new EditResult(files, workspace, id, null);
	}

	private static int unknownNames(Workspace workspace) {
		return (int) SetOp.errors(workspace).stream().filter(d -> d.code().equals("UNRESOLVED")).count();
	}

	/* ---- the draft form ---- */

	private void readDraft() {
		String ownerId = holder == null ? null : holder.id;
		draft.putAll(fields(Forms.draft(context.before.workspace, ownerId, create.kind.kind())));
	}

	private static Map<String, Map<?, ?>> fields(Map<String, Object> form) {
		Map<String, Map<?, ?>> out = new LinkedHashMap<>();
		for (Object section : (List<?>) form.get("sections")) {
			for (Object field : (List<?>) ((Map<?, ?>) section).get("fields")) {
				out.put((String) ((Map<?, ?>) field).get("name"), (Map<?, ?>) field);
			}
		}
		return out;
	}

	private static boolean empty(Object value) {
		return value == null || "".equals(value) || Boolean.FALSE.equals(value)
				|| value instanceof List<?> list && list.isEmpty();
	}

	private void requireWhatIsNeeded() {
		draft.forEach((name, field) -> {
			if (!Boolean.TRUE.equals(field.get("required")) || Boolean.FALSE.equals(field.get("enabled"))) return;
			if ("bool".equals(field.get("kind"))) {
				pending.putIfAbsent(name, true);
			} else if (empty(pending.get(name)) && empty(field.get("value"))) {
				// One with a name or a definition of its own need not stand for another.
				if (name.equals("references") && REFERRING.containsKey(create.kind.kind())
						&& (!empty(pending.get("name")) || !empty(pending.get("typedBy")))) return;
				throw of(name, Edits.invalid("The " + create.kind.label() + " needs a value for '" + field.get("label") + "'"));
			}
		});
	}

	private static ApiException of(String field, ApiException e) {
		Map<String, Object> details = new LinkedHashMap<>(e.details);
		details.put("field", field);
		return new ApiException(e.status, e.code, e.getMessage(), details, e.extra);
	}

	private <T> T in(String field, Supplier<T> written) {
		try {
			return written.get();
		} catch (ApiException e) {
			throw of(field, e);
		}
	}

	/* ---- values as text ---- */

	private String taken(String field) {
		Object value = pending.remove(field);
		if (value == null) return "";
		if (value instanceof String s) return s.strip();
		if (value instanceof Number || value instanceof Boolean) return value.toString();
		throw of(field, Edits.invalid("'" + field + "' must be text"));
	}

	private String expression(String field) {
		String typed = taken(field);
		return typed.isEmpty() ? "" : in(field, () -> new Fragments(create.file).expression(typed));
	}

	private List<?> list(String field) {
		Object value = pending.get(field);
		if (value == null || "".equals(value)) return List.of();
		return value instanceof List<?> many ? many : List.of(value);
	}

	/** A reference as the form writes it: by its name, or else by its id. */
	private String reference(String field, Object ref) {
		Object named = ref;
		boolean conjugated = false;
		if (ref instanceof Map<?, ?> map) {
			named = map.get("name") instanceof String n && !n.isBlank() ? n : map.get("targetId");
			conjugated = Boolean.TRUE.equals(map.get("conjugated"));
		}
		Object operand = named;
		String written = in(field, () -> operands.text(operand));
		return conjugated && !written.startsWith("~") ? "~" + written : written;
	}

	private String identification() {
		Fragments fragments = new Fragments(create.file);
		String shortName = taken("shortName");
		String name = taken("name");
		String out = "";
		if (!shortName.isEmpty()) out = "<" + in("shortName", () -> fragments.name(shortName)) + ">";
		if (!name.isEmpty()) out = (out.isEmpty() ? "" : out + " ") + in("name", () -> fragments.name(name));
		return out;
	}

	/* ---- the first text ---- */

	/** The shortest text of the kind that says what cannot be left out. */
	private String skeleton() {
		String kind = create.kind.kind();
		String declared = identification();
		// 'end' cannot wait: a connection definition with a single end is an error until the next one is there.
		String end = draft.containsKey("end") && Boolean.TRUE.equals(pending.get("end")) ? "end " : "";
		if (!end.isEmpty()) pending.remove("end");
		String head = declared.isEmpty() ? "" : " " + declared;
		String referring = REFERRING.get(kind);
		if (referring != null && declared.isEmpty() && !list("references").isEmpty()) {
			String target = reference("references", list("references").get(0));
			if (list("references").size() == 1) pending.remove("references");
			return referring + " " + target + ";";
		}
		return switch (kind) {
			case "satisfy", "verify" -> kind + " requirement" + head + ";";
			case "variant-ref" -> {
				String target = reference("references", list("references").get(0));
				pending.remove("references");
				yield "variant " + (declared.isEmpty() ? "" : declared + " ::> ") + target + ";";
			}
			case "import", "membership-import", "expose", "membership-expose" -> {
				String target = reference("target", list("target").get(0));
				pending.remove("target");
				yield (kind.endsWith("expose") ? "expose " : "private import ") + target
						+ (kind.equals("import") || kind.equals("expose") ? "::*;" : ";");
			}
			case "alias" -> {
				String target = reference("target", list("target").get(0));
				pending.remove("target");
				yield "alias" + head + " for " + target + ";";
			}
			case "dependency" -> "dependency" + (declared.isEmpty() ? "" : head + " from") + (declared.isEmpty() ? " from " : " ")
					+ reference("clients", list("clients").get(0)) + " to "
					+ reference("suppliers", list("suppliers").get(0)) + ";";
			case "filter" -> "filter " + expression("condition") + ";";
			case "metadata" -> {
				String type = reference("typedBy", list("typedBy").get(0));
				if (list("typedBy").size() == 1) pending.remove("typedBy");
				yield "metadata " + (declared.isEmpty() ? "" : declared + " : ") + type + ";";
			}
			case "else-branch" -> otherwise();
			case "accept" -> "action" + head + " accept " + (empty(pending.get("trigger")) ? anything() : "after 1") + ";";
			case "send" -> "action" + head + " send;";
			case "assign" -> "action" + head + " assign " + expression("assigned") + " := " + expression("newValue") + ";";
			case "for" -> {
				String variable = taken("loopVariable");
				yield "action" + head + " for " + in("loopVariable", () -> new Fragments(create.file).name(variable)) + " in "
						+ expression("loopOver") + " { }";
			}
			case "if", "while" -> {
				String condition = empty(pending.get("condition")) ? "true" : expression("condition");
				yield "action" + head + " " + kind + " " + condition + " { }";
			}
			case "comment", "doc" -> kind + head + " /* */";
			case "rep" -> {
				String language = taken("language");
				yield "rep" + head + " language " + Fragments.string(language) + " /* */";
			}
			default -> end + (create.kind.needsEnds() || kind.equals("message") ? connector(head) : plain(head));
		};
	}

	/** 'accept' has to name something; a user package named 'Base' would hide the library's 'Anything'. */
	private String anything() {
		boolean hidden = context.before.workspace.roots.stream()
				.anyMatch(root -> !root.file.isUsedLibrary() && root.index != null && root.index.containsKey("Base"));
		return hidden ? "payload[1]" : ANYTHING;
	}

	private String plain(String head) {
		String template = create.kind.template().replace(" { true }", ";");
		// A parameter without a name says its type in the same breath, since 'return;' alone says nothing.
		if (head.isEmpty() && List.of("return", "input", "output").contains(create.kind.kind())
				&& !list("typedBy").isEmpty()) {
			head = " : " + reference("typedBy", list("typedBy").get(0));
			if (list("typedBy").size() == 1) pending.remove("typedBy");
		}
		// The same for one that says nothing at all: 'ref' changes nothing about it and makes it a declaration.
		if (head.isEmpty() && create.kind.kind().equals("return")) head = " ref";
		return create.withSubject(template.replace(" {name}", head), operands);
	}

	/** A connector or succession with its first two ends; names, numbers and further ends are set afterwards. */
	private String connector(String head) {
		List<?> ends = list("ends");
		String template = create.kind.template();
		if (ends.isEmpty()) return template.substring(0, template.indexOf(" {name}")) + head + ";";
		if (ends.size() < 2) throw of("ends", Edits.invalid("a " + create.kind.label() + " needs two ends"));
		String[] written = new String[2];
		for (int i = 0; i < 2; i++) {
			if (!(ends.get(i) instanceof Map<?, ?> end) || end.get("feature") == null) {
				throw of("ends", Edits.invalid("every end needs the thing it is at"));
			}
			written[i] = reference("ends", end.get("feature"));
		}
		return template.replace(" {name}", head).replace("{source}", written[0]).replace("{target}", written[1]);
	}

	/** 'else x;' stands behind the decision it leaves and the branches already written there. */
	private String otherwise() {
		List<?> ends = list("ends");
		if (ends.size() != 2 || !(ends.get(0) instanceof Map<?, ?> from) || !(ends.get(1) instanceof Map<?, ?> to)) {
			throw of("ends", Edits.invalid("an otherwise branch needs the decision and where it leads"));
		}
		pending.remove("ends");
		String decision = reference("ends", from.get("feature"));
		List<Element> members = holder == null ? List.of() : holder.children;
		for (int i = 0; i < members.size(); i++) {
			Element member = members.get(i);
			if (!member.metaclass.equals("DecisionNode") || !decision.equals(member.name)) continue;
			while (i + 1 < members.size() && members.get(i + 1).metaclass.equals("TransitionUsage")) i++;
			behind = members.get(i);
			return "else " + reference("ends", to.get("feature")) + ";";
		}
		throw of("ends", Edits.invalid("'" + decision + "' is not a decision here; an otherwise branch starts at one"));
	}
}
