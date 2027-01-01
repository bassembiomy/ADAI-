package com.adia.sysmlv2.validate;

import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;

import com.adia.sysmlv2.eval.LibraryQuantity;
import com.adia.sysmlv2.model.Diagnostic;
import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.model.Elements;
import com.adia.sysmlv2.model.Expr;
import com.adia.sysmlv2.model.Ids;
import com.adia.sysmlv2.model.Ref;
import com.adia.sysmlv2.model.Repair;
import com.adia.sysmlv2.model.SourceFile;
import com.adia.sysmlv2.resolve.Workspace;
import com.adia.sysmlv2.syntax.Parsers;

/**
 * A name in an expression that means a quantity of the library, such as ISQ::power, where a value of the model is
 * meant. The repairs name the feature of that name of the subject, or else of a usage of the model.
 */
final class LibraryQuantityRules extends Rules {
	private static final Set<String> HOLDERS = Set.of("PartUsage", "ItemUsage", "OccurrenceUsage", "PortUsage",
			"AttributeUsage");
	private static final int OFFERED = 3;

	LibraryQuantityRules(Workspace workspace) {
		super(workspace);
	}

	void run() {
		for (Element root : workspace.roots) {
			Elements.walk(root, true, e -> Elements.forEachExpression(e, x -> check(x, e)));
		}
	}

	private void check(Expr x, Element context) {
		// A body is an element of its own, which the walk visits.
		if (x.kind == Expr.Kind.BODY) return;
		if (x.kind == Expr.Kind.NAME) name(x.ref, context);
		x.args.forEach(arg -> check(arg, context));
	}

	/** Looks at the first step of a name: the segments before the first '.'. */
	private void name(Ref ref, Element context) {
		int last = 0;
		while (last + 1 < ref.segments.size() && !ref.segments.get(last + 1).chained) last++;
		Element target = ref.segments.get(last).target;
		if (target == null || !LibraryQuantity.is(workspace.resolver, target)) return;
		int start = ref.start();
		int end = ref.segments.get(last).end;
		String written = context.file.text.substring(start, end);
		List<Repair> repairs = new ArrayList<>(OFFERED);
		for (String text : meant(target.name, context)) {
			repairs.add(Repair.replace("Replace '" + written + "' with '" + text + "'", context.file, start, end, text));
		}
		workspace.diagnostics.add(new Diagnostic("warning", "LIBRARY_QUANTITY_AS_VALUE",
				LibraryQuantity.message(target), context.file, start, end, context, null, repairs));
	}

	/** What may have been meant by the name, each as it can be written at the element. */
	private List<String> meant(String name, Element context) {
		for (Element at = context; at != null && !at.isNamespaceOnly(); at = at.owner) {
			if (!at.metaclass.contains("Requirement") && !at.metaclass.contains("Case")) continue;
			for (Element type : workspace.resolver.closure(at)) {
				for (Element subject : type.children) {
					if (!"subject".equals(subject.role) || subject.name == null) continue;
					String text = Ids.quote(subject.name) + "." + Ids.quote(name);
					if (means(text, context, subject)) return List.of(text);
				}
			}
		}
		Set<String> found = new LinkedHashSet<>();
		for (Element usage : workspace.elements) {
			if (found.size() >= OFFERED) break;
			if (!holds(usage, name)) continue;
			List<String> path = new ArrayList<>();
			for (Element at = usage; at != null && at.owner != null && at.name != null; at = at.owner) {
				path.add(0, Ids.quote(at.name));
			}
			for (int from = path.size() - 1; from >= 0; from--) {
				String text = String.join("::", path.subList(from, path.size())) + "." + Ids.quote(name);
				if (means(text, context, usage)) {
					found.add(text);
					break;
				}
			}
		}
		return List.copyOf(found);
	}

	/** True for a usage of the structure of the model that has a feature of the name. */
	private boolean holds(Element usage, String name) {
		if (usage.name == null || !HOLDERS.contains(usage.metaclass) || usage.role != null) return false;
		for (Element at = usage.owner; at != null && !at.isNamespaceOnly(); at = at.owner) {
			if (!HOLDERS.contains(at.metaclass) || at.role != null) return false;
		}
		return workspace.resolver.closure(usage).stream().anyMatch(type -> type.children.stream()
				.anyMatch(c -> name.equals(c.name) && c.isFeature()));
	}

	/** True if the text, written at the element, selects a feature of the model from {@code first}. */
	private boolean means(String text, Element context, Element first) {
		Ref ref = Parsers.reference(new SourceFile(context.file.path, text));
		if (ref == null) return false;
		workspace.resolver.resolve(ref, context, null);
		int last = ref.segments.size() - 1;
		Element feature = ref.segments.get(last).target;
		return ref.segments.get(last - 1).target == first && feature != null && !feature.isLibrary;
	}
}
