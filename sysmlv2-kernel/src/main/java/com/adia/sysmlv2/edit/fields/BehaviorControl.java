package com.adia.sysmlv2.edit.fields;

import static com.adia.sysmlv2.edit.fields.BehaviorValues.hasContent;
import static com.adia.sysmlv2.edit.fields.BehaviorValues.isState;
import static com.adia.sysmlv2.edit.fields.BehaviorValues.text;

import java.util.ArrayList;
import java.util.List;
import java.util.Set;

import com.adia.sysmlv2.edit.FieldEdit;
import com.adia.sysmlv2.edit.FieldWriter;
import com.adia.sysmlv2.edit.Places;
import com.adia.sysmlv2.edit.Splice;
import com.adia.sysmlv2.model.Element;
import com.adia.sysmlv2.model.Ref;
import com.adia.sysmlv2.model.Refs;

/** Writes guards, conditions, loops, initial and parallel states, and who satisfies a requirement. */
final class BehaviorControl implements FieldWriter {
	@Override
	public Set<String> fields() {
		return Set.of("guard", "otherwise", "condition", "until", "else", "loopVariable", "loopOver", "initialState",
				"parallel", "by", "negated");
	}

	@Override
	public List<Splice> write(FieldEdit edit) {
		return switch (edit.field) {
			case "guard" -> guard(edit);
			case "otherwise" -> otherwise(edit);
			case "condition" -> condition(edit);
			case "until" -> until(edit);
			case "else" -> elseBranch(edit);
			case "loopVariable" -> loopVariable(edit);
			case "loopOver" -> loopOver(edit);
			case "initialState" -> initialState(edit);
			case "parallel" -> parallel(edit);
			case "by" -> by(edit);
			default -> negated(edit);
		};
	}

	private static void require(FieldEdit edit, boolean applies) {
		if (!applies) throw edit.refuse("this element has no '" + edit.field + "'");
	}

	private static List<Splice> placed(FieldEdit edit, String value) {
		Splice splice = edit.place(value);
		if (splice == null) throw edit.refuse("there is no place for '" + edit.field + "' here");
		return List.of(splice);
	}

	/* ---- guards and branches ---- */

	private static boolean isBranch(Element e) {
		return e.metaclass.equals("TransitionUsage") || e.metaclass.equals("SuccessionAsUsage")
				|| e.metaclass.equals("Succession");
	}

	/** The step before is the source, and a step declared in place the target: there is nowhere to write more. */
	private static boolean declaresTarget(Element e) {
		return e.ends.stream().anyMatch(x -> x.role.equals("target") && x.start < 0);
	}

	private static List<Splice> guard(FieldEdit edit) {
		Element e = edit.element;
		require(edit, isBranch(e));
		String value = text(edit, edit.value);
		Element.Mark written = e.mark("guard");
		if (value.isEmpty()) return written == null ? List.of() : unguard(edit, written);
		if (e.expression != null) return List.of(edit.replace(e.expression.start, e.expression.end, edit.expression(value)));
		if (declaresTarget(e)) throw edit.refuse("the step this leads to is declared right here, without a condition");
		Element.Mark otherwise = e.mark("else");
		if (otherwise != null) {
			return List.of(edit.replace(otherwise.start(), otherwise.start() + "else".length(),
					"if " + edit.expression(value) + " then"));
		}
		return placed(edit, value);
	}

	private static List<Splice> unguard(FieldEdit edit, Element.Mark written) {
		Element e = edit.element;
		Element.Mark then = e.mark("then");
		if (e.mark("keyword") != null || e.mark("first") != null || e.mark("accept") != null) {
			return List.of(edit.erase(written.start(), written.end()));
		}
		// The short form 'if g then x'.
		if (e.mark("effect") != null || then == null) {
			throw edit.refuse("without its condition this short line cannot be written; name where it starts first");
		}
		// The branch of a decision that stood beside conditions becomes the otherwise branch again.
		if (afterDecision(e) && branches(e).stream().anyMatch(b -> b.mark("guard") != null)
				&& branches(e).stream().noneMatch(b -> b.mark("else") != null)) {
			return List.of(edit.replace(written.start(), BehaviorValues.skip(edit.text(), then.start() + "then".length()),
					"else "));
		}
		return List.of(edit.replace(written.start(), then.start(), ""));
	}

