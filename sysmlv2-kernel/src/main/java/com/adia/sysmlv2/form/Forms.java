package com.adia.sysmlv2.form;

import java.util.List;
import java.util.Map;

import com.adia.sysmlv2.api.ApiException;
import com.adia.sysmlv2.api.Kind;
import com.adia.sysmlv2.api.KindCatalogue;
import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.model.SourceFile;
import com.adia.sysmlv2.resolve.Workspace;

/** The property form of an element or of one still to be made: everything the language can say about it. */
public final class Forms {
	private static final String LIBRARY = "This element belongs to a used library, which is read-only.";

	private Forms() {
	}

	/** The form of the element with this id, or of the top level when the id is null. */
	public static Map<String, Object> of(Workspace workspace, String id) {
		if (id == null) {
			return form(null, "Namespace", null, "Model", "The top level of the model.", false, null, List.of(),
					Offers.of(workspace, null));
		}
		Element e = element(workspace, id);
		boolean readOnly = e.inUsedLibrary();
		Form form = read(workspace, e, false);
		String kind = Words.kind(e);
		String field = PartOf.of(e);
		return form(id, e.metaclass, kind, Words.label(e, kind), Words.summary(e), readOnly,
				field == null ? null : Json.object("id", e.owner.id, "field", field),
				form.json(readOnly ? LIBRARY : null), readOnly ? List.of() : Offers.of(workspace, e));
	}

	/** The form of an element of this kind that the owner (null: the top level) does not have yet. */
	public static Map<String, Object> draft(Workspace workspace, String ownerId, String kindName) {
		Kind kind = kind(kindName);
		Element draft = draftElement(workspace, ownerId, kindName);
		Form form = read(workspace, draft, true);
		return form(null, draft.metaclass, kind.kind(), kind.title(), Words.summary(draft), false, null, form.json(null),
				List.of());
	}

	private static Kind kind(String name) {
		return KindCatalogue.kinds().stream().filter(k -> k.kind().equals(name)).findFirst()
				.orElseThrow(() -> ApiException.badRequest("unknown element kind '" + name + "'"));
	}

	/** The element of this kind that the owner (null: the top level) does not have yet. */
	static Element draftElement(Workspace workspace, String ownerId, String kindName) {
		Kind kind = kind(kindName);
		return draft(ownerId == null ? root(workspace) : element(workspace, ownerId), kind);
	}

	private static Map<String, Object> form(String id, String metaclass, String kind, String label, String summary,
			boolean readOnly, Object partOf, Object sections, Object add) {
		return Json.object("id", id, "metaclass", metaclass, "kind", kind, "label", label, "summary", summary, "readOnly",
				readOnly, "partOf", partOf, "sections", sections, "add", add);
	}

	static Element element(Workspace workspace, String id) {
		return workspace.elements.stream().filter(e -> id.equals(e.id)).findFirst()
				.orElseThrow(() -> new ApiException(404, "NOT_FOUND", "There is no element with the id " + id + "."));
	}

	private static Element root(Workspace workspace) {
		Element root = workspace.roots.stream().filter(r -> !r.file.isUsedLibrary()).findFirst().orElse(null);
		if (root != null) return root;
		Element empty = new Element("Namespace");
		empty.file = new SourceFile("model.sysml", "");
		empty.index = new java.util.HashMap<>(0);
		empty.imports = List.of();
		return empty;
	}

	private static Element draft(Element owner, Kind kind) {
		Element e = new Element(kind.metaclass());
		e.owner = owner;
		e.file = owner.file;
		switch (kind.kind()) {
			case "subject", "actor", "stakeholder", "objective", "frame", "verify", "return", "render" -> e.role = kind.kind();
			case "assume-constraint" -> e.role = "assume";
			case "require-constraint" -> e.role = "require";
			case "entry-action", "do-action", "exit-action" -> e.role = kind.kind().replace("-action", "");
			case "filter" -> e.role = "filter";
			case "message" -> e.isMessage = true;
			case "variant-ref" -> {
				e.role = "variant";
				e.mark("variant-ref", 0, 0);
			}
			case "input" -> direction(e, "in");
			case "output" -> direction(e, "out");
			case "else-branch" -> e.mark("else", 0, 0);
			case "import", "expose" -> e.importNamespace = true;
			default -> {
			}
		}
		if (kind.kind().startsWith("ref-") || kind.kind().equals("reference")) e.isReference = true;
		return e;
	}

	private static void direction(Element e, String direction) {
		e.direction = direction;
		e.mark("direction", 0, 0);
	}

	static Form read(Workspace workspace, Element e, boolean draft) {
		Form form = new Form(workspace, e, draft);
		NameFields.general(form);
		ImportFields.read(form);
		NameFields.note(form);
		ConnectorFields.read(form);
		BehaviorFields.read(form);
		RequirementFields.read(form);
		TypeFields.definition(form);
		MemberFields.read(form);
		LoopFields.read(form);
		ModifierFields.read(form);
		TypeFields.relations(form);
		NameFields.unwritable(form);
		return form;
	}
}
