package com.adia.sysmlv2.cm;

import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.IdentityHashMap;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.function.Function;

import com.adia.sysmlv2.edit.Layout;
import com.adia.sysmlv2.model.Diagnostic;
import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.model.LineEnds;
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
	private record Node(String group, String role, String path, int start, int end, String source,
			List<Node> members) {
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

		boolean unnamed() {
			return group.startsWith("?");
		}
	}

	private record Change(int start, int end, int order, String text) {
	}

	private final List<Conflict> conflicts = new ArrayList<>();
	/** The error diagnostics of a set of files, one entry per error. */
	private final Function<List<SourceFile>, List<String>> errors;
	private String file;

	private Merge(Function<List<SourceFile>, List<String>> errors) {
		this.errors = errors;
	}

	public static Result merge(List<SourceFile> base, List<SourceFile> ours, List<SourceFile> theirs,
			Function<List<SourceFile>, List<String>> errors) {
		Merge merge = new Merge(errors);
		Result result = merge.files(byPath(base), byPath(ours), byPath(theirs));
		if (result.conflicts().isEmpty()) merge.requireNoNewErrors(result.files(), ours, theirs);
		return result;
	}

	/** Safety net: each side may be sound while the combination is not. */
	private void requireNoNewErrors(List<SourceFile> merged, List<SourceFile> ours, List<SourceFile> theirs) {
		Map<String, Integer> mine = counted(errors.apply(ours));
		Map<String, Integer> other = counted(errors.apply(theirs));
		file = "";
		counted(errors.apply(merged)).forEach((error, count) -> {
			if (count > Math.max(mine.getOrDefault(error, 0), other.getOrDefault(error, 0))) {
				conflict("", "the combined changes are in error: " + error);
			}
		});
	}

	private static Map<String, Integer> counted(List<String> items) {
		Map<String, Integer> out = new LinkedHashMap<>();
		items.forEach(item -> out.merge(item, 1, Integer::sum));
		return out;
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
		if (conflicts.size() == before) requireExplainedRoles(merged, ours, theirs);
		return merged;
	}

	/** Safety net: the result never has more members of a role than one of the parents has. */
	private void requireExplainedRoles(String merged, String ours, String theirs) {
		Map<String, Integer> mine = roles(root(ours), new LinkedHashMap<>());
		Map<String, Integer> other = roles(root(theirs), new LinkedHashMap<>());
		roles(root(merged), new LinkedHashMap<>()).forEach((role, count) -> {
			if (count > Math.max(mine.getOrDefault(role, 0), other.getOrDefault(role, 0))) {
				conflict(role, "both sides added a member with the same role");
			}
		});
	}

	private static Map<String, Integer> roles(Node node, Map<String, Integer> into) {
		for (Node member : node.members) {
			if (member.role != null) into.merge(node.path + " " + member.role, 1, Integer::sum);
			roles(member, into);
		}
		return into;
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
		return new Node("", null, "", 0, text.length(), text, members(root, "", 0, text.length(), text));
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
			// Unnamed members are told apart by what they are, never by their content.
			String group = name != null ? "=" + name : "?" + child.metaclass + ' ' + child.role;
			if (name != null) {
				int count = seen.merge(group, 1, Integer::sum);
				if (count > 1) group += "#" + count;
			}
			String step = name != null ? name : "@" + child.metaclass;
			String childPath = path.isEmpty() ? step : path + "::" + step;
			out.add(new Node(group, child.role, childPath, child.start, child.end, source,
					members(child, childPath, child.start, child.end, source)));
			at = child.end;
		}
		return out;
	}

	/**
	 * Which member of one side each base member became. Named members match by name; unnamed ones of
	 * the same kind are aligned in order, keeping as many pairs as possible and preferring like text.
	 */
	private static Map<Node, Node> match(Node base, Node side) {
		Map<String, List<Node>> old = grouped(base.members);
		Map<String, List<Node>> now = grouped(side.members);
		Map<Node, Node> result = new IdentityHashMap<>();
		old.forEach((group, before) -> align(before, now.getOrDefault(group, List.of()), result));
		return result;
	}

	private static Map<String, List<Node>> grouped(List<Node> members) {
		Map<String, List<Node>> out = new LinkedHashMap<>();
		members.forEach(m -> out.computeIfAbsent(m.group, k -> new ArrayList<>()).add(m));
		return out;
	}

	private static void align(List<Node> before, List<Node> after, Map<Node, Node> into) {
		int rows = before.size();
		int columns = after.size();
		double[][] best = new double[rows + 1][columns + 1];
		for (int i = rows - 1; i >= 0; i--) {
			for (int j = columns - 1; j >= 0; j--) {
				double paired = best[i + 1][j + 1] + likeness(before.get(i), after.get(j));
				best[i][j] = Math.max(paired, Math.max(best[i + 1][j], best[i][j + 1]));
			}
		}
		for (int i = 0, j = 0; i < rows && j < columns;) {
			if (best[i][j] == best[i + 1][j + 1] + likeness(before.get(i), after.get(j))) {
				into.put(before.get(i++), after.get(j++));
			} else if (best[i][j] == best[i + 1][j]) {
				i++;
			} else {
				j++;
			}
		}
	}

	/** Identical text outweighs any number of merely similar pairs. */
	private static double likeness(Node a, Node b) {
		String x = a.text();
		String y = b.text();
		if (x.equals(y)) return 1000;
		int limit = Math.min(x.length(), y.length());
		int head = 0;
		while (head < limit && x.charAt(head) == y.charAt(head)) head++;
		int tail = 0;
		while (tail < limit - head && x.charAt(x.length() - 1 - tail) == y.charAt(y.length() - 1 - tail)) tail++;
		return 1 + (double) (head + tail) / Math.max(x.length(), y.length());
	}

	/** The merged text of an element that exists in all three versions. */
	private String node(Node base, Node ours, Node theirs) {
		if (ours.text().equals(theirs.text()) || theirs.text().equals(base.text())) return ours.text();
		if (ours.text().equals(base.text())) return theirs.text();
		if (!theirs.own().equals(base.own()) && !theirs.own().equals(ours.own())) {
			conflict(ours.path, "both sides changed the element");
			return ours.text();
		}
		Map<Node, Node> mine = match(base, ours);
		Map<Node, Node> other = match(base, theirs);
		List<Change> changes = new ArrayList<>();
		/* Members of 'ours' that stand for members of 'theirs'. */
		Map<Node, Node> counterpart = new IdentityHashMap<>();
		for (Node b : base.members) {
			Node m = mine.get(b);
			Node t = other.get(b);
			if (m != null && t != null) {
				counterpart.put(t, m);
				changes.add(new Change(m.start, m.end, 0, node(b, m, t)));
			} else if (m != null) {
				if (m.text().equals(b.text())) {
					int[] range = Layout.removalRange(ours.source, m.start, m.end);
					changes.add(new Change(range[0], range[1], 0, ""));
				} else {
					conflict(m.path, "removed on one side and changed on the other");
				}
			} else if (t != null && !t.text().equals(b.text())) {
				conflict(t.path, "removed on one side and changed on the other");
			}
		}
		additions(ours, theirs, mine, other, counterpart, changes);
		return apply(ours, changes);
	}

	/** Adds what only the other side added, once even if both added it. */
	private void additions(Node ours, Node theirs, Map<Node, Node> mine, Map<Node, Node> other,
			Map<Node, Node> counterpart, List<Change> changes) {
		Set<Node> kept = Collections.newSetFromMap(new IdentityHashMap<>());
		kept.addAll(mine.values());
		List<Node> added = new ArrayList<>(ours.members.stream().filter(m -> !kept.contains(m)).toList());
		Set<Node> old = Collections.newSetFromMap(new IdentityHashMap<>());
		old.addAll(other.values());
		for (Node member : theirs.members) {
			if (old.contains(member)) continue;
			Node same = added.stream().filter(m -> m.group.equals(member.group)
					&& (!m.unnamed() || m.text().equals(member.text()))).findFirst().orElse(null);
			if (same != null) {
				added.remove(same);
				counterpart.put(member, same);
				if (!same.text().equals(member.text())) conflict(member.path, "both sides added it differently");
			} else {
				changes.add(addition(ours, theirs, member, counterpart, changes.size()));
			}
		}
	}

	/** Places a member added by the other side after the sibling it followed there. */
	private static Change addition(Node ours, Node theirs, Node added, Map<Node, Node> counterpart, int order) {
		Node previous = null;
		for (Node member : theirs.members) {
			if (member == added) break;
			Node match = counterpart.get(member);
			if (match != null) previous = match;
		}
		if (previous == null && !ours.members.isEmpty()) previous = ours.members.get(ours.members.size() - 1);
		if (previous != null) {
			String indent = Layout.indentAt(ours.source, previous.start);
			return new Change(previous.end, previous.end, order, LineEnds.like(ours.source, "\n" + indent + added.text()));
		}
		int brace = ours.source.lastIndexOf('}', ours.end - 1);
		int at = brace >= ours.start ? brace : ours.end;
		return new Change(at, at, order, LineEnds.like(ours.source, "\n" + added.text() + "\n"));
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