	private static boolean afterDecision(Element e) {
		List<Element> siblings = e.owner.children;
		for (int i = siblings.indexOf(e) - 1; i >= 0; i--) {
			Element before = siblings.get(i);
			if (!before.metaclass.equals("TransitionUsage")) return before.metaclass.equals("DecisionNode");
		}
		return false;
	}

	/** The other branches written after the same step. */
	private static List<Element> branches(Element e) {
		List<Element> siblings = e.owner.children;
		List<Element> found = new ArrayList<>();
		int at = siblings.indexOf(e);
		for (int i = at - 1; i >= 0 && siblings.get(i).metaclass.equals("TransitionUsage"); i--) found.add(siblings.get(i));
		for (int i = at + 1; i < siblings.size() && siblings.get(i).metaclass.equals("TransitionUsage"); i++) {
			found.add(siblings.get(i));
		}
		return found;
	}

	private static List<Splice> otherwise(FieldEdit edit) {
		Element e = edit.element;
		require(edit, isBranch(e));
		boolean wanted = BehaviorValues.yes(edit);
		Element.Mark written = e.mark("else");
		if (wanted == (written != null)) return List.of();
		if (!wanted) return List.of(edit.replace(written.start(), written.start() + "else".length(), "then"));
		if (!afterDecision(e)) throw edit.refuse("only a branch right after a decision can be the otherwise branch");
		if (e.mark("guard") != null) throw edit.refuse("this branch has a condition; clear 'Only if' first");
		if (declaresTarget(e) || e.declaredName != null || e.mark("accept") != null || e.mark("effect") != null) {
			throw edit.refuse("this says more than an otherwise branch can; delete it and add an otherwise branch");
		}
		Element.End target = e.ends.stream().filter(x -> x.role.equals("target")).findFirst().orElse(null);
		require(edit, target != null && target.start >= 0);
		Element.Mark from = e.mark("keyword") != null ? e.mark("keyword") : e.mark("first") != null ? e.mark("first")
				: e.mark("then");
		return List.of(edit.replace(from.start(), target.start, "else "));
	}

	/* ---- if and loops ---- */

	private static boolean isControl(Element e) {
		return e.metaclass.equals("IfActionUsage") || e.metaclass.equals("WhileLoopActionUsage");
	}

	private static List<Splice> condition(FieldEdit edit) {
		Element e = edit.element;
		require(edit, isControl(e) || e.metaclass.equals("ElementFilterMembership"));
		String value = text(edit, edit.value);
		if (!value.isEmpty()) return placed(edit, value);
		if (!e.metaclass.equals("WhileLoopActionUsage")) throw edit.refuse("a condition is needed here");
		Element.Mark written = e.mark("condition");
		return written == null ? List.of() : List.of(edit.replace(written.start(), written.end(), "loop"));
	}

	private static List<Splice> until(FieldEdit edit) {
		Element e = edit.element;
		require(edit, e.metaclass.equals("WhileLoopActionUsage"));
		String value = text(edit, edit.value);
		if (!value.isEmpty()) return placed(edit, value);
		Element.Mark written = e.mark("until");
		return written == null ? List.of() : List.of(edit.erase(written.start(), written.end()));
	}

