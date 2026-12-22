package com.adia.sysmlv2.edit;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.Collections;
import java.util.IdentityHashMap;

import com.adia.sysmlv2.api.ApiException;
import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.model.Elements;
import com.adia.sysmlv2.model.Ref;

/** Removes an element, refusing while something outside it still refers into it. */
final class DeleteOp {
	private final EditContext context;

	DeleteOp(EditContext context) {
		this.context = context;
	}

	EditResult run(Map<?, ?> op) {
		Element e = context.target(op, "id");
		if (!Boolean.TRUE.equals(op.get("force"))) requireUnreferenced(e);
		Snapshot after = context.apply(List.of(Layout.removal(e)));
		if (!context.before.skeleton(e, true).equals(after.skeleton(null, true))) {
			throw Edits.invalid("the element cannot be removed without changing others");
		}
		return EditContext.result(after, null, null);
	}

	private void requireUnreferenced(Element e) {
		Set<Element> subtree = Collections.newSetFromMap(new IdentityHashMap<>());
		Elements.walk(e, true, subtree::add);
		Map<Element, List<Ref>> refs = References.of(context.before);
		List<Object> found = new ArrayList<>();
		for (Element writer : context.before.all) {
			if (subtree.contains(writer)) continue;
			for (Ref ref : refs.getOrDefault(writer, List.of())) {
				if (ref.segments.stream().noneMatch(s -> s.target != null && subtree.contains(s.target))) continue;
				found.add(entry(writer, ref));
			}
		}
		if (!found.isEmpty()) {
			throw new ApiException(422, "HAS_REFERENCES", "other elements refer to this element",
					Map.of("references", found), Map.of());
		}
	}

	private static Map<String, Object> entry(Element writer, Ref ref) {
		Element named = writer;
		while (named.id == null && named.owner != null) named = named.owner;
		Map<String, Object> range = new LinkedHashMap<>();
		range.put("start", ref.start());
		range.put("end", ref.end());
		Map<String, Object> out = new LinkedHashMap<>();
		out.put("elementId", named.id);
		out.put("qualifiedName", named.qualifiedName);
		out.put("file", writer.file.path);
		out.put("range", range);
		return out;
	}
}
