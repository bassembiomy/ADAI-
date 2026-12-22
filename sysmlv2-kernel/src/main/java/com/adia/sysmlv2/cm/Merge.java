package com.adia.sysmlv2.cm;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;

import com.adia.sysmlv2.edit.Layout;
import com.adia.sysmlv2.model.Diagnostic;
import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.model.SourceFile;
import com.adia.sysmlv2.syntax.Parsers;

/**
 * Three-way merge element by element on the text. What both sides changed differently is a conflict;
 * nothing is chosen for the user.
 */
public final class Merge {
	public record Conflict(String file, String element, String message) {
	}

	public record Result(List<SourceFile> files, List<Conflict> conflicts) {
	}

	/** An element of one version with its members that can be merged separately. */
	private record Node(String key, String path, int start, int end, String source, List<Node> members) {
		String text() {
			return source.substring(start, end);
		}

		/** The text outside the members, ignoring white space. */
		String own() {
			StringBuilder out = new StringBuilder();
			int at = start;
			for (Node member : members) {
				out.append(source, at, member.start);
				at = member.end;
			}
			return out.append(source, at, end).toString().replaceAll("\\s+", "");
		}

		Map<String, Node> byKey() {
			Map<String, Node> out = new LinkedHashMap<>();
			members.forEach(m -> out.put(m.key, m));
			return out;
		}
	}

	private record Change(int start, int end, int order, String text) {
	}

	private final List<Conflict> conflicts = new ArrayList<>();
	private String file;

	private Merge() {
	}

	public static Result merge(List<SourceFile> base, List<SourceFile> ours, List<SourceFile> theirs) {
		return new Merge().files(byPath(base), byPath(ours), byPath(theirs));
	}

	private static Map<String, String> byPath(List<SourceFile> files) {
		Map<String, String> out = new LinkedHashMap<>();
		files.forEach(f -> out.put(f.path, f.text));
		return out;
	}

	private Result files(Map<String, String> base, Map<String, String> ours, Map<String, String> theirs) {
		Set<String> paths = new LinkedHashSet<>(ours.keySet());
		paths.addAll(theirs.keySet());
		List<SourceFile> result = new ArrayList<>();
		for (String path : paths) {
			file = path;
			String merged = file(base.get(path), ours.get(path), theirs.get(path));
			if (merged != null) result.add(new SourceFile(path, merged));
		}
		return new Result(result, conflicts);
	}

	private String file(String base, String ours, String theirs) {
		if (Objects.equals(ours, theirs) || Objects.equals(theirs, base)) return ours;
		if (Objects.equals(ours, base)) return theirs;
		if (base == null || ours == null || theirs == null) {
			conflict("", "the file was added, removed or changed differently on both sides");
			return ours;
		}
		int before = conflicts.size();
		String merged = node(root(base), root(ours), root(theirs));
		if (conflicts.size() == before && !parses(merged)) conflict("", "the combined changes do not parse");
		return merged;
	}

	private boolean parses(String text) {
		List<Diagnostic> problems = new ArrayList<>();
		Parsers.parse(new SourceFile(file, text), false, problems);
		return problems.stream().noneMatch(d -> d.code().equals("SYNTAX"));
	}

	private void conflict(String element, String message) {
		conflicts.add(new Conflict(file, element, message));
	}

	private Node root(String text) {
		Element root = Parsers.parse(new SourceFile(file, text), false, new ArrayList<>());
		return new Node("", "", 0, text.length(), text, members(root, "", 0, text.length(), text));
	}

	/** Members whose text lies apart inside the owner's; anything else stays part of the owner's text. */
	private static List<Node> members(Element owner, String path, int from, int to, String source) {
		List<Node> out = new ArrayList<>();
		Map<String, Integer> seen = new LinkedHashMap<>();
		int at = from;
		for (Element child : owner.children.stream().sorted(Comparator.comparingInt(c -> c.start)).toList()) {
			if (child.start < at || child.end > to || child.end <= child.start
					|| child.start == from && child.end == to) continue;
			String name = child.declaredName != null ? child.declaredName : child.declaredShortName;
			String key = name != null ? name
					: child.metaclass + ' ' + source.substring(child.start, child.end).replaceAll("\\s+", "");
			int count = seen.merge(key, 1, Integer::sum);
			if (count > 1) key += '#' + String.valueOf(count);
			String step = name != null ? name : "@" + child.metaclass;
			String childPath = path.isEmpty() ? step : path + "::" + step;
			out.add(new Node(key, childPath, child.start, child.end, source,
					members(child, childPath, child.start, child.end, source)));
			at = child.end;
		}
		return out;
	}

	/** The merged text of an element that exists in all three versions. */
	private String node(Node base, Node ours, Node theirs) {
		if (ours.text().equals(theirs.text()) || theirs.text().equals(base.text())) return ours.text();
		if (ours.text().equals(base.text())) return theirs.text();
		if (!theirs.own().equals(base.own()) && !theirs.own().equals(ours.own())) {
			conflict(ours.path, "both sides changed the element");
			return ours.text();
		}
		Map<String, Node> old = base.byKey();
		Map<String, Node> mine = ours.byKey();
		Map<String, Node> other = theirs.byKey();
		List<Change> changes = new ArrayList<>();
		for (Node member : ours.members) {
			Node b = old.get(member.key);
			Node t = other.get(member.key);
			if (t != null && b != null) {
				changes.add(new Change(member.start, member.end, 0, node(b, member, t)));
			} else if (t != null) {
				if (!t.text().equals(member.text())) conflict(member.path, "both sides added it differently");
			} else if (b != null) {
				if (member.text().equals(b.text())) {
					int[] range = Layout.removalRange(ours.source, member.start, member.end);
					changes.add(new Change(range[0], range[1], 0, ""));
				} else {
					conflict(member.path, "removed on one side and changed on the other");
				}
			}
		}
		for (Node member : theirs.members) {
			Node b = old.get(member.key);
			if (mine.containsKey(member.key)) continue;
			if (b == null) changes.add(addition(ours, theirs, member, changes.size()));
			else if (!member.text().equals(b.text())) {
				conflict(member.path, "removed on one side and changed on the other");
			}
		}
		return apply(ours, changes);
	}

	/** Places a member added by the other side after the sibling it followed there. */
	private static Change addition(Node ours, Node theirs, Node added, int order) {
		Map<String, Node> mine = ours.byKey();
		Node previous = null;
		for (Node member : theirs.members) {
			if (member == added) break;
			Node match = mine.get(member.key);
			if (match != null) previous = match;
		}
		if (previous == null && !ours.members.isEmpty()) previous = ours.members.get(ours.members.size() - 1);
		if (previous != null) {
			String indent = Layout.indentAt(ours.source, previous.start);
			return new Change(previous.end, previous.end, order, "\n" + indent + added.text());
		}
		int brace = ours.source.lastIndexOf('}', ours.end - 1);
		int at = brace >= ours.start ? brace : ours.end;
		return new Change(at, at, order, "\n" + added.text() + "\n");
	}

	private static String apply(Node node, List<Change> changes) {
		changes.sort(Comparator.comparingInt(Change::start).thenComparingInt(Change::end)
				.thenComparingInt(Change::order));
		StringBuilder out = new StringBuilder();
		int at = node.start;
		for (Change change : changes) {
			int start = Math.max(change.start, at);
			out.append(node.source, at, start).append(change.text);
			at = Math.max(change.end, start);
		}
		return out.append(node.source, at, node.end).toString();
	}
}