	/**
	 * Changes between no second block, steps and another condition. Steps stay: 'else { s }' becomes
	 * 'else if true { s }' and back; another condition is kept by putting it inside a block and back.
	 */
	private static List<Splice> elseBranch(FieldEdit edit) {
		Element e = edit.element;
		require(edit, e.metaclass.equals("IfActionUsage"));
		String wanted = text(edit, edit.value);
		if (!List.of("", "steps", "if").contains(wanted)) throw edit.refuse("choose nothing, steps or another condition");
		List<Element> blocks = blocks(e);
		require(edit, !blocks.isEmpty());
		Element other = blocks.size() < 2 ? null : blocks.get(1);
		String current = other == null ? "" : other.metaclass.equals("IfActionUsage") ? "if" : "steps";
		if (wanted.equals(current)) return List.of();
		Element.Mark written = e.mark("else");
		String text = edit.text();
		if (other == null) {
			int at = blocks.get(0).end;
			return List.of(edit.replace(at, at, wanted.equals("if") ? " else if true { }" : " else { }"));
		}
		if (wanted.isEmpty()) {
			boolean empty = current.equals("steps") ? !hasContent(other) && other.declaredName == null
					: placeholder(edit, other) && blocks(other).stream().noneMatch(BehaviorValues::hasContent);
			if (!empty) throw edit.refuse("the otherwise branch has steps inside; delete them first");
			return List.of(edit.erase(written.start(), written.end()));
		}
		if (wanted.equals("if")) {
			Element inner = onlyIf(other);
			if (inner != null) {
				return List.of(edit.replace(other.start, other.end, text.substring(inner.start, inner.end)));
			}
			if (other.mark("keyword") != null) throw edit.refuse("this block is named; edit it in the text");
			return List.of(edit.replace(other.start, other.start, "if true "));
		}
		List<Element> own = blocks(other);
		if (placeholder(edit, other) && own.size() == 1 && other.declaredName == null) {
			return List.of(edit.replace(other.start, own.get(0).start, ""));
		}
		return List.of(edit.replace(other.start, other.start, "{ "), edit.replace(other.end, other.end, " }"));
	}

	private static List<Element> blocks(Element owner) {
		return owner.children.stream()
				.filter(c -> c.metaclass.equals("ActionUsage") || c.metaclass.equals("IfActionUsage")).toList();
	}

	private static boolean placeholder(FieldEdit edit, Element conditional) {
		return conditional.expression != null
				&& edit.text().substring(conditional.expression.start, conditional.expression.end).equals("true");
	}

	/** The 'if' that is all there is in a block, or null. */
	private static Element onlyIf(Element block) {
		if (block.children.size() != 1) return null;
		Element inner = block.children.get(0);
		if (!inner.metaclass.equals("IfActionUsage") || block.declaredName != null || block.mark("keyword") != null) {
			return null;
		}
		String text = block.file.text;
		boolean alone = text.substring(block.bodyStart, inner.start).isBlank()
				&& text.substring(inner.end, block.bodyEnd).isBlank();
		return alone ? inner : null;
	}

	private static List<Splice> loopVariable(FieldEdit edit) {
		Element e = edit.element;
		require(edit, e.metaclass.equals("ForLoopActionUsage"));
		Element variable = e.children.stream().filter(c -> c.metaclass.equals("ReferenceUsage")).findFirst().orElse(null);
		require(edit, variable != null && variable.nameStart >= 0);
		String value = text(edit, edit.value);
		if (value.isEmpty()) throw edit.refuse("the value of each round needs a name");
		if (value.equals(variable.declaredName)) return List.of();
		String name = edit.name(value);
		List<Splice> splices = new ArrayList<>(List.of(edit.replace(variable.nameStart, variable.nameEnd, name)));
		Refs.forEach(e, (owner, ref) -> {
			for (Ref.Segment segment : ref.segments) {
				if (segment.target == variable) {
					Splice splice = edit.replace(segment.start, segment.end, name);
					if (!splices.contains(splice)) splices.add(splice);
				}
			}
		});
		return splices;
	}

	private static List<Splice> loopOver(FieldEdit edit) {
		require(edit, edit.element.metaclass.equals("ForLoopActionUsage"));
		String value = text(edit, edit.value);
		if (value.isEmpty()) throw edit.refuse("a 'for' loop needs the values it goes through");
		return placed(edit, value);
	}

	/* ---- states ---- */

