package com.adia.sysmlv2.form;

import java.util.ArrayList;
import java.util.List;

import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.model.Expr;

/** Packages, imports, exposes, aliases, filters, dependencies. */
final class ImportFields {
	private static final List<String> ANY = List.of("Element");

	private ImportFields() {
	}

	static void read(Form form) {
		Element e = form.element;
		if (Facts.isPackage(e)) {
			String kind = e.metaclass.equals("Package") ? "" : e.isStandard ? "standard" : "library";
			form.add("general", "packageKind", "choice", kind)
					.text("Kind of package", "Whether it is an ordinary folder or a library for reuse.")
					.choices("", "Package", "library", "Library package", "standard", "Standard library package");
		}
		if (e.isImport()) imported(form, e);
		if (Facts.isAlias(e)) {
			form.add("general", "target", "references", target(e))
					.text("Stands for", "The element this is a second name of.").refers(ANY).count(1, 1).required();
		}
		if (Facts.isFilter(e)) {
			form.add("general", "condition", "expression", expression(e, e.expression))
					.text("Condition", "Only elements for which this is true are let through, such as @Safety.")
					.set("expects", "boolean").required();
		}
		if (e.metaclass.equals("Dependency")) {
			dependency(form, e, "clients", "source", "Clients", "The elements that depend on the others.");
			dependency(form, e, "suppliers", "target", "Suppliers", "The elements that the clients depend on.");
		}
	}

	private static List<Object> target(Element e) {
		return e.target == null ? List.of() : List.of(Form.ref(e.target));
	}

	private static void imported(Form form, Element e) {
		boolean expose = e.metaclass.endsWith("Expose");
		form.add("general", "target", "references", target(e))
				.text(expose ? "Shows" : "Imports", "The element or namespace that is brought in.")
				.refers(ANY).count(1, 1).required();
		form.add("general", "importScope", "choice", e.importNamespace ? "members" : "member")
				.text("Takes", "Only the named element, or the members inside it.")
				.choices("member", "The element itself", "members", "Its members");
		form.add("general", "recursive", "bool", e.importRecursive)
				.text("Also everything below", "Takes what is nested at any depth too.");
		if (!expose) {
			form.add("general", "importAll", "bool", e.importAll)
					.text("Include private members", "Also takes members that are not visible from outside.");
		}
		List<Object> filters = new ArrayList<>();
		for (Expr x : e.extraExpressions) filters.add(expression(e, x));
		form.add("general", "filters", "expressions", filters)
				.text("Filters", "Only elements for which every condition is true are taken, such as @Safety.")
				.set("expects", "boolean");
	}

	private static void dependency(Form form, Element e, String name, String role, String label, String help) {
		List<Object> refs = new ArrayList<>();
		for (Element.End end : e.ends) {
			if (end.role.equals(role) && end.ref != null) refs.add(Form.ref(end.ref));
		}
		form.add("general", name, "references", refs).text(label, help).refers(ANY).count(1, null).required();
	}

	static String expression(Element e, Expr x) {
		return x == null ? "" : e.file.text.substring(x.start, x.end);
	}
}
