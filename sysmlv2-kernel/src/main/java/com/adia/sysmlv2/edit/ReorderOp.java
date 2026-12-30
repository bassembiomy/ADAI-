package com.adia.sysmlv2.edit;

import java.util.List;
import java.util.Map;

import com.adia.sysmlv2.api.ApiException;
import com.adia.sysmlv2.model.Element;

/** Moves an element, with the comment on its line, before one of its siblings or behind the last of them. */
final class ReorderOp {
	private static final String FIX = "Move the neighbouring lines together, or write the short line out with both of "
			+ "its ends first.";

	private final EditContext context;

	ReorderOp(EditContext context) {
		this.context = context;
	}

	EditResult run(Map<?, ?> op) {
		Element e = context.target(op, "id");
		Element before = op.get("before") == null ? null : context.target(op, "before");
		Placement.requireParsed(context.before, e);
		List<Element> siblings = e.owner.children;
		if (before != null && (before.owner != e.owner || before == e)) {
			throw Edits.invalid("an element can only be put before one of its siblings");
		}
		int at = siblings.indexOf(e);
		boolean there = before == null ? at == siblings.size() - 1 : siblings.indexOf(before) == at + 1;
		if (there) return EditContext.result(context.before, null, Map.of());

		String text = e.file.text;
		Element last = siblings.get(siblings.size() - 1);
		boolean lines = Placement.ownLines(e) && Placement.ownLines(before != null ? before : last);
		int from = lines ? Layout.lineStart(text, e.start) : e.start;
		int to = lines ? Math.min(text.length(), Placement.lineEnd(text, e.end) + 1) : e.end;
		String chunk = text.substring(from, to);
		int target;
		if (before != null) {
			target = lines ? Layout.lineStart(text, before.start) : before.start;
			if (!lines) chunk = chunk + " ";
		} else if (lines) {
			target = Math.min(text.length(), Placement.lineEnd(text, last.end) + 1);
		} else {
			target = last.end;
			chunk = " " + chunk;
		}
		if (lines && !chunk.endsWith("\n")) chunk = chunk + "\n";
		// Without lines of its own, one of the spaces around the element goes with it.
		if (!lines && to < text.length() && text.charAt(to) == ' ') to++;
		else if (!lines && from > 0 && text.charAt(from - 1) == ' ') from--;
		int member = target + chunk.indexOf(text.charAt(e.start));
		if (target > from) member -= to - from;

		Snapshot after;
		try {
			after = context.apply(List.of(new Splice(e.file.path, from, to, ""),
					new Splice(e.file.path, target, target, chunk)));
		} catch (ApiException refusal) {
			throw orderMatters("a short line would have nothing before it to follow");
		}
		int start = member;
		Element moved = after.all.stream()
				.filter(x -> x.file.path.equals(e.file.path) && x.start == start && x.metaclass.equals(e.metaclass))
				.findFirst().orElseThrow(() -> orderMatters("the element means something else in that place"));
		Map<Element, Element> pairs = Placement.pairs(context.before, after, List.of(e), List.of(moved));
		requireSameNeighbours(pairs);
		if (!References.broken(context.before, after, pairs).isEmpty()) {
			throw orderMatters("a reference would follow something else in that order");
		}
		Placement.requireNoNewError(context.before, after, "ORDER_MATTERS");
		return EditContext.result(after, null, References.idMap(pairs, context.before));
	}

	private static ApiException orderMatters(String reason) {
		return Placement.refused("ORDER_MATTERS", "the order matters here",
				"In this order " + reason + ".", FIX);
	}

	/** A short form takes an end from the step before it: that step has to stay the same one. */
	private void requireSameNeighbours(Map<Element, Element> pairs) {
		for (Element old : context.before.all) {
			for (int i = 0; i < old.ends.size(); i++) {
				Element.End end = old.ends.get(i);
				if (end.start >= 0) continue;
				Element now = pairs.get(old);
				Element was = end.element != null ? end.element : end.ref == null ? null : end.ref.target;
				Element.End other = i < now.ends.size() ? now.ends.get(i) : null;
				Element is = other == null ? null
						: other.element != null ? other.element : other.ref == null ? null : other.ref.target;
				if (was != null && pairs.getOrDefault(was, was) != is) {
					throw orderMatters("a short line would follow something else than it follows now");
				}
			}
		}
	}
}