	private static List<Splice> initialState(FieldEdit edit) {
		Element state = edit.element;
		require(edit, isState(state));
		List<?> wanted = BehaviorValues.list(edit, edit.value);
		if (wanted.size() > 1) throw edit.refuse("a state machine starts in one state only");
		Element start = null;
		Element.End target = null;
		for (Element child : state.children) {
			if (start != null || !child.metaclass.equals("SuccessionAsUsage")) continue;
			if (child.ends.stream().noneMatch(x -> x.role.equals("source") && x.element != null
					&& "entry".equals(x.element.role))) {
				continue;
			}
			start = child;
			target = child.ends.stream().filter(x -> x.role.equals("target")).findFirst().orElse(null);
		}
		if (wanted.isEmpty()) return start == null ? List.of() : List.of(edit.removeMember(start));
		if (state.isParallel) throw edit.refuse("a parallel state starts in all of its states at once");
		Object value = wanted.get(0);
		if (!BehaviorValues.given(value)) throw edit.refuse("choose the state the machine starts in");
		if (start != null) {
			if (target == null || target.ref == null) {
				if (target != null && BehaviorValues.names(value, null, target.element)) return List.of();
				throw edit.refuse("the first state is declared at the start; delete that line to choose another");
			}
			if (BehaviorValues.names(value, target.ref, null)) return List.of();
			return List.of(edit.replace(target.ref.start(), target.ref.end(),
					BehaviorValues.reference(edit, value, state)));
		}
		String then = "then " + BehaviorValues.reference(edit, value, state) + ";";
		Element entry = state.children.stream().filter(c -> "entry".equals(c.role)).findFirst().orElse(null);
		if (entry == null) return List.of(edit.addMember(state, "entry; " + then, true));
		boolean closed = ";}".indexOf(edit.text().charAt(entry.end - 1)) >= 0;
		return List.of(edit.replace(entry.end, entry.end, (closed ? " " : "; ") + then));
	}

	private static List<Splice> parallel(FieldEdit edit) {
		Element e = edit.element;
		require(edit, isState(e));
		boolean wanted = BehaviorValues.yes(edit);
		if (wanted == e.isParallel) return List.of();
		if (!wanted) {
			Element.Mark written = e.mark("parallel");
			require(edit, written != null);
			return List.of(edit.erase(written.start(), written.end()));
		}
		int at = edit.headEnd();
		while (at > 0 && Character.isWhitespace(edit.text().charAt(at - 1))) at--;
		return List.of(edit.replace(at, at, " parallel"));
	}

	/* ---- satisfaction ---- */

	private static List<Splice> by(FieldEdit edit) {
		Element e = edit.element;
		require(edit, e.metaclass.equals("SatisfyRequirementUsage"));
		List<?> wanted = BehaviorValues.list(edit, edit.value);
		if (wanted.size() > 1) throw edit.refuse("one element satisfies; add another satisfaction for a second one");
		Element.Mark written = e.mark("by");
		if (wanted.isEmpty()) return written == null ? List.of() : List.of(edit.erase(written.start(), written.end()));
		Object value = wanted.get(0);
		if (!BehaviorValues.given(value)) throw edit.refuse("choose what satisfies the requirement");
		Element.End end = e.ends.stream().filter(x -> x.role.equals("by") && x.ref != null).findFirst().orElse(null);
		if (end == null) {
			return List.of(BehaviorValues.clause(edit, edit.headEnd(), "by " + BehaviorValues.reference(edit, value, e.owner)));
		}
		if (BehaviorValues.names(value, end.ref, null)) return List.of();
		return List.of(edit.replace(end.ref.start(), end.ref.end(), BehaviorValues.reference(edit, value, e.owner)));
	}

	private static List<Splice> negated(FieldEdit edit) {
		Element e = edit.element;
		require(edit, e.metaclass.equals("SatisfyRequirementUsage") || e.metaclass.equals("AssertConstraintUsage"));
		boolean wanted = BehaviorValues.yes(edit);
		if (wanted == e.isNegated) return List.of();
		Element.Mark written = e.mark("negated");
		if (!wanted) {
			require(edit, written != null);
			return List.of(edit.replace(written.start(), BehaviorValues.skip(edit.text(), written.end()), ""));
		}
		Element.Mark assertion = e.mark("assert");
		if (assertion != null) {
			int at = BehaviorValues.skip(edit.text(), assertion.end());
			return List.of(edit.replace(at, at, "not "));
		}
		Element.Mark word = e.mark("role");
		require(edit, word != null);
		return List.of(edit.replace(word.start(), word.start(), "not "));
	}
}
